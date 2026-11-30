import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';
import { buildPrintModel, documentHtml, LAYOUT_IDS, LAYOUTS, printableFromVoucher, reportCsv, reportHtml, voucherHtml } from '@shared/print';
import { REPORTS } from '@shared/reports';
import type { DocLine, VoucherType } from '@shared/types';
import { Db } from '../src/main/db';
import { createPack, packEnd, packPreview } from '../src/main/export/auditor';
import { documentName, invoiceBank, renderDocument, renderReport, saveDocument, saveReport } from '../src/main/export/documents';
import { tallyMasters, tallyVouchers } from '../src/main/export/tally';
import { addReportSheet, invoiceWorkbook, moneyFormat, newWorkbook, sheetName, workbookBytes } from '../src/main/export/xlsx';
import type { Printer } from '../src/main/printer';
import { loadDemo } from '../src/main/services/demo';
import { addAttachments } from '../src/main/services/files';
import { IMPORT_SHEETS, importTemplate, runImport } from '../src/main/services/importer';
import { listLedgers, listParties, saveItem, saveParty } from '../src/main/services/masters';
import { runReport } from '../src/main/services/reports';
import { EMPTY_COMPANY, getCompany, getPrefs, nextNumber, savePrefs } from '../src/main/services/settings';
import { getVoucher, listVouchers, saveVoucher } from '../src/main/services/vouchers';
import { signPdf } from '../src/main/sign';
import { BUYER, OUTSIDER, sampleBooks, sampleCompanies } from './sample';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sps-export-'));
after(() => fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
const line = (p: Partial<DocLine> = {}): DocLine => ({
  itemId: null, ledgerId: null, name: 'UPS', details: '', kind: 'goods', hsn: '8504', qty: 1, unit: 'nos', rate: 1000, discountPct: 0, gstRate: 18, ...p,
});
async function blankPdf(): Promise<Buffer> {
  const d = await PDFDocument.create();
  d.addPage([595, 842]);
  return Buffer.from(await d.save());
}
const fakePrinter: Printer = { pdf: blankPdf, png: async () => Buffer.from('png'), print: async () => true };

test('Excel invoice: every formula gives exactly the saved figure', async () => {
  const db = sampleBooks(new Db(':memory:'));
  const company = { ...getCompany(db) };
  const buyer = listParties(db).find((p) => p.name === 'EXAMPLE BUYERS')!;
  const cases: Parameters<typeof saveVoucher>[1][] = [
    { type: 'invoice', date: '2026-11-01', partyId: buyer.id, lines: [line({ qty: 3, rate: 333.33, discountPct: 7.5 }), line({ hsn: '8507', qty: 0.333, rate: 99999.9999, gstRate: 5 })], docDiscount: 12345 },
    { type: 'invoice', date: '2026-11-01', partyId: buyer.id, pos: '29', lines: Array.from({ length: 12 }, (_, i) => line({ qty: i + 1, rate: 1234.567 * (i + 1) })) },
    { type: 'invoice', date: '2026-11-01', partyId: buyer.id, lines: [line({ rate: 1.005, qty: 1 }), line({ rate: 0.335, qty: 3 })], roundOff: false },
    { type: 'quotation', date: '2026-11-01', partyId: buyer.id, lines: [line({ rate: 12345678.9, qty: 11 })] },
  ];
  const ids = [listVouchers(db, { types: ['invoice'] })[0].id, ...cases.map((c) => saveVoucher(db, c).id)];
  for (const id of ids) {
    const v = getVoucher(db, id);
    const model = buildPrintModel({ company, prefs: getPrefs(db), bank: invoiceBank(db), template: { layout: 'classic', config: LAYOUTS.classic.config }, doc: printableFromVoucher(v) });
    assert.equal(model.totals.total, v.total, 'what is printed is what was saved');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await workbookBytes(invoiceWorkbook(model, 'classic', v.total))) as unknown as ArrayBuffer);
    const ws = wb.worksheets[0];
    const value = (ref: string): number => {
      const cell = ws.getCell(ref).value;
      return cell && typeof cell === 'object' && 'formula' in cell ? evaluate(String(cell.formula)) : Number(cell ?? 0);
    };
    /** Works out the small set of formulas the invoice uses, the way Excel would. */
    const evaluate = (f: string): number => {
      const js = f.replace(/SUM\(([A-Z])(\d+):[A-Z](\d+)\)/g, (_, c, a, b) => `(${Array.from({ length: b - a + 1 }, (_x, i) => value(`${c}${Number(a) + i}`)).join('+')})`)
        .replace(/\b([A-Z])(\d+)\b/g, (_, c, r) => `(${value(`${c}${r}`)})`)
        .replace(/ROUND\(/g, 'R(');
      const R = (n: number, d: number) => Math.sign(n) * Math.round(Number((Math.abs(n) * 10 ** d).toPrecision(13))) / 10 ** d;
      return new Function('R', `return ${js}`)(R) as number;
    };
    let formulas = 0;
    let totalSeen = false;
    ws.eachRow((row) => row.eachCell((cell) => {
      const x = cell.value;
      if (x && typeof x === 'object' && 'formula' in x && cell.address === cell.master.address) {
        formulas++;
        assert.ok(Math.abs(evaluate(String(x.formula)) - Number(x.result ?? 0)) < 0.0051, `${v.number} ${cell.address}: ${x.formula} = ${evaluate(String(x.formula))}, saved ${x.result}`);
        if (Math.round(Number(x.result) * 100) === v.total) totalSeen = true;
      }
      if (typeof x === 'number' && x < 0) assert.ok(!String(cell.numFmt).includes(';'), 'negative numbers use a one-part format, so the minus sign always shows');
    }));
    assert.ok(formulas >= 5 && totalSeen, `${v.number}: ${formulas} formulas`);
  }
});

test('Excel details: number formats and sheet names', () => {
  for (const n of [-0.4, -500, -123456, -99999999]) assert.ok(!moneyFormat(n).includes(';'));
  for (const n of [0, 500, 123456, 99999999]) assert.ok(moneyFormat(n).startsWith('[<100000]'));
  const wb = newWorkbook('x');
  const add = (n: string) => wb.addWorksheet(sheetName(wb, n)).name;
  assert.equal(add('SPS/26-27/75'), 'SPS 26-27 75');
  assert.equal(add('sps 26-27 75'), 'sps 26-27 75 (2)');
  assert.equal(add("'[]:*?'"), 'Sheet');
  assert.ok(add('x'.repeat(60)).length <= 31 && add('x'.repeat(60)).length <= 31);
  // Long names are cut between words, without half a bracket.
  assert.equal(add('P&L - Trading and P&L (T format)'), 'P&L - Trading and P&L');
  assert.equal(add('Exactly thirty one letters long'), 'Exactly thirty one letters long');

  // Text straight after a number has a gap, so the two never touch.
  const ws = addReportSheet(wb, 'Gap', 'Gap', '', {
    id: 'gap', title: 'Gap', columns: [{ key: 'a', label: 'A' }, { key: 'b', label: 'B', type: 'money' }, { key: 'c', label: 'C' }, { key: 'd', label: 'D' }],
    rows: [{ indent: 2, cells: { a: 'x', b: 100, c: 'y', d: 'z' } }],
  }, { ...EMPTY_COMPANY, name: 'Gap' });
  const last = ws.lastRow!;
  assert.deepEqual([1, 2, 3, 4].map((i) => last.getCell(i).alignment?.indent ?? 0), [2, 0, 1, 0]);
  assert.deepEqual([1, 2, 3, 4].map((i) => ws.getRow(last.number - 1).getCell(i).alignment?.indent ?? 0), [0, 0, 1, 0]);
});

test('printed pages never run anything typed by a person', () => {
  const db = sampleBooks(new Db(':memory:'));
  const bad = '<script>alert(1)</script><img src=x onerror=alert(1)>"\'';
  const p = saveParty(db, { name: `Evil ${bad}`, kind: 'customer', address: bad, city: bad, stateCode: '33' });
  const lines = [line({ name: bad, details: bad, unit: '<b>' })];
  const company = { ...getCompany(db), name: bad, tagline: bad, address: bad, phone: bad };
  for (const type of ['invoice', 'quotation', 'challan', 'credit_note'] as VoucherType[]) {
    const v = saveVoucher(db, { type, date: '2026-11-01', partyId: p.id, lines, notes: bad, terms: bad, refs: [{ id: 'x', label: bad, value: bad }], narration: bad });
    for (const layout of LAYOUT_IDS) {
      const html = documentHtml({
        company, prefs: { declaration: bad }, bank: { accountName: bad, accountNo: bad, bankName: bad, branch: bad, ifsc: bad, upiId: 'a@b' },
        template: { layout, config: { ...LAYOUTS[layout].config, companyName: bad, footer: bad, itemLabel: bad, billToLabel: bad } }, doc: printableFromVoucher(v),
      }, ['original', 'duplicate', 'triplicate']);
      assert.ok(!/<script>|<img src=x/.test(html), `${type} ${layout}`);
      assert.equal(html.match(/data-sheet>/g)?.length, 3);
    }
    assert.ok(!/<script>|<img src=x/.test(voucherHtml(v, company)));
  }
  for (const info of REPORTS.filter((r) => !r.needs)) {
    const report = runReport(db, info.id, { from: '2026-04-01', to: '2027-03-31' });
    assert.ok(!/<script>|<img src=x/.test(reportHtml([report], company, true)), info.id);
  }
  // A name that starts like a formula must not become one in a CSV file.
  saveParty(db, { name: '=HYPERLINK("http://x")', kind: 'customer', stateCode: '33', opening: 5000 });
  const csv = reportCsv(runReport(db, 'receivables', { from: '2026-04-01', to: '2027-03-31' }));
  assert.match(csv, /"'=HYPERLINK/);
});

test('documents and reports save under automatic names', async () => {
  const c = sampleCompanies(path.join(temp, 'd', 'data'), path.join(temp, 'd', 'docs'));
  const s = c.session;
  const [inv] = listVouchers(s.db, { types: ['invoice'] });
  const first = await saveDocument(s, fakePrinter, inv.id, 'pdf');
  assert.match(first, /SAMPLE POWER SYSTEMS\\FY 2026-27\\Invoices\\SPS-26-27-75_EXAMPLE BUYERS_06-10-2026\.pdf$/);
  assert.match(await saveDocument(s, fakePrinter, inv.id, 'pdf'), /\(2\)\.pdf$/);
  assert.match(await saveDocument(s, fakePrinter, inv.id, 'xlsx'), /06-10-2026\.xlsx$/);
  assert.match(await saveDocument(s, fakePrinter, inv.id, 'png'), /\.png$/);
  savePrefs(s.db, { filePattern: '{item}_{ddmmyyyy}', exportFolder: path.join(temp, 'd', 'My invoices') });
  assert.equal(documentName(s.db, getVoucher(s.db, inv.id)), '6kVA-192V Online UPS_06102026');
  assert.match(await saveDocument(s, fakePrinter, inv.id, 'pdf'), /My invoices\\FY 2026-27\\Invoices\\6kVA-192V Online UPS_06102026\.pdf$/);
  const cash = listLedgers(s.db).find((l) => l.code === 'CASH')!;
  const r = saveVoucher(s.db, { type: 'receipt', date: '2026-11-01', partyId: inv.partyId, accountId: cash.id, amount: 100 });
  await assert.rejects(() => renderDocument(s.db, fakePrinter, r.id, 'xlsx'), /save this receipt as a PDF/);
  const report = runReport(s.db, 'ledger', { from: '2026-10-01', to: '2026-10-31', ledgerId: cash.id });
  assert.match(await saveReport(s, fakePrinter, report, 'csv'), /Ledger Statement - Cash - Oct 2026\.csv$/);
  for (const info of REPORTS.filter((x) => !x.needs)) {
    const bytes = await renderReport(s.db, fakePrinter, runReport(s.db, info.id, { from: '2026-04-01', to: '2027-03-31' }), 'xlsx');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(bytes as unknown as ArrayBuffer);
    assert.ok(wb.worksheets.length > 0, info.id);
  }
  c.shutdown();
});

test('auditor pack has everything and its ZIP opens', async () => {
  const c = sampleCompanies(path.join(temp, 'p', 'data'), path.join(temp, 'p', 'docs'));
  const s = c.createDemo();
  const bill = path.join(temp, 'bill photo.jpg');
  fs.writeFileSync(bill, 'jpg');
  const month = listVouchers(s.db, { types: ['purchase'] })[0].date.slice(0, 7);
  const from = `${month}-01`;
  const to = `${month}-28`;
  const buys = listVouchers(s.db, { types: ['purchase'], from, to });
  addAttachments(s.db, s.filesDir, buys[0].id, [bill, bill]);
  // A finished period keeps its end date; an unfinished one stops at today or the last entry.
  assert.equal(packEnd(s.db, '2000-01-01', '2000-12-31', '2026-11-30'), '2000-12-31');
  const lastEntry = s.db.value<string>('SELECT MAX(date) FROM vouchers');
  assert.equal(packEnd(s.db, '2020-01-01', '2099-03-31', '2098-11-30'), '2098-11-30');
  assert.equal(packEnd(s.db, '2020-01-01', '2099-03-31', '2020-02-01'), lastEntry);
  const preview = packPreview(s.db, from, to);
  assert.ok(preview.counts.length >= 3);
  assert.ok(preview.checks.some((x) => x.report === 'missing-bills'));
  const steps: number[] = [];
  const result = await createPack(s, fakePrinter, { from, to, documents: true, bills: true, tally: true }, (done, total) => { steps.push(done / total); });
  assert.deepEqual(steps, [...steps].sort((a, b) => a - b), 'progress only moves forward');
  assert.equal(steps.at(-1), 1);
  assert.deepEqual(result.problems, []);
  const zip = await JSZip.loadAsync(fs.readFileSync(result.zip));
  const names = Object.values(zip.files).filter((f) => !f.dir).map((f) => f.name.split('/').slice(1).join('/'));
  assert.equal(names.length, result.files);
  for (const n of ['0 Read me first.pdf', '1 Books of account.xlsx', '2 GSTR-1.xlsx', '3 GSTR-3B and GST credit.xlsx', '4 Financial statements.pdf', 'Tally import/1 Tally masters.xml', 'Tally import/2 Tally vouchers.xml']) {
    assert.ok(names.includes(n), n);
  }
  assert.equal(names.filter((n) => n.startsWith('Invoices/')).length, listVouchers(s.db, { types: ['invoice'], from, to }).length);
  assert.equal(names.filter((n) => n.startsWith('Attached bills/Purchase bills/')).length, 2);
  const books = new ExcelJS.Workbook();
  await books.xlsx.readFile(path.join(result.folder, '1 Books of account.xlsx'));
  const sheets = books.worksheets.map((w) => w.name);
  for (const n of ['Contents', 'P&L', 'Balance Sheet', 'Trial Balance', 'Sales', 'Purchases', 'Expenses', 'Cash', 'All Entries', 'Edit Log']) assert.ok(sheets.includes(n), `${n} in ${sheets.join(', ')}`);
  // A second pack gets its own folder.
  const again = await createPack(s, fakePrinter, { from, to, documents: false, bills: false, tally: false }, () => undefined);
  assert.notEqual(again.folder, result.folder);
  c.shutdown();
});

test('Tally files are valid, balanced and use Tally group names', () => {
  const db = new Db(':memory:');
  loadDemo(db, '2026-11-29');
  saveParty(db, { name: 'A & B <Traders> "X"', kind: 'customer', stateCode: '33', opening: 5000 });
  const masters = tallyMasters(db);
  assert.match(masters, /<LEDGER NAME="A &amp; B &lt;Traders&gt; &quot;X&quot;" ACTION="Create">/);
  assert.match(masters, /<OPENINGBALANCE>-50\.00<\/OPENINGBALANCE>/); // debit is negative in Tally
  assert.match(masters, /<PARENT>Sundry Debtors<\/PARENT>/);
  assert.match(masters, /<GSTDUTYHEAD>Central Tax<\/GSTDUTYHEAD>/);
  const v = tallyVouchers(db, '2026-04-01', '2027-03-31');
  const posted = db.value<number>("SELECT COUNT(DISTINCT voucherId) FROM posted");
  assert.equal(v.count, posted);
  const names = new Set([...masters.matchAll(/<LEDGER NAME="([^"]+)"/g)].map((m) => m[1]));
  for (const [, body] of v.xml.matchAll(/<VOUCHER ([\s\S]*?)<\/VOUCHER>/g)) {
    const entries = [...body.matchAll(/<ALLLEDGERENTRIES\.LIST><LEDGERNAME>([^<]+)<\/LEDGERNAME><ISDEEMEDPOSITIVE>(Yes|No)<\/ISDEEMEDPOSITIVE><ISPARTYLEDGER>(?:Yes|No)<\/ISPARTYLEDGER><AMOUNT>(-?[\d.]+)<\/AMOUNT>(.*?)<\/ALLLEDGERENTRIES\.LIST>/g)];
    assert.ok(entries.length >= 2);
    assert.equal(entries.reduce((n, e) => n + Math.round(Number(e[3]) * 100), 0), 0, 'each voucher balances');
    for (const e of entries) {
      assert.ok(names.has(e[1]), `ledger ${e[1]} is in the masters file`);
      assert.equal(e[2] === 'Yes', Number(e[3]) < 0);
      const bills = [...e[4].matchAll(/<AMOUNT>(-?[\d.]+)<\/AMOUNT>/g)].reduce((n, b) => n + Math.round(Number(b[1]) * 100), 0);
      if (e[4]) assert.equal(bills, Math.round(Number(e[3]) * 100), 'bill references add up to the ledger amount');
    }
  }
  for (const doc of [masters, v.xml]) {
    const open = [...doc.matchAll(/<([A-Z][A-Z.]*)(?: [^>]*)?>/g)].length;
    const close = [...doc.matchAll(/<\/([A-Z][A-Z.]*)>/g)].length;
    assert.equal(open, close, 'every tag is closed');
  }
});

test('Excel import: check first, all or nothing, and safe to repeat', async () => {
  const db = sampleBooks(new Db(':memory:'));
  const file = path.join(temp, 'import.xlsx');
  fs.writeFileSync(file, await importTemplate());
  await assert.rejects(() => runImport(db, file, false), /no rows/);

  const fill = async (rows: Record<string, (string | number | Date | null)[][]>) => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await importTemplate()) as unknown as ArrayBuffer);
    for (const [name, list] of Object.entries(rows)) for (const r of list) wb.getWorksheet(name)!.addRow(r);
    await wb.xlsx.writeFile(file);
  };
  // The examples shown in the help must themselves import without a mistake.
  await fill(Object.fromEntries(IMPORT_SHEETS.map((s) => [s.name, [s.example]])));
  const example = await runImport(db, file, false);
  assert.deepEqual(example.errors, []);
  assert.deepEqual([example.customers, example.suppliers, example.items, example.sales, example.purchases, example.receipts], [1, 1, 1, 1, 1, 1]);
  assert.equal(listVouchers(db, { types: ['invoice'] }).length, 1, 'a check saves nothing');

  const dt = new Date(Date.UTC(2026, 3, 10));
  const good = {
    Customers: [['New Customer', OUTSIDER, '', 'Line 1', 'Pune', 411001, 9800000000, '', '', 45, '1,500.50']],
    Items: [['Widget', 'Goods', '8504', 'nos', 100, 80, 0.18, 'Yes', 5, 80, 1], ['AMC', 'Service', '998719', 'year', 5000, null, 18, '', null, null, null]],
    Sales: [
      ['SPS/26-27/1', dt, 'New Customer', '', '', 'Widget', '', 2, '', 100, 0, 18, 236, '15-04-2026', 'example bank'],
      ['SPS/26-27/2', 46123, 'Walk-in Kerala', '', 'kerala', 'Widget', '', 1, '', 100, 10, 0.18, null, null, null],
      [null, null, null, null, null, 'Loose item', '8507', 3, 'nos', 50, null, 18, null, null, null],
      ['SPS/26-27/75', '06-10-2026', 'EXAMPLE BUYERS', BUYER, '', 'x', '8504', 1, '', 1, 0, 18, null, null, null],
    ],
    Purchases: [['B-1', '46117', 'New Supplier', BUYER, '', 'Widget', '', 10, '', 80, 0, 18, 'Yes', 944, '20-04-2026', 'Example Bank']],
  };
  // One bad row anywhere stops the whole import, and each mistake names its row.
  await fill({ ...good, Sales: [...good.Sales, ['SPS/26-27/3', '31-02-2026', 'Bad Date', '', '', 'x', '', 1, '', 1, 0, 18], ['SPS/26-27/4', '12-04-2026', 'Bad GST', BUYER.replace(/.$/, 'Y'), '', 'x', '', 1, '', 1, 0, 18], ['SPS/26-27/5', '12-04-2026', 'No bank', '', '', 'x', '', 1, '', 1, 0, 18, 5, null, 'ICICI'], ['SPS/26-27/6', '12-04-2026', 'No bank', '', '', 'x', '', 1, '', 'abc', 0, 18]] });
  const check = await runImport(db, file, false);
  assert.deepEqual(check.errors.map((e) => `${e.sheet} ${e.row}: ${e.message}`).sort().map((e) => e.slice(0, 7)), ['Sales 6', 'Sales 7', 'Sales 8', 'Sales 9'], JSON.stringify(check.errors, null, 1));
  assert.match(check.errors.find((e) => e.row === 6)!.message, /31-02-2026.*not a valid date/);
  assert.match(check.errors.find((e) => e.row === 7)!.message, /typing mistake/);
  assert.match(check.errors.find((e) => e.row === 8)!.message, /account called "ICICI"/);
  assert.match(check.errors.find((e) => e.row === 9)!.message, /Rate "abc" is not a number/);
  await assert.rejects(() => runImport(db, file, true), /Nothing was imported/);
  assert.equal(listParties(db).some((p) => p.name === 'New Customer'), false);

  await fill(good);
  const planned = await runImport(db, file, false);
  const done = await runImport(db, file, true);
  assert.deepEqual(done, planned, 'the import does exactly what the check said');
  assert.deepEqual([done.customers, done.suppliers, done.items, done.sales, done.purchases, done.receipts, done.payments, done.skipped.length], [2, 1, 2, 2, 1, 1, 1, 1]);
  const sale = listVouchers(db, { types: ['invoice'], search: 'SPS/26-27/1' }).find((v) => v.number === 'SPS/26-27/1')!;
  assert.deepEqual([sale.date, sale.igst, sale.total, sale.payStatus], ['2026-04-10', 3600, 23600, 'paid']);
  const kerala = listVouchers(db, { types: ['invoice'], search: 'Walk-in Kerala' })[0];
  assert.equal(kerala.date, '2026-04-11');
  assert.equal(getVoucher(db, kerala.id).lines.length, 2);
  assert.equal(kerala.igst, 1620 + 2700);
  const customer = listParties(db).find((p) => p.name === 'New Customer')!;
  assert.deepEqual([customer.opening, customer.creditDays, customer.pincode, customer.phone], [150050, 45, '411001', '9800000000']);
  assert.equal(listVouchers(db, { types: ['purchase'] })[0].date, '2026-04-05');
  // Numbering carries on from the highest number, and importing again changes nothing.
  assert.equal(nextNumber(db, 'invoice', '2026-11-29').number, 'SPS/26-27/76');
  const again = await runImport(db, file, true);
  assert.deepEqual([again.customers, again.items, again.sales, again.purchases, again.receipts, again.skipped.length], [0, 0, 0, 0, 0, 7]);

  fs.writeFileSync(file, 'not excel');
  await assert.rejects(() => runImport(db, file, false), /could not be read/);
});

test('a signed PDF really verifies, and any change breaks it', async () => {
  // A throwaway certificate in a file. Nothing is added to this computer's certificates.
  const pfx = path.join(temp, 'test.pfx');
  const ps = (script: string, env: Record<string, string> = {}) =>
    execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(`$ProgressPreference='SilentlyContinue';$ErrorActionPreference='Stop';${script}`, 'utf16le').toString('base64')],
      { env: { ...process.env, ...env }, encoding: 'utf8' }).trim();
  ps(`$rsa=[Security.Cryptography.RSA]::Create(2048);
    $req=New-Object Security.Cryptography.X509Certificates.CertificateRequest('CN=Test Signer',$rsa,[Security.Cryptography.HashAlgorithmName]::SHA256,[Security.Cryptography.RSASignaturePadding]::Pkcs1);
    $cert=$req.CreateSelfSigned([DateTimeOffset]::Now.AddDays(-1),[DateTimeOffset]::Now.AddDays(30));
    [IO.File]::WriteAllBytes($env:OUT,$cert.Export('Pfx','secret'))`, { OUT: pfx });
  const original = await blankPdf();
  const signed = await signPdf(original, { pfx, password: 'secret' }, { name: 'Test Signer', reason: 'Issued by SPS', location: 'Chennai' });
  assert.equal((await PDFDocument.load(signed)).getPageCount(), 1);

  const [, a, b, c, d] = /\/ByteRange \[(\d+) (\d+) (\d+) (\d+)\]/.exec(signed.toString('latin1'))!.map(Number);
  assert.equal(a, 0);
  assert.equal(c + d, signed.length, 'the signature covers the file to its last byte');
  assert.equal(signed.toString('latin1', b, b + 1) + signed.toString('latin1', c - 1, c), '<>');
  const verify = (pdf: Buffer): string => {
    const data = path.join(temp, 'data.bin');
    const sig = path.join(temp, 'sig.bin');
    fs.writeFileSync(data, Buffer.concat([pdf.subarray(0, b), pdf.subarray(c)]));
    fs.writeFileSync(sig, Buffer.from(pdf.toString('latin1', b + 1, c - 1), 'hex'));
    return ps(`Add-Type -AssemblyName System.Security;
      $raw=[IO.File]::ReadAllBytes($env:SIG); $len=($raw[2]*256)+$raw[3]+4; $der=New-Object byte[] $len; [Array]::Copy($raw,$der,$len);
      $cms=New-Object Security.Cryptography.Pkcs.SignedCms((New-Object Security.Cryptography.Pkcs.ContentInfo(,[IO.File]::ReadAllBytes($env:DATA))),$true);
      $cms.Decode($der); try { $cms.CheckSignature($true); 'valid ' + $cms.SignerInfos[0].DigestAlgorithm.Value + ' ' + $cms.SignerInfos[0].Certificate.GetNameInfo('SimpleName',$false) } catch { 'broken' }`, { DATA: data, SIG: sig });
  };
  assert.equal(verify(signed), 'valid 2.16.840.1.101.3.4.2.1 Test Signer');
  const changed = Buffer.from(signed);
  changed[200] ^= 1;
  assert.equal(verify(changed), 'broken');
  await assert.rejects(() => signPdf(original, { pfx, password: 'wrong' }, { name: 'x', reason: '', location: '' }), /could not sign/);
  await assert.rejects(() => signPdf(original, { thumbprint: '0'.repeat(40) }, { name: 'x', reason: '', location: '' }), /not found/);
});

test('items and stock in the invoice export keep their units', () => {
  const db = sampleBooks(new Db(':memory:'));
  const item = saveItem(db, { name: 'Cable', unit: 'mtr', hsn: '8544' });
  const v = saveVoucher(db, { type: 'invoice', date: '2026-11-01', partyId: listParties(db)[0].id, lines: [line({ itemId: item.id, name: 'Cable', unit: 'mtr', qty: 2.5 }), line({ unit: 'nos' })] });
  const m = buildPrintModel({ company: getCompany(db), prefs: getPrefs(db), bank: null, template: { layout: 'classic', config: LAYOUTS.classic.config }, doc: printableFromVoucher(v) });
  assert.deepEqual([m.lines[0].qty, m.lines[0].unit, m.totalQty], ['2.5', 'mtr', '']);
});
