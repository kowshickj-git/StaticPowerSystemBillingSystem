import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { APP_ID, type FileEntry, type Manifest, type Progress, type Receipt } from './types';

/** A problem that is explained to the person as it is. */
export class SetupError extends Error {}

const BLOCK = 1 << 20;
const exists = (p: string): boolean => fs.existsSync(p);

/** The full form of a path. Windows sometimes gives an old short one, such as PROGRA~1. */
export function fullPath(p: string): string {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
}
export const samePath = (a: string, b: string): boolean => fullPath(a).toLowerCase() === fullPath(b).toLowerCase();

export function readManifest(base: string): Manifest {
  const m = JSON.parse(fs.readFileSync(path.join(base, 'setup', 'files.json'), 'utf8')) as Manifest;
  // Nothing may ever be written outside the software's own folder.
  for (const f of m.files) for (const p of [f.path, f.to ?? f.path]) if (!safePath(p)) throw new SetupError('The list of files is damaged.');
  return m;
}

/** Plain names with forward slashes, and no way out of the folder. */
export const safePath = (p: string): boolean => /^[\w .@+-]+(\/[\w .@+-]+)*$/.test(p) && !p.split('/').some((s) => /^\.+$|[. ]$/.test(s));

/** Runs something that fails for a moment while a virus scanner is looking at the file. */
async function patiently<T>(action: () => T, tries = 24): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return action();
    } catch (e) {
      if (i >= tries || !['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e;
      await wait(250);
    }
  }
}

/** Reads a file in blocks, optionally writing each block to a new file, and returns its SHA-256. */
async function pass(from: string, to: string | null, onBytes: (n: number) => void): Promise<string> {
  const input = await fs.promises.open(from, 'r');
  let output: fs.promises.FileHandle | null = null;
  try {
    if (to) output = await fs.promises.open(to, 'wx');
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(BLOCK);
    for (;;) {
      const { bytesRead } = await input.read(buffer, 0, BLOCK, null);
      if (!bytesRead) break;
      const block = buffer.subarray(0, bytesRead);
      hash.update(block);
      if (output) await output.writeFile(block);
      onBytes(bytesRead);
    }
    return hash.digest('hex');
  } finally {
    await output?.close();
    await input.close();
  }
}

/** The files that are missing, or whose size is wrong. It does not read them, so it is immediate. */
export const missingFiles = (base: string, files: FileEntry[]): string[] =>
  files.filter((f) => fs.statSync(path.join(base, f.path), { throwIfNoEntry: false })?.size !== f.size).map((f) => f.path);

/** Reads every file and returns the ones that are missing or damaged. */
export async function damagedFiles(base: string, files: FileEntry[], label: string, progress: (p: Progress) => void): Promise<string[]> {
  const bad = missingFiles(base, files);
  const total = files.reduce((n, f) => n + f.size, 0);
  let done = 0;
  for (const f of files) {
    if (bad.includes(f.path)) continue;
    const sha = await pass(path.join(base, f.path), null, (n) => { done += n; progress({ label, done, total }); });
    if (sha !== f.sha256) bad.push(f.path);
  }
  return bad;
}

const receiptFile = (dir: string): string => path.join(dir, 'installed.json');

export function readReceipt(dir: string): Receipt | null {
  try {
    const r = JSON.parse(fs.readFileSync(receiptFile(dir), 'utf8')) as Receipt;
    return r.id === APP_ID && typeof r.version === 'string' && Array.isArray(r.files) && r.files.every((f) => typeof f === 'string' && safePath(f)) ? r : null;
  } catch {
    return null;
  }
}

/** Every folder of these files, deepest first, so that each one is empty when its turn comes. */
export function foldersOf(files: string[]): string[] {
  const all = new Set<string>();
  for (const f of files) for (let d = path.posix.dirname(f); d !== '.'; d = path.posix.dirname(d)) all.add(d);
  return [...all].sort((a, b) => b.split('/').length - a.split('/').length || b.localeCompare(a));
}

/** Removes only the files that were put there. Anything else in the folder stays, and so does the folder then. */
async function removeListed(dir: string, files: string[]): Promise<void> {
  for (const f of files) await patiently(() => fs.rmSync(path.join(dir, f), { force: true }));
  await patiently(() => fs.rmSync(receiptFile(dir), { force: true }));
  for (const d of [...foldersOf(files), '.']) {
    try {
      fs.rmdirSync(path.join(dir, d));
    } catch { /* not empty: something else is kept there */ }
  }
}

const oldName = (target: string, n: number): string => (n === 1 ? `${target}.old` : `${target}.old${n}`);

/** Something a person saved in the program folder moves along to the new version. */
function keepOwnFiles(from: string, to: string, listed: Set<string>, sub = ''): void {
  for (const e of fs.readdirSync(path.join(from, sub), { withFileTypes: true })) {
    const rel = sub ? `${sub}/${e.name}` : e.name;
    if (e.isDirectory()) {
      keepOwnFiles(from, to, listed, rel);
      // A folder of their own is empty now.
      try { fs.rmdirSync(path.join(from, rel)); } catch { /* it still has the program's files */ }
    } else if (!listed.has(rel) && rel !== 'installed.json' && !exists(path.join(to, rel))) {
      fs.mkdirSync(path.dirname(path.join(to, rel)), { recursive: true });
      fs.renameSync(path.join(from, rel), path.join(to, rel));
    }
  }
}

/**
 * Puts the local version in its folder. Everything is copied and checked in a new folder first, which
 * then takes the place of the old one in a single step, so a failure leaves the earlier version as it was.
 */
export async function installLocal(base: string, manifest: Manifest, target: string, label: string, progress: (p: Progress) => void): Promise<void> {
  const files = manifest.files.filter((f) => f.to);
  const fresh = `${target}.new`;
  await patiently(() => fs.rmSync(fresh, { recursive: true, force: true }));
  // An earlier attempt was stopped, for example by a power cut, after it moved the old version away.
  const left = [1, 2, 3, 4, 5].map((n) => oldName(target, n)).find((p) => readReceipt(p));
  if (!exists(target) && left) await patiently(() => fs.renameSync(left, target));

  const total = files.reduce((n, f) => n + f.size, 0);
  let done = 0;
  try {
    for (const f of files) {
      const to = path.join(fresh, f.to!);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      const sha = await pass(path.join(base, f.path), to, (n) => { done += n; progress({ label, done, total }); });
      if (sha !== f.sha256) throw new SetupError(`This file is damaged: ${f.path}`);
    }
    const receipt: Receipt = { id: APP_ID, version: manifest.version, files: files.map((f) => f.to!) };
    fs.writeFileSync(receiptFile(fresh), JSON.stringify(receipt, null, 1));
  } catch (e) {
    await patiently(() => fs.rmSync(fresh, { recursive: true, force: true })).catch(() => undefined);
    throw e;
  }

  const before = readReceipt(target);
  let old = '';
  for (let n = 1; !old; n++) {
    const name = oldName(target, n);
    if (exists(name)) await removeListed(name, readReceipt(name)?.files ?? []).catch(() => undefined);
    if (!exists(name)) old = name;
  }
  try {
    if (exists(target)) await patiently(() => fs.renameSync(target, old));
  } catch (e) {
    await patiently(() => fs.rmSync(fresh, { recursive: true, force: true })).catch(() => undefined);
    throw new SetupError(`The earlier version is in use, so it could not be replaced. Close the software, and try again. (${(e as Error).message})`);
  }
  try {
    await patiently(() => fs.renameSync(fresh, target));
  } catch (e) {
    if (exists(old) && !exists(target)) await patiently(() => fs.renameSync(old, target));
    throw e;
  }
  try {
    if (exists(old)) {
      const listed = before?.files ?? [];
      keepOwnFiles(old, target, new Set(listed));
      await removeListed(old, listed);
    }
  } catch { /* the new version is in place; leftovers of the old one do no harm */ }
}

/** The program that is kept running while it removes itself is the last to go. */
export const RUNTIME = 'node_modules/electron/dist/electron.exe';

/**
 * A program cannot delete itself while it runs. This small script waits for it to close, and then removes
 * the listed files and the folders that are empty afterwards. It never removes a folder with anything else in it.
 */
export function removalScript(files: string[]): string {
  if (!files.every(safePath)) throw new SetupError('The list of files is damaged.');
  const win = (p: string) => p.replace(/\//g, '\\');
  const list = [...files.filter((f) => f !== RUNTIME), 'installed.json'];
  return [
    '@echo off',
    'setlocal',
    'if not exist "%SPS_REMOVE%\\installed.json" exit /b 1',
    'for /l %%i in (1,1,90) do (',
    `  del /f /q "%SPS_REMOVE%\\${win(RUNTIME)}" >nul 2>nul`,
    `  if not exist "%SPS_REMOVE%\\${win(RUNTIME)}" goto closed`,
    '  ping -n 2 127.0.0.1 >nul',
    ')',
    'exit /b 1',
    ':closed',
    'ping -n 2 127.0.0.1 >nul',
    ...list.map((f) => `del /f /q "%SPS_REMOVE%\\${win(f)}" >nul 2>nul`),
    ...foldersOf(files).map((d) => `rmdir "%SPS_REMOVE%\\${win(d)}" >nul 2>nul`),
    'rmdir "%SPS_REMOVE%" >nul 2>nul',
    '(goto) 2>nul & del /f /q "%~f0"',
    '',
  ].join('\r\n');
}

/** The software locks this file while it is open, whichever way it was set up. Nothing is read or changed. */
export function isOpen(dataDir: string): boolean {
  try {
    fs.closeSync(fs.openSync(path.join(dataDir, 'lockfile'), 'r+'));
    return false;
  } catch (e) {
    return ['EBUSY', 'EPERM', 'EACCES'].includes((e as NodeJS.ErrnoException).code ?? '');
  }
}

/** Free space where this folder is, or will be. */
export function freeSpace(target: string): number {
  let dir = target;
  while (!exists(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir);
  const s = fs.statfsSync(dir);
  return s.bavail * s.bsize;
}
