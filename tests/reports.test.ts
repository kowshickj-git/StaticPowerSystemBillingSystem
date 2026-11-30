import assert from 'node:assert/strict';
import { test } from 'node:test';
import { REPORTS } from '@shared/reports';
import type { DocLine, Report, ReportRow } from '@shared/types';
import { AppError, Db } from '../src/main/db';
import { dashboard, fundsOverview, reconciliation, setCleared } from '../src/main/services/dashboard';
import { setOff } from '../src/main/services/gst';
import { listLedgers, saveItem, saveLedger, saveParty, systemLedger } from '../src/main/services/masters';
import { runReport } from '../src/main/services/reports';
import { initBooks } from '../src/main/services/seed';
import { savePrefs } from '../src/main/services/settings';
import { cancelVoucher, listVouchers, removeVoucher, saveVoucher } from '../src/main/services/vouchers';
import { BUYER, OUTSIDER, SELLER } from './sample';

const line = (p: Partial<DocLine> = {}): DocLine => ({
  itemId: null, ledgerId: null, name: 'UPS', details: '', kind: 'goods', hsn: '8504', qty: 1, unit: 'nos', rate: 1000, discountPct: 0, gstRate: 18, ...p,
});
const OCT = { from: '2026-10-01', to: '2026-10-31' };
const section = (r: Report, id: string) => r.sections.find((s) => s.id === id)!;
const data = (rows: ReportRow[]) => rows.filter((r) => r.kind !== 'total').map((r) => r.cells);
const total = (rows: ReportRow[]) => rows.find((r) => r.kind === 'total')!.cells;

function world() {
  const db = new Db(':memory:');
  initBooks(db, { name: 'Test Traders', stateCode: '33', gstin: SELLER, city: 'Chennai' });
  savePrefs(db, { booksFrom: '2026-04-01' });
  const bank = saveLedger(db, { name: 'Bank', grp: 'bank', opening: 1000000 });
  const item = saveItem(db, { name: 'UPS', hsn: '8504', openingQty: 100, openingRate: 600, reorderLevel: 95 });
  const local = saveParty(db, { name: 'Local GST', kind: 'customer', gstin: BUYER });
  const pune = saveParty(db, { name: 'Pune GST', kind: 'customer', gstin: OUTSIDER });
  const walkin = saveParty(db, { name: 'Walk in', kind: 'customer', stateCode: '33' });
  const kerala = saveParty(db, { name: 'Kerala person', kind: 'customer', stateCode: '32' });
  const vendor = saveParty(db, { name: 'Vendor', kind: 'supplier', gstin: OUTSIDER });
  const invoice = (partyId: number, date: string, lines: DocLine[], extra = {}) => saveVoucher(db, { type: 'invoice', partyId, date, lines, ...extra });
  const a = invoice(local.id, '2026-10-01', [line({ itemId: item.id, qty: 2 }), line({ name: 'Battery', hsn: '8507', rate: 500, gstRate: 28 })]);
  invoice(pune.id, '2026-10-02', [line({ itemId: item.id })]);
  invoice(walkin.id, '2026-10-03', [line({ itemId: item.id })]);
  invoice(kerala.id, '2026-10-04', [line({ itemId: item.id, rate: 2000 })]);
  const big = invoice(kerala.id, '2026-10-05', [line({ itemId: item.id, qty: 90 })]);
  const dead = invoice(walkin.id, '2026-10-06', [line()]);
  cancelVoucher(db, dead.id, 'Mistake');
  invoice(walkin.id, '2026-10-07', [line({ name: 'Book', hsn: '4901', rate: 300, gstRate: 0 })]);
  invoice(local.id, '2026-10-08', [line({ name: 'AMC', hsn: '998719', unit: 'year', rate: 5000 })]);
  saveVoucher(db, { type: 'credit_note', partyId: local.id, date: '2026-10-09', againstId: a.id, lines: [line({ itemId: item.id })] });
  saveVoucher(db, { type: 'credit_note', partyId: kerala.id, date: '2026-10-10', againstId: big.id, lines: [line({ itemId: item.id })] });
  saveVoucher(db, { type: 'credit_note', partyId: walkin.id, date: '2026-10-10', lines: [line({ name: 'Price change', rate: 100 })], affectsStock: false });
  const buy = saveVoucher(db, { type: 'purchase', partyId: vendor.id, date: '2026-10-11', refNo: 'V1', refDate: '2026-10-09', lines: [line({ itemId: item.id, qty: 10, rate: 700 })] });
  const pay = saveVoucher(db, { type: 'receipt', partyId: local.id, date: '2026-10-12', accountId: bank.id, amount: 200000, tds: 4000, allocations: [{ againstId: a.id, amount: 100000 }], refNo: 'UTR1' });
  const freight = listLedgers(db).find((l) => l.name === 'Freight Inward')!;
  saveVoucher(db, { type: 'expense', date: '2026-10-13', accountId: systemLedger(db, 'CASH'), reverseCharge: true, lines: [line({ ledgerId: freight.id, hsn: '9965', rate: 1000, gstRate: 5 })] });
  return { db, bank, item, local, kerala, vendor, a, buy, pay };
}

test('every report runs, its totals are right and its cells match its columns', () => {
  const { db, bank, local } = world();
  for (const info of REPORTS) {
    for (const range of [OCT, { from: '2026-04-01', to: '2027-03-31' }, { from: '2030-01-01', to: '2030-01-31' }]) {
      const r = runReport(db, info.id, { ...range, ledgerId: bank.id, partyId: local.id });
      assert.ok(r.sections.length, info.id);
      assert.ok(r.period, info.id);
      const ids = r.sections.map((s) => s.id);
      assert.equal(new Set(ids).size, ids.length, `${info.id}: unique section ids`);
      for (const s of r.sections) {
        const keys = new Set(s.columns.map((c) => c.key));
        for (const row of s.rows) {
          for (const [k, v] of Object.entries(row.cells)) {
            assert.ok(keys.has(k) || k === 'x', `${info.id}/${s.id}: unknown column "${k}"`);
            const type = s.columns.find((c) => c.key === k)?.type;
            if (type === 'money' || type === 'balance') assert.ok(v === null || Number.isInteger(v), `${info.id}/${s.id}/${k} is whole paise, got ${v}`);
          }
        }
      }
    }
  }
  assert.throws(() => runReport(db, 'nope', OCT), AppError);
  assert.throws(() => runReport(db, 'ledger', OCT), /Choose an account/);
  assert.throws(() => runReport(db, 'day-book', { from: '2026-11-01', to: '2026-10-01' }), /after the end date/);
});

test('GSTR-1 puts every sale in the right table', () => {
  const { db } = world();
  const r = runReport(db, 'gstr1', OCT);
  // Local invoice (18% and 28% rows), Pune, AMC.
  assert.deepEqual(data(section(r, 'b2b,sez,de').rows).map((c) => [c.number, c.rate, c.taxable]), [
    ['TT/26-27/1', 18, 200000], ['TT/26-27/1', 28, 50000], ['TT/26-27/2', 18, 100000], ['TT/26-27/8', 18, 500000],
  ]);
  // Only the Kerala sale above one lakh is listed on its own.
  assert.deepEqual(data(section(r, 'b2cl').rows).map((c) => [c.number, c.pos, c.value]), [['TT/26-27/5', '32-Kerala', 10620000]]);
  // The small ones are grouped by state, less the credit note to the walk-in customer.
  assert.deepEqual(data(section(r, 'b2cs').rows).map((c) => [c.pos, c.rate, c.taxable]), [['32-Kerala', 18, 200000], ['33-Tamil Nadu', 18, 100000 - 10000]]);
  assert.deepEqual(data(section(r, 'cdnr').rows).map((c) => [c.name, c.taxable, c.value]), [['Local GST', 100000, 118000]]);
  assert.deepEqual(data(section(r, 'cdnur').rows).map((c) => [c.urType, c.taxable]), [['B2CL', 100000]]);
  assert.equal(total(section(r, 'exemp').rows).nil, 30000);
  const b2b = data(section(r, 'hsn(b2b)').rows);
  assert.deepEqual(b2b.map((c) => [c.hsn, c.uqc, c.qty, c.rate, c.taxable]), [
    ['8504', 'NOS-NUMBERS', 2, 18, 200000], ['8507', 'NOS-NUMBERS', 1, 28, 50000], ['998719', 'NA', 0, 18, 500000],
  ]);
  // The HSN tables and the sales register always agree.
  const hsnTotal = ['hsn(b2b)', 'hsn(b2c)'].reduce((n, id) => n + (total(section(r, id).rows).taxable as number), 0);
  const register = runReport(db, 'sales-register', OCT);
  assert.equal(hsnTotal, section(register, 'invoices').figures![1].value);
  assert.equal(hsnTotal, total(section(register, 'by-rate').rows).taxable);
  assert.deepEqual(data(section(r, 'docs').rows).map((c) => [c.nature, c.from, c.to, c.count, c.cancelled]), [
    ['Invoices for outward supply', 'TT/26-27/1', 'TT/26-27/8', 8, 1], ['Credit Note', 'CN/26-27/1', 'CN/26-27/3', 3, 0],
  ]);
  // A deleted number splits the range instead of hiding the gap.
  const second = data(section(r, 'b2b,sez,de').rows).findIndex((c) => c.number === 'TT/26-27/2');
  removeVoucher(db, section(r, 'b2b,sez,de').rows[second].link!.voucherId!);
  assert.deepEqual(data(section(runReport(db, 'gstr1', OCT), 'docs').rows).slice(0, 2).map((c) => [c.from, c.to, c.count]), [['TT/26-27/1', 'TT/26-27/1', 1], ['TT/26-27/3', 'TT/26-27/8', 6]]);
  assert.equal(data(runReport(db, 'document-numbers', OCT).sections[0].rows)[0].missing, '2');
});

test('GSTR-3B adds up and uses credit in the order the rules require', () => {
  const { db } = world();
  const r = runReport(db, 'gstr3b', OCT);
  const s31 = section(r, '3.1').rows.map((x) => x.cells);
  // Sales less credit notes: local 2500 + 5000 + 1000 - 1000 - 100; interstate 1000 + 2000 + 90000 - 1000.
  assert.equal(s31[0].taxable, 740000 + 9200000);
  assert.equal(s31[0].igst, 9200000 * 0.18);
  assert.equal(s31[0].cgst, 690000 * 0.09 + 50000 * 0.14);
  assert.equal(s31[0].cgst, s31[0].sgst);
  assert.equal(s31[2].taxable, 30000);
  assert.deepEqual([s31[3].taxable, s31[3].cgst], [100000, 2500]);
  assert.deepEqual(section(r, '3.2').rows.map((x) => [x.cells.pos, x.cells.taxable]), [['32-Kerala', 9100000]]);
  const s4 = section(r, '4').rows.map((x) => x.cells);
  assert.deepEqual([s4[1].cgst, s4[2].igst], [2500, 126000]);
  const pay = total(section(r, '6.1').rows);
  assert.equal(pay.cash, (pay.liability as number) + (pay.rcm as number) - (pay.used as number));
  // Output and input tax agree with the ledgers.
  const bal = (n: string) => listLedgers(db).find((l) => l.name === n)!.balance;
  assert.equal(s31[0].igst, -bal('Output IGST'));
  assert.equal(s31[0].cgst, -bal('Output CGST'));
  assert.equal((s4[2].igst as number), bal('Input IGST'));

  // Rule 88A: IGST credit first, and CGST credit never pays SGST.
  assert.deepEqual(setOff({ igst: 100, cgst: 50, sgst: 50 }, { igst: 180, cgst: 0, sgst: 40 }), { cash: { igst: 0, cgst: 0, sgst: 0 }, used: { igst: 100, cgst: 50, sgst: 50 }, left: { igst: 0, cgst: 0, sgst: 20 } });
  assert.deepEqual(setOff({ igst: 0, cgst: 50, sgst: 50 }, { igst: 0, cgst: 200, sgst: 0 }).cash, { igst: 0, cgst: 0, sgst: 50 });
  assert.deepEqual(setOff({ igst: 100, cgst: 0, sgst: 0 }, { igst: 10, cgst: 30, sgst: 30 }).cash, { igst: 30, cgst: 0, sgst: 0 });
});

test('statements, registers and stock agree with each other', () => {
  const { db, bank, local, item } = world();
  const pl = runReport(db, 'profit-loss', OCT);
  const [turnover, gross, net] = section(pl, 'statement').figures!.map((f) => f.value);
  assert.equal(turnover, 740000 + 9200000 + 30000);
  const t = section(pl, 't-format').rows.filter((x) => x.kind === 'total');
  for (const row of t) assert.equal(row.cells.lAmount, row.cells.rAmount, 'both sides of the T format match');
  const monthly = runReport(db, 'monthly-summary', OCT).sections[0];
  const oct = monthly.rows.find((x) => x.cells.month === 'Oct 2026')!.cells;
  assert.deepEqual([oct.turnover, oct.gross, oct.net], [turnover, gross, net]);

  const bs = runReport(db, 'balance-sheet', OCT).sections[0].rows.find((x) => x.kind === 'total')!.cells;
  assert.equal(bs.lAmount, bs.rAmount);
  const tb = total(section(runReport(db, 'trial-balance', OCT), 'ledgers').rows);
  assert.deepEqual([tb.openingDr, tb.debit, tb.closingDr], [tb.openingCr, tb.credit, tb.closingCr]);
  const entries = total(runReport(db, 'entries', OCT).sections[0].rows);
  assert.equal(entries.debit, entries.credit);
  assert.equal(entries.debit, tb.debit);

  const flow = runReport(db, 'money-flow', OCT).sections[0];
  assert.equal(flow.rows[0].cells.amount, 1000000);
  assert.equal(total(flow.rows).amount, 1000000 + 200000 - 100000);
  const book = runReport(db, 'ledger', { ...OCT, ledgerId: bank.id }).sections[0];
  assert.equal(total(book.rows).balance, 1200000);
  assert.equal(book.rows[1].cells.name, 'Local GST');
  assert.match(String(book.rows[1].cells.details), /Ref UTR1/);

  // 100 + 10 bought - 95 sold + 2 returned = 17.
  const stock = runReport(db, 'stock-summary', OCT).sections[0].rows[0].cells;
  assert.deepEqual([stock.oQty, stock.inQty, stock.outQty, stock.cQty], [100, 12, 95, 17]);
  assert.equal((stock.oValue as number) + (stock.inValue as number) - (stock.outValue as number), stock.cValue);
  assert.equal(runReport(db, 'stock-movement', { ...OCT, itemId: item.id }).sections[0].rows.at(-1)!.cells.balance, 17);

  const due = section(runReport(db, 'receivables', OCT), 'summary').rows.find((x) => x.cells.name === 'Local GST')!.cells;
  assert.equal(due.net, listLedgers(db).find((l) => l.name === 'Local GST')!.balance);
  const st = runReport(db, 'statement', { ...OCT, partyId: local.id });
  assert.equal(total(section(st, 'statement').rows).balance, due.net);
  assert.equal(total(section(runReport(db, 'tds-register', OCT), 'receivable').rows).tds, 4000);
  const noBill = data(runReport(db, 'missing-bills', OCT).sections[0].rows);
  assert.equal(noBill.length, 2);
  // An expense with nobody's name on it shows its expense head everywhere.
  const head = listLedgers(db).find((l) => l.name.startsWith('Freight'))!.name;
  const expense = listVouchers(db, { types: ['expense'] })[0];
  assert.deepEqual([expense.partyName, expense.about], ['', head]);
  assert.ok(noBill.some((c) => c.name === head));
  assert.ok(data(section(runReport(db, 'day-book', OCT), 'day-book').rows).some((c) => c.type === 'Expense' && c.name === head));
  assert.ok(data(runReport(db, 'entries', OCT).sections[0].rows).filter((c) => c.type === 'Expense').every((c) => c.name === head));
  // Every row of the trial balance by group has a figure, and the two tables agree.
  const byGroup = section(runReport(db, 'trial-balance', OCT), 'groups').rows;
  assert.ok(data(byGroup).every((c) => Object.values(c).some((x) => typeof x === 'number' && x !== 0)));
  assert.deepEqual([total(byGroup).debit, total(byGroup).credit], [tb.debit, tb.credit]);
  assert.equal(total(byGroup).closingDr, total(byGroup).closingCr);
  assert.ok(runReport(db, 'edit-log', { from: '2000-01-01', to: '2099-12-31' }).sections[0].rows.length > 20);
  const items = total(runReport(db, 'item-sales', OCT).sections[0].rows);
  assert.equal(items.taxable, turnover);
  assert.equal(total(runReport(db, 'customer-sales', OCT).sections[0].rows).taxable, turnover);
});

test('dashboard, funds and bank reconciliation', () => {
  const { db, bank, pay } = world();
  const d = dashboard(db, '2026-27', null, '2026-11-29');
  assert.equal(d.months.length, 12);
  assert.equal(d.months[6].invoices, 7);
  assert.equal(d.totals.turnover, 9970000);
  assert.equal(d.totals.turnover, d.months.reduce((n, m) => n + m.turnover, 0));
  assert.equal(d.month.label, 'Nov 2026');
  assert.equal(d.month.lastMonthBilled, d.totals.billed);
  assert.deepEqual(d.months.map((m) => m.future), [false, false, false, false, false, false, false, false, true, true, true, true]);
  assert.equal(d.lastYearTurnover, null);
  assert.equal(d.fundsTotal, 1100000);
  assert.equal(d.lowStock[0].qty, 17);
  assert.equal(d.missingBills, 2);
  assert.equal(d.setup.openingBalances, true);
  assert.equal(d.topCustomers[0].name, 'Kerala person');
  assert.ok(d.overdue > 0 && d.overdueCount > 0);
  // Other years and leap days do not break it.
  assert.equal(dashboard(db, '2027-28', null, '2028-02-29').lastYearTurnover, 9970000);
  assert.equal(dashboard(db, '2020-21', null, '2026-11-29').totals.billed, 0);

  const f = fundsOverview(db, '2026-27', '2026-10-20');
  assert.equal(f.total, 1100000);
  assert.equal(f.months[6].closing, 1100000);
  assert.equal(f.inflows.reduce((n, x) => n + x.value, 0), 200000);
  assert.equal(f.forecast.at(-1)!.balance, f.total + f.forecast.reduce((n, x) => n + x.expectedIn - x.expectedOut, 0));
  assert.equal(f.accounts.find((a) => a.id === bank.id)!.unreconciled, 1);

  let rec = reconciliation(db, bank.id, '2026-10-01', '2026-10-31', false);
  assert.deepEqual([rec.bookBalance, rec.notCredited, rec.bankBalance, rec.entries.length], [1200000, 200000, 1000000, 1]);
  assert.throws(() => setCleared(db, rec.entries[0].id, '2026-10-01'), /cannot be before/);
  setCleared(db, rec.entries[0].id, '2026-10-14');
  rec = reconciliation(db, bank.id, '2026-10-01', '2026-10-31', false);
  assert.deepEqual([rec.bankBalance, rec.entries.length], [1200000, 0]);
  assert.equal(reconciliation(db, bank.id, '2026-10-01', '2026-10-31', true).entries.length, 1);
  assert.equal(reconciliation(db, bank.id, '2026-10-01', '2026-10-13', false).bankBalance, 1000000);
  // Editing the narration keeps the match; changing the amount clears it.
  const again = { id: pay.id, type: 'receipt' as const, partyId: pay.partyId, date: pay.date, accountId: bank.id, tds: 4000 };
  saveVoucher(db, { ...again, amount: 200000, narration: 'x' });
  assert.equal(reconciliation(db, bank.id, '2026-10-01', '2026-10-31', false).entries.length, 0);
  saveVoucher(db, { ...again, amount: 210000 });
  assert.equal(reconciliation(db, bank.id, '2026-10-01', '2026-10-31', false).entries.length, 1);
});
