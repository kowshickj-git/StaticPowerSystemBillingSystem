import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { today } from '@shared/dates';
import type { DocLine } from '@shared/types';
import { Companies } from '../src/main/companies';
import { OUTSIDER, SAMPLE, sampleBooks, sampleCompanies, SELLER } from './sample';
import { AppError, Db } from '../src/main/db';
import { autoBackup, fullBackup, listBackups } from '../src/main/services/backup';
import { balanceSheet, cashBelowZero, outstanding, trialBalance } from '../src/main/services/books';
import { dashboard } from '../src/main/services/dashboard';
import { loadDemo } from '../src/main/services/demo';
import { addAttachments, attachmentFile, freePath, removeAttachment, writeSafely } from '../src/main/services/files';
import { gstEntryPreview, postGstEntry } from '../src/main/services/gstEntry';
import { listItems, listLedgers, saveParty, systemLedger } from '../src/main/services/masters';
import { initBooks } from '../src/main/services/seed';
import { getCompany, getPrefs, saveCompany, savePrefs } from '../src/main/services/settings';
import { getTemplate, listTemplates, removeTemplate, saveTemplate, setDefaultTemplate } from '../src/main/services/templates';
import { getVoucher, listVouchers, saveVoucher } from '../src/main/services/vouchers';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sps-test-'));
after(() => fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
const where = (name: string) => [path.join(temp, name, 'data'), path.join(temp, name, 'docs')] as const;
const line = (p: Partial<DocLine> = {}): DocLine => ({
  itemId: null, ledgerId: null, name: 'UPS', details: '', kind: 'goods', hsn: '8504', qty: 1, unit: 'nos', rate: 1000, discountPct: 0, gstRate: 18, ...p,
});

test('companies: first start, switching, separate books and safe removal', () => {
  const [root, docs] = where('a');
  let c = new Companies(root, docs);
  // A new computer has no company and nothing built in. The Welcome page sets up the first one.
  assert.equal(c.start(), null);
  assert.ok(!(c.session as unknown), 'no company is open');
  assert.deepEqual(c.list(), []);
  assert.throws(() => c.create({ ...SAMPLE, gstin: SELLER.replace(/.$/, 'A') }), /typing mistake/);
  assert.deepEqual(c.list(), [], 'a mistake on the Welcome page leaves nothing behind');
  sampleBooks(c.create(SAMPLE).db);
  assert.match(c.session.outDir, /SAMPLE POWER SYSTEMS$/);
  const first = c.session.id;
  c.create({ name: 'Second Firm', stateCode: '29' });
  assert.equal(listVouchers(c.session.db, { types: ['invoice'] }).length, 0);
  assert.throws(() => c.create({ name: 'second firm', stateCode: '29' }), /already exists/);
  assert.throws(() => c.create({ name: 'No State' }), /Choose your state/);
  assert.equal(c.list().length, 2, 'a failed company leaves nothing behind');
  saveCompany(c.session.db, { name: 'Second Firm Ltd' });
  c.syncName();
  c.close();

  // The last company used opens again; a damaged list is rebuilt from the folders.
  c = new Companies(root, docs);
  assert.equal(getCompany(c.start()!.db).name, 'Second Firm Ltd');
  c.close();
  fs.writeFileSync(path.join(root, 'companies.json'), '{ broken');
  c = new Companies(root, docs);
  c.start();
  assert.deepEqual(c.list().map((x) => x.name).sort(), ['SAMPLE POWER SYSTEMS', 'Second Firm Ltd']);
  c.open(first);
  assert.equal(listVouchers(c.session.db, { types: ['invoice'] }).length, 1);
  assert.throws(() => c.open('../../etc'), AppError);
  const kept = c.remove(c.list().find((x) => x.name === 'Second Firm Ltd')!.id)!;
  assert.ok(fs.existsSync(path.join(kept, 'books.sqlite')), 'removed books are kept');
  assert.throws(() => c.remove(first), /only company/);
  c.shutdown();
});

test('backups: automatic, full, restore, and bad files are refused', async () => {
  const [root, docs] = where('b');
  const c = sampleCompanies(root, docs);
  const bill = path.join(temp, 'bill.pdf');
  fs.writeFileSync(bill, '%PDF-1.4 test');
  const inv = listVouchers(c.session.db, { types: ['invoice'] })[0];
  const file = addAttachments(c.session.db, c.session.filesDir, inv.id, [bill])[0];

  assert.equal(autoBackup(c.place).done, true);
  assert.equal(autoBackup(c.place).done, false, 'nothing changed, so no new copy');
  const folder = path.dirname(listBackups(c.place)[0].file);
  assert.equal(fs.readdirSync(path.join(folder, 'files')).length, 1);
  const zip = path.join(temp, 'full.zip');
  await fullBackup(c.place, zip);

  // Make changes after the backup, then go back.
  const partyId = inv.partyId!;
  saveVoucher(c.session.db, { type: 'invoice', date: '2026-11-01', partyId, lines: [line()] });
  removeAttachment(c.session.db, c.session.filesDir, file.id);
  assert.equal(attachmentFile(c.session.db, c.session.filesDir, file.id), null);
  const kept = await c.restore(zip);
  assert.equal(listVouchers(c.session.db, { types: ['invoice'] }).length, 1);
  assert.equal(fs.readFileSync(attachmentFile(c.session.db, c.session.filesDir, file.id)!.file, 'utf8'), '%PDF-1.4 test');
  // The state before the restore was kept, and can be restored in turn.
  assert.match(kept, /before restore/);
  await c.restore(kept);
  assert.equal(listVouchers(c.session.db, { types: ['invoice'] }).length, 2);

  // Anything that is not a good backup leaves the live books exactly as they are.
  const junk = path.join(temp, 'junk.sqlite');
  fs.writeFileSync(junk, 'this is not a database, just text that is long enough to look like a file'.repeat(50));
  const fake = path.join(temp, 'fake.zip');
  fs.writeFileSync(fake, 'PK not really');
  const empty = path.join(temp, 'empty.sqlite');
  new Db(empty).close();
  const cut = path.join(temp, 'cut.zip');
  fs.writeFileSync(cut, fs.readFileSync(zip).subarray(0, 4000));
  for (const bad of [junk, fake, empty, cut]) await assert.rejects(() => c.restore(bad), /cannot be restored/, bad);
  assert.equal(listVouchers(c.session.db, { types: ['invoice'] }).length, 2);
  assert.equal(c.session.db.integrityProblem(), null);

  // Old automatic copies are cleared, but safety copies are kept.
  savePrefs(c.session.db, { backupKeep: 3 });
  for (let i = 0; i < 4; i++) {
    const stamp = `2020-01-0${i + 1} 120000`;
    fs.copyFileSync(kept, path.join(folder, `books-${stamp}.sqlite`));
  }
  autoBackup(c.place, true);
  const names = fs.readdirSync(folder).filter((f) => f.endsWith('.sqlite'));
  assert.equal(names.filter((n) => !n.includes('before')).length, 3);
  assert.ok(names.some((n) => n.includes('before restore')));

  // Moving to a new computer: the backup becomes the first company there, with its bills.
  savePrefs(c.session.db, { exportFolder: 'Z:\\Only on the old computer', backupFolder2: temp });
  const move = path.join(temp, 'move.zip');
  await fullBackup(c.place, move);
  const [root2, docs2] = where('b2');
  const other = new Companies(root2, docs2);
  assert.equal(other.start(), null);
  for (const bad of [junk, fake, empty, cut]) await assert.rejects(() => other.createFromBackup(bad), /cannot be restored/, bad);
  assert.deepEqual([other.list(), fs.readdirSync(path.join(root2, 'companies'))], [[], []], 'a bad backup leaves nothing behind');
  await other.createFromBackup(move);
  assert.equal(other.list()[0].name, SAMPLE.name);
  assert.match(other.session.outDir, /SAMPLE POWER SYSTEMS$/);
  assert.equal(listVouchers(other.session.db, { types: ['invoice'] }).length, 2);
  assert.equal(fs.readdirSync(other.session.filesDir).length, fs.readdirSync(c.session.filesDir).length);
  const moved = getPrefs(other.session.db);
  assert.deepEqual([moved.exportFolder, moved.backupFolder2], ['', temp], 'only folders that do not exist here are reset');
  assert.equal(fs.existsSync(path.join(other.session.dir, 'restore')), false);
  other.shutdown();
  const again = new Companies(root2, docs2);
  assert.equal(getCompany(again.start()!.db).name, SAMPLE.name, 'it opens again the next day');
  again.shutdown();
  savePrefs(c.session.db, { exportFolder: '', backupFolder2: '' });

  // A missing second folder is reported but does not stop the first backup.
  const blocked = path.join(temp, 'blocked');
  fs.writeFileSync(blocked, 'a file, not a folder');
  savePrefs(c.session.db, { backupFolder2: path.join(blocked, 'sub') });
  const r = autoBackup(c.place, true);
  assert.deepEqual([r.files.length, r.problems.length], [1, 1]);
  c.shutdown();
});

test('files: safe attachments and exports that never overwrite', () => {
  const [root, docs] = where('c');
  const c = sampleCompanies(root, docs);
  const { db, filesDir } = c.session;
  const inv = listVouchers(db, { types: ['invoice'] })[0];
  const exe = path.join(temp, 'virus.exe');
  fs.writeFileSync(exe, 'x');
  const ok = path.join(temp, 'ok.png');
  fs.writeFileSync(ok, 'x');
  assert.throws(() => addAttachments(db, filesDir, inv.id, [ok, exe]), /cannot be attached/);
  assert.equal(fs.readdirSync(filesDir).length, 0, 'nothing is left behind when one file is refused');
  assert.throws(() => addAttachments(db, filesDir, 9999, [ok]), /Save this entry/);
  assert.equal(addAttachments(db, filesDir, inv.id, [ok]).length, 1);
  assert.equal(getVoucher(db, inv.id).files.length, 1);

  const dir = path.join(temp, 'out');
  const a = freePath(dir, 'SPS/26-27/75: "test"', '.pdf');
  assert.equal(path.basename(a), 'SPS-26-27-75 test.pdf');
  writeSafely(a, 'one');
  const b = freePath(dir, 'SPS/26-27/75: "test"', '.pdf');
  assert.equal(path.basename(b), 'SPS-26-27-75 test (2).pdf');
  assert.equal(fs.readFileSync(a, 'utf8'), 'one');
  assert.ok(freePath(path.join(dir, 'x'.repeat(100)), 'y'.repeat(300), '.xlsx').length < 260);
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp')), []);
  c.shutdown();
});

test('templates can be added, changed, made default and deleted', () => {
  const db = new Db(':memory:');
  initBooks(db, { name: 'Test', stateCode: '33' });
  assert.equal(listTemplates(db).length, 6);
  assert.equal(getTemplate(db).layout, 'classic');
  const classic = getTemplate(db);
  const mine = saveTemplate(db, { name: 'Branch office', layout: 'modern', config: { ...classic.config, companyName: 'SPS Branch', accent: 'not a colour' as never } });
  assert.equal(mine.config.companyName, 'SPS Branch');
  assert.match(mine.config.accent, /^#[0-9a-f]{6}$/i);
  assert.throws(() => saveTemplate(db, { ...mine, id: undefined }), /already a template/);
  assert.throws(() => saveTemplate(db, { ...mine, config: { ...mine.config, logo: 'javascript:alert(1)' } }), /PNG or JPG/);
  setDefaultTemplate(db, mine.id);
  assert.equal(getTemplate(db).name, 'Branch office');
  const p = saveParty(db, { name: 'X', kind: 'customer' });
  const v = saveVoucher(db, { type: 'invoice', date: '2026-10-01', partyId: p.id, lines: [line()], templateId: mine.id });
  removeTemplate(db, mine.id);
  assert.equal(getVoucher(db, v.id).templateId, null);
  assert.equal(listTemplates(db).filter((t) => t.isDefault).length, 1);
  for (const t of listTemplates(db).slice(1)) removeTemplate(db, t.id);
  assert.throws(() => removeTemplate(db, listTemplates(db)[0].id), /at least one/);
});

test('month-end GST entry clears the tax ledgers and can only be made once', () => {
  const db = new Db(':memory:');
  initBooks(db, { name: 'Test', stateCode: '33', gstin: SELLER });
  const c = saveParty(db, { name: 'C', kind: 'customer', stateCode: '33' });
  const s = saveParty(db, { name: 'S', kind: 'supplier', gstin: OUTSIDER });
  saveVoucher(db, { type: 'invoice', date: '2026-10-05', partyId: c.id, lines: [line({ rate: 10000 })] });
  saveVoucher(db, { type: 'purchase', date: '2026-10-06', partyId: s.id, refNo: '1', lines: [line({ rate: 4000 })] });
  const p = gstEntryPreview(db, '2026-10-15');
  // Output 900 + 900, IGST credit 720.
  assert.deepEqual([p.toPay, p.creditLeft, p.date], [108000, 0, '2026-10-31']);
  const bal = (n: string) => listLedgers(db).find((l) => l.name === n)!.balance;
  postGstEntry(db, '2026-10-15');
  assert.deepEqual(['Output CGST', 'Output SGST', 'Input IGST', 'GST Payable (net)'].map(bal), [0, 0, 0, -108000]);
  assert.throws(() => postGstEntry(db, '2026-10-01'), /already posted/);
  assert.throws(() => postGstEntry(db, '2026-11-01'), /no GST to set off/);
  saveVoucher(db, { type: 'payment', date: '2026-11-20', ledgerId: systemLedger(db, 'GST_PAYABLE'), accountId: systemLedger(db, 'CASH'), amount: 108000 });
  assert.equal(bal('GST Payable (net)'), 0);
});

test('the demo company is complete, realistic and balanced, on any day of the year', () => {
  for (const on of [today(), '2026-04-01', '2026-11-29', '2027-03-31', '2028-02-29']) {
    const db = new Db(':memory:');
    loadDemo(db, on);
    const bs = balanceSheet(db, on);
    assert.equal(bs.totalAssets, bs.totalLiabilities);
    assert.equal(bs.difference, 0, `${on}: opening balances agree`);
    const fy = Number(on.slice(5, 7)) >= 4 ? Number(on.slice(0, 4)) : Number(on.slice(0, 4)) - 1;
    assert.equal(trialBalance(db, `${fy}-04-01`, on).reduce((n, r) => n + r.closing, 0), 0);
    assert.equal(db.value('SELECT COUNT(*) FROM vouchers WHERE date > ?', on), 0, 'nothing is dated in the future');
    for (const i of listItems(db)) assert.ok(i.qty >= 0, `${on}: ${i.name} stock ${i.qty}`);
    assert.deepEqual(cashBelowZero(db, `${fy}-04-01`, on), [], `${on}: cash never runs out`);
    if (on === '2026-11-29') {
      const d = dashboard(db, '2026-27', null, on);
      const margin = d.totals.grossProfit / d.totals.turnover;
      const low = Math.min(...d.funds.map((f) => f.balance));
      console.log(`   demo: ${d.totals.invoices} invoices, turnover ${Math.round(d.totals.turnover / 100).toLocaleString('en-IN')}, gross margin ${(margin * 100).toFixed(1)}%, lowest fund ${Math.round(low / 100)}, receivable ${Math.round(outstanding(db, 'receivable', on).reduce((n, p) => n + p.net, 0) / 100)}`);
      assert.ok(margin > 0.1 && margin < 0.4, `margin ${margin}`);
      assert.ok(low >= 0, 'no account is overdrawn');
      assert.ok(d.months.slice(0, 7).every((m) => m.turnover > 0));
    }
  }
});
