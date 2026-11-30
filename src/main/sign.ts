import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CertInfo } from '@shared/types';
import { AppError } from './db';
import type { Signer } from './export/documents';
import { pdfLib } from './libs';

/**
 * Signs PDFs with a digital certificate (DSC) that is installed in Windows. That covers
 * USB tokens once their driver is installed: Windows asks for the token PIN itself, so
 * this software never sees the PIN or the private key.
 */

function powershell(script: string, env: Record<string, string>, timeout: number): Promise<string> {
  const exe = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const full = `$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';[Console]::OutputEncoding=[Text.Encoding]::UTF8;\n${script}`;
  return new Promise((resolve, reject) => {
    // Values travel as environment variables, so nothing in them can ever run as a command.
    execFile(exe, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(full, 'utf16le').toString('base64')],
      { env: { ...process.env, ...env }, timeout, windowsHide: true, maxBuffer: 10 * 1024 * 1024 },
      (error, stdout, stderr) => (error ? reject(new Error(stderr || error.message)) : resolve(stdout.trim())));
  });
}

const LIST = `
$now = Get-Date
$list = @(Get-ChildItem Cert:\\CurrentUser\\My | Where-Object { $_.HasPrivateKey } | Where-Object {
  $usage = $_.Extensions | Where-Object { $_ -is [Security.Cryptography.X509Certificates.X509KeyUsageExtension] } | Select-Object -First 1
  (-not $usage) -or (($usage.KeyUsages -band [Security.Cryptography.X509Certificates.X509KeyUsageFlags]'DigitalSignature, NonRepudiation') -ne 0)
} | ForEach-Object {
  [pscustomobject]@{ thumbprint = $_.Thumbprint; subject = $_.GetNameInfo('SimpleName', $false); issuer = $_.GetNameInfo('SimpleName', $true)
    expires = $_.NotAfter.ToString('yyyy-MM-dd'); expired = ($_.NotAfter -lt $now) }
})
ConvertTo-Json -Compress -InputObject $list`;

export async function listCertificates(): Promise<CertInfo[]> {
  if (process.platform !== 'win32') return [];
  const out = await powershell(LIST, {}, 20_000).catch(() => '[]');
  return (JSON.parse(out || '[]') as CertInfo[]).filter((c) => /^[0-9A-F]{40}$/.test(c.thumbprint)).sort((a, b) => Number(a.expired) - Number(b.expired) || a.subject.localeCompare(b.subject));
}

const SIGN = `
Add-Type -AssemblyName System.Security
if ($env:SPS_PFX) { $cert = New-Object Security.Cryptography.X509Certificates.X509Certificate2($env:SPS_PFX, $env:SPS_PFX_PASSWORD) }
else { $cert = Get-Item ("Cert:\\CurrentUser\\My\\" + $env:SPS_CERT) }
if ($cert.NotAfter -lt (Get-Date)) { throw 'EXPIRED' }
$bytes = [IO.File]::ReadAllBytes($env:SPS_IN)
$ok = $false
foreach ($include in 'ExcludeRoot', 'EndCertOnly') {
  try {
    $cms = New-Object Security.Cryptography.Pkcs.SignedCms((New-Object Security.Cryptography.Pkcs.ContentInfo(,$bytes)), $true)
    $signer = New-Object Security.Cryptography.Pkcs.CmsSigner($cert)
    $signer.DigestAlgorithm = New-Object Security.Cryptography.Oid('2.16.840.1.101.3.4.2.1')
    $signer.IncludeOption = $include
    [void]$signer.SignedAttributes.Add((New-Object Security.Cryptography.Pkcs.Pkcs9SigningTime))
    $cms.ComputeSignature($signer, $false)
    $ok = $true
    break
  } catch { if ($include -eq 'EndCertOnly' -or $_.Exception.ToString() -match 'cancel') { throw } }
}
[IO.File]::WriteAllBytes($env:SPS_OUT, $cms.Encode())`;

/** Room for the signature and its certificate chain, in bytes. */
const ROOM = 16_384;

export type Key = { thumbprint: string } | { pfx: string; password: string };

async function detachedSignature(data: Buffer, key: Key): Promise<Buffer> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sps-sign-'));
  const input = path.join(dir, 'in.bin');
  const output = path.join(dir, `${randomUUID()}.p7s`);
  try {
    fs.writeFileSync(input, data);
    const env: Record<string, string> = 'pfx' in key
      ? { SPS_PFX: key.pfx, SPS_PFX_PASSWORD: key.password } : { SPS_CERT: key.thumbprint, SPS_PFX: '' };
    await powershell(SIGN, { ...env, SPS_IN: input, SPS_OUT: output }, 180_000);
    return fs.readFileSync(output);
  } catch (e) {
    const text = String(e);
    if (/EXPIRED/.test(text)) throw new AppError('This signing certificate has expired. Choose another one in Settings > Signature.');
    if (/cancel/i.test(text)) throw new AppError('Signing was cancelled, so the PDF was not saved.');
    if (/Cannot find path|does not exist|ItemNotFound/i.test(text)) throw new AppError('The signing certificate was not found. If it is on a USB token, plug it in and try again.');
    throw new AppError('Windows could not sign the PDF. If your certificate is on a USB token, check that it is plugged in, its software is running and the PIN is right.');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

export interface SignDetails { name: string; reason: string; location: string }

/** Adds a standard PDF signature that covers the whole file. Any later change breaks it. */
export async function signPdf(pdf: Buffer, key: Key, details: SignDetails): Promise<Buffer> {
  const { PDFDocument, PDFHexString, PDFName, PDFNumber, PDFString } = pdfLib();
  const doc = await PDFDocument.load(pdf, { updateMetadata: false });
  const { context } = doc;
  const blank = PDFName.of('**********');
  const signature = context.register(context.obj({
    Type: 'Sig', Filter: 'Adobe.PPKLite', SubFilter: 'adbe.pkcs7.detached',
    ByteRange: [PDFNumber.of(0), blank, blank, blank],
    Contents: PDFHexString.of('0'.repeat(ROOM * 2)),
    Name: PDFHexString.fromText(details.name), Reason: PDFHexString.fromText(details.reason), Location: PDFHexString.fromText(details.location),
    M: PDFString.fromDate(new Date()),
  }));
  const pages = doc.getPages();
  const page = pages[pages.length - 1];
  const widget = context.register(context.obj({
    Type: 'Annot', Subtype: 'Widget', FT: 'Sig', Rect: [0, 0, 0, 0], V: signature, T: PDFString.of('Signature1'), F: 132, P: page.ref,
  }));
  page.node.addAnnot(widget);
  doc.catalog.set(PDFName.of('AcroForm'), context.obj({ SigFlags: 3, Fields: [widget] }));
  const out = Buffer.from(await doc.save({ useObjectStreams: false }));

  const rangeAt = out.lastIndexOf('/ByteRange [');
  const rangeEnd = out.indexOf(']', rangeAt) + 1;
  const contentsAt = out.indexOf('/Contents <', rangeAt < 0 ? 0 : rangeAt);
  const start = out.indexOf('<', contentsAt);
  const end = out.indexOf('>', start) + 1;
  if (rangeAt < 0 || contentsAt < 0 || end - start !== ROOM * 2 + 2) throw new Error('The space for the signature could not be prepared.');
  const range = `/ByteRange [0 ${start} ${end} ${out.length - end}]`;
  out.write(range.padEnd(rangeEnd - rangeAt, ' '), rangeAt, 'latin1');

  const der = await detachedSignature(Buffer.concat([out.subarray(0, start), out.subarray(end)]), key);
  if (der.length > ROOM) throw new Error('The signature is larger than expected.');
  out.write(der.toString('hex').padEnd(ROOM * 2, '0'), start + 1, 'latin1');
  return out;
}

const pad = (n: number): string => String(n).padStart(2, '0');

export async function createSigner(thumbprint: string, company: string, city: string): Promise<Signer> {
  const cert = (await listCertificates()).find((c) => c.thumbprint === thumbprint);
  if (!cert) throw new AppError('The signing certificate was not found. If it is on a USB token, plug it in and try again.');
  if (cert.expired) throw new AppError('This signing certificate has expired. Choose another one in Settings > Signature.');
  const now = new Date();
  const at = `${pad(now.getDate())}-${pad(now.getMonth() + 1)}-${now.getFullYear()} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  return {
    mark: { name: cert.subject, at },
    sign: (pdf) => signPdf(pdf, { thumbprint }, { name: cert.subject, reason: `Issued by ${company}`, location: city }),
  };
}
