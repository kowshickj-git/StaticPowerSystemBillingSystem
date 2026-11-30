import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addDays, fyOf } from '@shared/dates';
import type { DocLine, VoucherInput, VoucherType } from '@shared/types';
import { AppError, Db } from '../src/main/db';
import { listAudit } from '../src/main/services/audit';
import { balanceSheet, cashBelowZero, monthlyFigures, moneyFlows, openingDifference, outstanding, profitAndLoss, trialBalance } from '../src/main/services/books';
import { listLedgers, removeItem, removeLedger, removeParty, saveItem, saveLedger, saveOpenings, saveParty, systemLedger } from '../src/main/services/masters';
import { initBooks } from '../src/main/services/seed';
import { getPrefs, nextNumber, saveCompany, savePrefs, saveSeries } from '../src/main/services/settings';
import { openingStockValue, saveStockValue, stockMoves, stockPositions, stockValuesAt } from '../src/main/services/stock';
import { applyCredit, cancelVoucher, getVoucher, listVouchers, numberGaps, openBills, openCredits, removeAllocation, removeVoucher, restoreVoucher, saveVoucher } from '../src/main/services/vouchers';
import { BUYER, OUTSIDER, sampleBooks, SELLER } from './sample';

function fresh(): Db {
  const db = new Db(':memory:');
  initBooks(db, { name: 'Test Traders', stateCode: '33', gstin: SELLER });
  savePrefs(db, { booksFrom: '2026-04-01', creditDays: 30 });
  return db;
}
const line = (p: Partial<DocLine> = {}): DocLine => ({
  itemId: null, ledgerId: null, name: 'UPS', details: '', kind: 'goods', hsn: '8504', qty: 1, unit: 'nos', rate: 1000, discountPct: 0, gstRate: 18, ...p,
});
const bal = (db: Db, name: string) => listLedgers(db).find((l) => l.name === name)!.balance;
const fails = (work: () => unknown, message: RegExp) => assert.throws(work, (e) => e instanceof AppError && message.test(e.message));

/** Everything that must always be true, whatever has been entered. */
function checkBooks(db: Db, dates: string[]): void {
  assert.equal(db.value('SELECT COUNT(*) FROM (SELECT voucherId FROM entries GROUP BY voucherId HAVING SUM(amount) <> 0)'), 0, 'every voucher balances');
  for (const to of dates) {
    const from = `${fyOf(to).slice(0, 4)}-04-01`;
    for (const start of [from, `${to.slice(0, 7)}-01`]) {
      const rows = trialBalance(db, start, to);
      assert.equal(rows.reduce((n, r) => n + r.opening, 0), 0, `trial balance opening ${start}`);
      assert.equal(rows.reduce((n, r) => n + r.debit - r.credit, 0), 0, `trial balance movement ${start}..${to}`);
      assert.equal(rows.reduce((n, r) => n + r.closing, 0), 0, `trial balance closing ${to}`);
    }
    const bs = balanceSheet(db, to);
    assert.equal(bs.totalAssets, bs.totalLiabilities, `balance sheet ${to}`);
    for (const g of [...bs.assets, ...bs.liabilities]) {
      if (g.lines.length) assert.equal(g.lines.filter((l) => !l.heading).reduce((n, l) => n + l.amount, 0), g.total, `group ${g.name}`);
    }
    // Customers and suppliers: open bills plus on-account always equal the ledgers.
    const ledgers = db.value<number>(`SELECT COALESCE(SUM(l.opening), 0) FROM ledgers l JOIN parties p ON p.ledgerId = l.id`)
      + db.value<number>('SELECT COALESCE(SUM(x.amount), 0) FROM posted x JOIN parties p ON p.ledgerId = x.ledgerId WHERE x.date <= ?', to);
    const net = (side: 'receivable' | 'payable') => outstanding(db, side, to).reduce((n, p) => n + p.net, 0);
    assert.equal(net('receivable') - net('payable'), ledgers, `outstanding ties to ledgers ${to}`);
    for (const side of ['receivable', 'payable'] as const) {
      for (const p of outstanding(db, side, to)) assert.equal(p.buckets.reduce((a, b) => a + b, 0), p.billsTotal);
    }
  }
  for (const s of stockPositions(db).values()) assert.ok(s.value >= 0 && (s.qty > 0 || s.value === 0), 'stock value is sensible');
  assert.equal(db.value(`SELECT COUNT(*) FROM vouchers v WHERE v.status = 'active' AND v.type IN ('invoice', 'purchase', 'expense')
    AND v.total < (SELECT COALESCE(SUM(a.amount), 0) FROM activeAllocations a WHERE a.againstId = v.id)`), 0, 'no bill is over-settled');
  const over = db.all(`SELECT v.id, v.type, v.number, v.status, v.total, v.againstId, (SELECT GROUP_CONCAT(COALESCE(a.againstId, 'opening') || ':' || a.amount) FROM allocations a WHERE a.voucherId = v.id) AS used
    FROM vouchers v WHERE v.type IN ('receipt', 'payment', 'credit_note', 'debit_note') AND v.total < (SELECT COALESCE(SUM(a.amount), 0) FROM allocations a WHERE a.voucherId = v.id)`);
  assert.equal(JSON.stringify(over), '[]', 'no receipt is over-used');
  for (const fy of new Set(dates.map(fyOf))) {
    const months = monthlyFigures(db, fy);
    const year = profitAndLoss(db, `${fy.slice(0, 4)}-04-01`, `${Number(fy.slice(0, 4)) + 1}-03-31`);
    const total = (k: 'turnover' | 'grossProfit' | 'netProfit') => months.reduce((n, m) => n + m[k], 0);
    assert.equal(total('turnover'), year.turnover, 'months add up to the year: turnover');
    assert.equal(total('grossProfit'), year.grossProfit, 'months add up to the year: gross profit');
    assert.equal(total('netProfit'), year.netProfit, 'months add up to the year: net profit');
  }
}

test('an invoice delivered to another state, and the number after it', () => {
  const db = sampleBooks(new Db(':memory:'));
  const [inv] = listVouchers(db, { types: ['invoice'] });
  assert.equal(inv.number, 'SPS/26-27/75');
  assert.equal(inv.total, 10620000);
  assert.equal(inv.balance, 10620000);
  const v = getVoucher(db, inv.id);
  // Delivered to Puducherry but billed to Salem, so CGST + SGST.
  assert.deepEqual([v.taxMode, v.pos, v.cgst, v.sgst, v.igst], ['intra', '33', 810000, 810000, 0]);
  assert.equal(v.shipTo?.name, 'Example Hospital');
  assert.equal(nextNumber(db, 'invoice', '2026-11-29').number, 'SPS/26-27/76');
  assert.equal(nextNumber(db, 'invoice', '2027-04-01').number, 'SPS/27-28/1');
  assert.equal(bal(db, 'EXAMPLE BUYERS'), 10620000);
  assert.equal(bal(db, 'Sales Account'), -9000000);
  checkBooks(db, ['2026-10-31', '2027-03-31']);
});

test('a full month of trading, checked against figures worked out by hand', () => {
  const db = fresh();
  const bank = saveLedger(db, { name: 'City Bank', grp: 'bank', opening: 10000000 });
  saveOpenings(db, [{ id: listLedgers(db).find((l) => l.name === 'Capital Account')!.id, opening: -15000000 }]);
  const ups = saveItem(db, { name: '1kVA UPS', hsn: '8504', purchaseRate: 5000, saleRate: 8000, openingQty: 10, openingRate: 5000 });
  assert.equal(openingStockValue(db), 5000000);
  assert.equal(openingDifference(db), 0);
  const customer = saveParty(db, { name: 'Salem Customer', kind: 'customer', gstin: BUYER });
  const supplier = saveParty(db, { name: 'Pune Supplier', kind: 'supplier', gstin: OUTSIDER });

  // Buy 10 at 6,000 from Maharashtra: IGST 10,800.
  const buy = saveVoucher(db, { type: 'purchase', date: '2026-10-02', partyId: supplier.id, refNo: 'P-100', lines: [line({ itemId: ups.id, qty: 10, rate: 6000 })] });
  assert.deepEqual([buy.igst, buy.cgst, buy.total, buy.itc], [1080000, 0, 7080000, true]);
  // Sell 8 at 8,000 plus 2,000 installation.
  const sale = saveVoucher(db, { type: 'invoice', date: '2026-10-05', partyId: customer.id, lines: [line({ itemId: ups.id, qty: 8, rate: 8000 }), line({ name: 'Installation', hsn: '998719', rate: 2000 })] });
  assert.equal(sale.total, 7788000);
  assert.equal(sale.dueDate, '2026-11-04');
  // Customer returns 1.
  const note = saveVoucher(db, { type: 'credit_note', date: '2026-10-10', partyId: customer.id, againstId: sale.id, lines: [line({ itemId: ups.id, qty: 1, rate: 8000 })] });
  assert.equal(note.total, 944000);
  assert.equal(getVoucher(db, sale.id).balance, 7788000 - 944000);
  // Customer pays 60,000 after deducting TDS of 1,500 and a 440 discount.
  const receipt = saveVoucher(db, {
    type: 'receipt', date: '2026-10-15', partyId: customer.id, accountId: bank.id, amount: 6000000, tds: 150000, discount: 44000, mode: 'UPI',
    allocations: [{ againstId: sale.id, amount: 6194000 }],
  });
  assert.equal(receipt.total, 6194000);
  assert.equal(getVoucher(db, sale.id).balance, 650000);
  assert.equal(getVoucher(db, sale.id).settledBy.length, 2);
  // Pay the supplier, rent in cash after drawing cash, and a courier bill without GST credit.
  saveVoucher(db, { type: 'payment', date: '2026-10-20', partyId: supplier.id, accountId: bank.id, amount: 5000000, allocations: [{ againstId: buy.id, amount: 5000000 }] });
  saveVoucher(db, { type: 'contra', date: '2026-10-21', accountId: bank.id, ledgerId: systemLedger(db, 'CASH'), amount: 2000000 });
  const rent = listLedgers(db).find((l) => l.name === 'Rent')!;
  const freight = listLedgers(db).find((l) => l.name === 'Freight Inward')!;
  saveVoucher(db, { type: 'expense', date: '2026-10-25', accountId: systemLedger(db, 'CASH'), lines: [line({ ledgerId: rent.id, name: '', hsn: '', rate: 8000, gstRate: 0 })] });
  saveVoucher(db, { type: 'expense', date: '2026-10-26', accountId: systemLedger(db, 'CASH'), itc: false, lines: [line({ ledgerId: freight.id, name: 'Courier', hsn: '9968', rate: 1000, gstRate: 18 })] });

  // Average cost after buying: (50,000 + 60,000) / 20 = 5,500. Closing: 10 + 10 - 8 + 1 = 13 at 5,500.
  assert.deepEqual(stockPositions(db).get(ups.id), { qty: 13, value: 7150000 });
  const pl = profitAndLoss(db, '2026-10-01', '2026-10-31');
  assert.equal(pl.turnover, 6400000 + 200000 - 800000); // 58,000
  // 58,000 + 71,500 - 50,000 - 60,000 - 1,180 (courier including GST not claimed)
  assert.equal(pl.grossProfit, 1832000);
  assert.equal(pl.netProfit, 1832000 - 800000 - 44000);
  assert.equal(bal(db, 'Input IGST'), 1080000);
  assert.equal(bal(db, 'Output CGST'), -(594000 - 72000));
  assert.equal(bal(db, 'TDS Receivable'), 150000);
  assert.equal(bal(db, 'Cash'), 2000000 - 800000 - 118000);
  assert.equal(bal(db, 'City Bank'), 10000000 + 6000000 - 5000000 - 2000000);
  assert.equal(bal(db, 'Pune Supplier'), -2080000);
  const bs = balanceSheet(db, '2026-10-31');
  assert.equal(bs.difference, 0);
  // Bank 90,000 + cash 10,820 + customer 6,500 + TDS 1,500 + stock 71,500
  assert.equal(bs.totalAssets, 9000000 + 1082000 + 650000 + 150000 + 7150000);
  const flows = moneyFlows(db, '2026-10-01', '2026-10-31');
  assert.equal(flows.reduce((n, f) => n + f.moneyIn, 0), 6000000);
  assert.equal(flows.reduce((n, f) => n + f.moneyOut, 0), 5000000 + 800000 + 118000);
  checkBooks(db, ['2026-09-30', '2026-10-10', '2026-10-31', '2027-03-31', '2027-06-30']);
});

test('numbers: automatic, unique, custom, gaps and a new financial year', () => {
  const db = fresh();
  const c = saveParty(db, { name: 'Buyer', kind: 'customer' });
  const make = (extra: Partial<VoucherInput> = {}) => saveVoucher(db, { type: 'invoice', date: '2026-11-01', partyId: c.id, lines: [line()], ...extra });
  assert.equal(make().number, 'TT/26-27/1');
  const second = make();
  assert.equal(second.number, 'TT/26-27/2');
  fails(() => make({ number: 'tt/26-27/2' }), /already used for Buyer/);
  fails(() => make({ number: 'THIS/NUMBER/IS/TOO/LONG' }), /16 characters/);
  assert.equal(make({ number: 'SPECIAL-1' }).number, 'SPECIAL-1');
  assert.equal(make().number, 'TT/26-27/3');
  make({ number: 'TT/26-27/10' });
  assert.equal(nextNumber(db, 'invoice', '2026-11-01').number, 'TT/26-27/11');
  assert.equal(numberGaps(db, 'invoice', '2026-27'), '4 to 9');
  // The same number may be used again next year.
  assert.equal(make({ date: '2027-04-01' }).number, 'TT/27-28/1');
  // Moving an invoice to another year gives it a number from that year.
  assert.equal(saveVoucher(db, { id: second.id, type: 'invoice', number: second.number, date: '2027-04-02', partyId: c.id, lines: [line()] }).number, 'TT/27-28/2');
  fails(() => saveSeries(db, 'invoice', '2026-11-01', 'SPS/{FY}/{N}', 5), /at least 11/);
  assert.equal(saveSeries(db, 'invoice', '2026-11-01', 'SPS/{FY}/{N3}', 100).preview, 'SPS/26-27/100');
  assert.equal(make().number, 'SPS/26-27/100');
  assert.equal(make().number, 'SPS/26-27/101');
  const last = listVouchers(db, { types: ['invoice'], search: 'SPS/26-27/101' })[0];
  removeVoucher(db, last.id);
  assert.equal(nextNumber(db, 'invoice', '2026-11-01').number, 'SPS/26-27/101');
});

test('mistakes are stopped with a clear message', () => {
  const db = fresh();
  const c = saveParty(db, { name: 'Buyer', kind: 'customer', gstin: BUYER });
  const s = saveParty(db, { name: 'Vendor', kind: 'supplier', gstin: '27AAPFU0939F1ZV' });
  const noGst = saveParty(db, { name: 'Small Vendor', kind: 'supplier', stateCode: '33' });
  const cash = systemLedger(db, 'CASH');
  const inv = (p: Partial<VoucherInput>) => () => saveVoucher(db, { type: 'invoice', date: '2026-10-01', partyId: c.id, lines: [line()], ...p });
  fails(inv({ partyId: null }), /Choose a customer/);
  fails(inv({ lines: [] }), /at least one item/);
  fails(inv({ lines: [line({ qty: 0 })] }), /quantity/);
  fails(inv({ lines: [line({ hsn: '85' })] }), /HSN/);
  fails(inv({ lines: [line({ discountPct: 120 })] }), /discount/);
  fails(inv({ date: '2026-02-30' }), /valid date/);
  fails(inv({ dueDate: '2026-09-01' }), /due date/i);
  fails(inv({ docDiscount: 99999999 }), /more than the bill/);
  fails(inv({ lines: [line({ rate: -5 })] }), /less than zero/);
  fails(() => saveParty(db, { name: 'Bad', kind: 'customer', gstin: BUYER.replace(/.$/, 'Y') }), /typing mistake/);
  fails(() => saveParty(db, { name: 'buyer', kind: 'customer' }), /already exists/);
  fails(() => saveParty(db, { name: 'Rent', kind: 'customer' }), /account name/);
  fails(() => saveItem(db, { name: 'X', hsn: '12345' }), /HSN/);
  fails(() => saveVoucher(db, { type: 'purchase', date: '2026-10-01', partyId: s.id, lines: [line()] }), /bill number/);
  fails(() => saveVoucher(db, { type: 'purchase', date: '2026-10-01', partyId: noGst.id, refNo: '1', lines: [line()] }), /needs a GSTIN/);
  saveVoucher(db, { type: 'purchase', date: '2026-10-01', partyId: s.id, refNo: 'A1', lines: [line()] });
  fails(() => saveVoucher(db, { type: 'purchase', date: '2026-10-09', partyId: s.id, refNo: 'a1', lines: [line()] }), /already entered as PUR\/26-27\/1/);
  fails(() => saveVoucher(db, { type: 'receipt', date: '2026-10-01', partyId: c.id, accountId: cash }), /Enter the amount/);
  fails(() => saveVoucher(db, { type: 'receipt', date: '2026-10-01', accountId: cash, amount: 100 }), /who the money came from/);
  fails(() => saveVoucher(db, { type: 'receipt', date: '2026-10-01', partyId: c.id, accountId: systemLedger(db, 'SALES'), amount: 100 }), /account the money came into/);
  fails(() => saveVoucher(db, { type: 'contra', date: '2026-10-01', accountId: cash, ledgerId: cash, amount: 100 }), /two different/);
  const j = (entries: VoucherInput['entries']) => () => saveVoucher(db, { type: 'journal', date: '2026-10-01', entries });
  fails(j([{ ledgerId: cash, debit: 100, credit: 0, note: '' }]), /at least one debit/);
  fails(j([{ ledgerId: cash, debit: 100, credit: 0, note: '' }, { ledgerId: systemLedger(db, 'SALES'), debit: 0, credit: 90, note: '' }]), /must be equal/);
  fails(j([{ ledgerId: cash, debit: 100, credit: 100, note: '' }, { ledgerId: cash, debit: 0, credit: 0, note: '' }]), /either a debit or a credit/);
  // A failed save leaves nothing behind.
  assert.equal(listVouchers(db, { types: ['invoice', 'receipt', 'contra', 'journal'] }).length, 0);
  checkBooks(db, ['2026-10-31']);
});

test('payments protect the bills they settle', () => {
  const db = fresh();
  const c = saveParty(db, { name: 'Buyer', kind: 'customer', opening: 500000 });
  const other = saveParty(db, { name: 'Other', kind: 'customer' });
  const cash = systemLedger(db, 'CASH');
  const bill = saveVoucher(db, { type: 'invoice', date: '2026-10-01', partyId: c.id, lines: [line()] });
  assert.deepEqual(openBills(db, c.id, 'receivable').map((b) => [b.number, b.balance]), [['Opening balance', 500000], [bill.number, 118000]]);
  const r = saveVoucher(db, { type: 'receipt', date: '2026-10-02', partyId: c.id, accountId: cash, amount: 700000, allocations: [{ againstId: null, amount: 500000 }, { againstId: bill.id, amount: 100000 }] });
  assert.equal(r.balance, 100000); // an advance
  assert.deepEqual(openBills(db, c.id, 'receivable').map((b) => b.balance), [18000]);
  // While editing the receipt, its own adjustments are available again.
  assert.deepEqual(openBills(db, c.id, 'receivable', r.id).map((b) => b.balance), [500000, 118000]);
  fails(() => saveVoucher(db, { type: 'receipt', date: '2026-10-02', partyId: c.id, accountId: cash, amount: 700000, allocations: [{ againstId: bill.id, amount: 100000 }] }), /only has 180.00 left/);
  fails(() => saveVoucher(db, { type: 'receipt', date: '2026-10-02', partyId: c.id, accountId: cash, amount: 5000, allocations: [{ againstId: bill.id, amount: 10000 }] }), /only 50.00/);
  fails(() => saveVoucher(db, { id: bill.id, type: 'invoice', date: '2026-10-01', partyId: c.id, lines: [line({ rate: 100 })] }), /cannot go below/);
  fails(() => saveVoucher(db, { id: bill.id, type: 'invoice', date: '2026-10-01', partyId: other.id, lines: [line()] }), /Remove them before/);
  // Use the advance for the rest of the bill, then undo it.
  assert.equal(openCredits(db, c.id, 'receivable')[0].available, 100000);
  fails(() => applyCredit(db, r.id, bill.id, 18001), /up to 180.00/);
  applyCredit(db, r.id, bill.id, 18000);
  assert.equal(getVoucher(db, bill.id).payStatus, 'paid');
  assert.equal(getVoucher(db, r.id).balance, 82000);
  removeAllocation(db, r.id, bill.id);
  assert.equal(getVoucher(db, bill.id).balance, 118000);
  checkBooks(db, ['2026-10-31']);
  // Cancelling an invoice keeps the money as an advance.
  applyCredit(db, r.id, bill.id, 118000);
  cancelVoucher(db, bill.id, 'Wrong customer');
  assert.equal(getVoucher(db, r.id).balance, 200000);
  fails(() => saveVoucher(db, { id: bill.id, type: 'invoice', date: '2026-10-01', partyId: c.id, lines: [line()] }), /cancelled/);
  assert.equal(nextNumber(db, 'invoice', '2026-10-01').number, 'TT/26-27/2'); // the cancelled number stays used
  restoreVoucher(db, bill.id);
  applyCredit(db, r.id, bill.id, 100000);
  // Restoring a cancelled receipt never settles more than is still open.
  cancelVoucher(db, r.id, '');
  saveVoucher(db, { type: 'receipt', date: '2026-10-05', partyId: c.id, accountId: cash, amount: 60000, allocations: [{ againstId: bill.id, amount: 60000 }] });
  restoreVoucher(db, r.id);
  assert.equal(getVoucher(db, bill.id).balance, 0);
  assert.equal(getVoucher(db, r.id).allocations.find((a) => a.againstId === bill.id)?.amount, 58000);
  checkBooks(db, ['2026-10-03', '2026-10-31']);
});

test('credit notes, locked books and things in use cannot be broken', () => {
  const db = fresh();
  const c = saveParty(db, { name: 'Buyer', kind: 'customer' });
  const ups = saveItem(db, { name: 'UPS', openingQty: 5, openingRate: 100 });
  const bill = saveVoucher(db, { type: 'invoice', date: '2026-10-05', partyId: c.id, lines: [line({ itemId: ups.id, qty: 2 })] });
  const cn = (p: Partial<VoucherInput> = {}) => saveVoucher(db, { type: 'credit_note', date: '2026-10-06', partyId: c.id, againstId: bill.id, lines: [line({ itemId: ups.id })], ...p });
  fails(() => cn({ date: '2026-10-01' }), /cannot be dated before/);
  fails(() => cn({ lines: [line({ qty: 3 })] }), /more than its total/);
  const note = cn();
  fails(() => cn({ lines: [line({ qty: 2 })] }), /more than its total/);
  fails(() => cancelVoucher(db, bill.id, ''), /Credit note CN\/26-27\/1 was made against/);
  fails(() => removeVoucher(db, bill.id), /Cancel or delete that first/);
  assert.equal(stockPositions(db).get(ups.id)!.qty, 4);
  saveVoucher(db, { id: note.id, type: 'credit_note', date: '2026-10-06', partyId: c.id, againstId: bill.id, affectsStock: false, lines: [line({ itemId: ups.id })] });
  assert.equal(stockPositions(db).get(ups.id)!.qty, 3);
  fails(() => removeParty(db, c.id), /has entries/);
  fails(() => removeItem(db, ups.id), /used in your bills/);
  fails(() => removeLedger(db, systemLedger(db, 'SALES')), /software uses this/);
  fails(() => saveLedger(db, { id: systemLedger(db, 'SALES'), name: 'Sales', grp: 'capital' }), /group cannot be changed/);
  saveLedger(db, { id: systemLedger(db, 'SALES'), name: 'UPS Sales', grp: 'sales' });
  savePrefs(db, { lockDate: '2026-10-31' });
  fails(() => cn(), /locked up to 31-10-2026/);
  fails(() => cancelVoucher(db, note.id, ''), /locked/);
  fails(() => removeVoucher(db, note.id), /locked/);
  fails(() => saveVoucher(db, { id: note.id, type: 'credit_note', date: '2026-11-01', partyId: c.id, againstId: bill.id, lines: [line()] }), /locked/);
  saveVoucher(db, { type: 'invoice', date: '2026-11-01', partyId: c.id, lines: [line()] });
  checkBooks(db, ['2026-10-31', '2026-11-30']);
});

test('cash below zero is found, day by day', () => {
  const db = fresh();
  const cash = systemLedger(db, 'CASH');
  const bank = saveLedger(db, { name: 'Bank', grp: 'bank', opening: 10000000 }).id;
  saveOpenings(db, [{ id: cash, opening: 50000 }]);
  const rent = listLedgers(db).find((l) => l.name === 'Rent')!.id;
  const spend = (date: string, rate: number) => saveVoucher(db, { type: 'expense', date, accountId: cash, lines: [line({ ledgerId: rent, name: '', hsn: '', rate, gstRate: 0 })] });
  const year = ['2026-04-01', '2027-03-31'] as const;
  spend('2026-05-01', 500);
  assert.deepEqual(cashBelowZero(db, ...year), []);
  spend('2026-06-10', 300);
  // Money put back the same day is fine: only the end of the day counts.
  saveVoucher(db, { type: 'contra', date: '2026-07-01', accountId: bank, ledgerId: cash, amount: 30000 });
  spend('2026-08-01', 700);
  saveVoucher(db, { type: 'contra', date: '2026-08-01', accountId: bank, ledgerId: cash, amount: 70000 });
  assert.deepEqual(cashBelowZero(db, ...year), [{ id: cash, name: 'Cash', first: '2026-06-10', lowest: -30000 }]);
  // It is still below zero at the start of a later period, even with no entries that day.
  assert.equal(cashBelowZero(db, '2026-06-20', '2026-06-30')[0].first, '2026-06-20');
  assert.deepEqual(cashBelowZero(db, '2026-07-01', '2026-12-31'), []);
  assert.deepEqual(cashBelowZero(db, '2026-04-01', '2026-06-09'), []);
});

test('GST: reverse charge, no credit, interstate, SEZ and unregistered seller', () => {
  const db = fresh();
  const cash = systemLedger(db, 'CASH');
  const gta = saveParty(db, { name: 'Transporter', kind: 'supplier', stateCode: '33' });
  const freight = listLedgers(db).find((l) => l.name === 'Freight Inward')!;
  const rcm = saveVoucher(db, { type: 'expense', date: '2026-10-01', partyId: gta.id, refNo: 'LR1', reverseCharge: true, lines: [line({ ledgerId: freight.id, hsn: '9965', rate: 10000, gstRate: 5 })] });
  assert.deepEqual([rcm.total, rcm.cgst, rcm.balance], [1000000, 25000, 1000000]);
  assert.deepEqual([bal(db, 'Input CGST'), bal(db, 'RCM CGST Payable'), bal(db, 'Freight Inward'), bal(db, 'Transporter')], [25000, -25000, 1000000, -1000000]);
  assert.equal(openBills(db, gta.id, 'payable')[0].balance, 1000000);

  const asset = listLedgers(db).find((l) => l.name === 'Computers')!;
  const shop = saveParty(db, { name: 'Laptop Shop', kind: 'supplier', gstin: BUYER });
  const item = saveItem(db, { name: 'Laptop' });
  const laptop = saveVoucher(db, { type: 'purchase', date: '2026-10-02', partyId: shop.id, refNo: '9', lines: [line({ ledgerId: asset.id, itemId: item.id, rate: 50000 })] });
  assert.equal(laptop.affectsStock, false);
  assert.equal(bal(db, 'Computers'), 5000000);
  assert.equal(stockPositions(db).get(item.id)!.qty, 0);

  const sez = saveParty(db, { name: 'SEZ Unit', kind: 'customer', gstin: BUYER, regType: 'sez' });
  const mk = (supplyType: VoucherInput['supplyType']) => saveVoucher(db, { type: 'invoice', date: '2026-10-03', partyId: sez.id, supplyType, lines: [line()] });
  assert.deepEqual([mk('sez_wp').igst, mk('sez_wop').igst, mk('exp_wop').pos, mk('regular').cgst], [18000, 0, '96', 9000]);
  const bangalore = saveVoucher(db, { type: 'invoice', date: '2026-10-03', partyId: sez.id, pos: '29', lines: [line()] });
  assert.equal(bangalore.igst, 18000);

  // Return goods to the supplier: reverses the purchase and the credit.
  const dn = saveVoucher(db, { type: 'debit_note', date: '2026-10-04', partyId: shop.id, againstId: laptop.id, lines: [line({ ledgerId: asset.id, rate: 10000 })] });
  assert.equal(getVoucher(db, laptop.id).balance, laptop.total - dn.total);
  assert.equal(bal(db, 'Computers'), 4000000);
  saveVoucher(db, { type: 'payment', date: '2026-10-05', ledgerId: systemLedger(db, 'GST_PAYABLE'), accountId: cash, amount: 1000 });
  checkBooks(db, ['2026-10-31']);

  saveCompany(db, { gstin: '' });
  assert.equal(saveVoucher(db, { type: 'invoice', date: '2026-10-06', partyId: sez.id, lines: [line()] }).total, 100000);
});

test('stock sold before its purchase bill is entered', () => {
  const db = fresh();
  const c = saveParty(db, { name: 'Buyer', kind: 'customer' });
  const s = saveParty(db, { name: 'Vendor', kind: 'supplier', gstin: '27AAPFU0939F1ZV' });
  const ups = saveItem(db, { name: 'UPS' });
  saveVoucher(db, { type: 'invoice', date: '2026-10-01', partyId: c.id, lines: [line({ itemId: ups.id, qty: 2, rate: 150 })] });
  assert.deepEqual(stockPositions(db).get(ups.id), { qty: -2, value: 0 });
  saveVoucher(db, { type: 'purchase', date: '2026-11-01', partyId: s.id, refNo: '1', lines: [line({ itemId: ups.id, qty: 3, rate: 100 })] });
  assert.deepEqual(stockPositions(db).get(ups.id), { qty: 1, value: 10000 });
  assert.equal(profitAndLoss(db, '2026-04-01', '2027-03-31').grossProfit, 30000 - 20000);
  assert.deepEqual(stockValuesAt(db, ['2026-09-30', '2026-10-31', '2026-11-30']), [0, 0, 10000]);
  saveVoucher(db, { type: 'stock_adjustment', date: '2026-11-05', lines: [line({ itemId: ups.id, qty: 2, rate: 130, gstRate: 0 })], narration: 'Found in godown' });
  assert.deepEqual(stockPositions(db).get(ups.id), { qty: 3, value: 36000 });
  saveVoucher(db, { type: 'stock_adjustment', date: '2026-11-06', lines: [line({ itemId: ups.id, qty: -1, rate: 0, gstRate: 0 })], narration: 'Damaged' });
  assert.deepEqual(stockPositions(db).get(ups.id), { qty: 2, value: 24000 });
  // On the same day, goods in are counted before goods out.
  saveVoucher(db, { type: 'invoice', date: '2026-11-07', partyId: c.id, lines: [line({ itemId: ups.id, qty: 4, rate: 150 })] });
  saveVoucher(db, { type: 'purchase', date: '2026-11-07', partyId: s.id, refNo: '2', lines: [line({ itemId: ups.id, qty: 2, rate: 120 })] });
  assert.deepEqual(stockPositions(db).get(ups.id), { qty: 0, value: 0 });
  assert.deepEqual(stockMoves(db, ups.id).map((m) => m.balanceQty), [-2, 1, 3, 2, 4, 0]);
  checkBooks(db, ['2026-10-31', '2026-11-30']);

  savePrefs(db, { stockMode: 'manual' });
  saveStockValue(db, '2026-03-31', 500000);
  saveStockValue(db, '2026-11-30', 700000);
  assert.deepEqual(stockValuesAt(db, ['2026-04-30', '2026-11-30']), [500000, 700000]);
  assert.equal(openingStockValue(db), 500000);
  checkBooks(db, ['2026-10-31', '2026-11-30']);
});

test('books started in the middle of a year', () => {
  const db = fresh();
  savePrefs(db, { booksFrom: '2026-12-01' });
  const id = (n: string) => listLedgers(db).find((l) => l.name === n)!.id;
  saveOpenings(db, [
    { id: id('Sales Account'), opening: -4500000 }, { id: id('Purchase Account'), opening: 3000000 },
    { id: id('Cash'), opening: 2000000 }, { id: id('Capital Account'), opening: -500000 },
  ]);
  assert.equal(openingDifference(db), 0);
  const c = saveParty(db, { name: 'Buyer', kind: 'customer' });
  saveVoucher(db, { type: 'invoice', date: '2026-12-05', partyId: c.id, lines: [line()] });
  const year = profitAndLoss(db, '2026-04-01', '2027-03-31');
  assert.equal(year.turnover, 4600000);
  assert.equal(year.grossProfit, 1600000);
  assert.equal(profitAndLoss(db, '2026-12-01', '2026-12-31').turnover, 100000);
  const bs = balanceSheet(db, '2027-03-31');
  assert.equal(bs.totalAssets, bs.totalLiabilities);
  assert.equal(bs.liabilities.find((g) => g.name.startsWith('Profit'))!.lines.find((l) => l.name.startsWith('This year'))!.amount, 1600000);
  for (const [from, to] of [['2026-04-01', '2027-03-31'], ['2026-12-01', '2026-12-31'], ['2027-04-01', '2027-04-30']]) {
    const rows = trialBalance(db, from, to);
    assert.equal(rows.reduce((n, r) => n + r.opening, 0), 0);
    assert.equal(rows.reduce((n, r) => n + r.closing, 0), 0);
  }
});

test('the edit log records every change and cannot be altered', () => {
  const db = fresh();
  const c = saveParty(db, { name: 'Buyer', kind: 'customer' });
  const v = saveVoucher(db, { type: 'invoice', date: '2026-10-01', partyId: c.id, lines: [line()] });
  saveVoucher(db, { id: v.id, type: 'invoice', number: v.number, date: '2026-10-01', partyId: c.id, lines: [line({ rate: 1200 })] });
  saveVoucher(db, { id: v.id, type: 'invoice', number: v.number, date: '2026-10-01', partyId: c.id, lines: [line({ rate: 1200 })] }); // no change
  removeVoucher(db, v.id);
  const log = listAudit(db, { entity: 'voucher', entityId: v.id });
  assert.deepEqual(log.map((l) => l.action), ['deleted', 'edited', 'created']);
  assert.deepEqual(log[1].changes.find((x) => x.field === 'Total'), { field: 'Total', before: '1,180.00', after: '1,416.00' });
  // Company changes use everyday labels, and pictures are never copied into the log.
  saveCompany(db, { city: 'Chennai', stamp: 'data:image/png;base64,AAAA' });
  saveCompany(db, { stamp: 'data:image/png;base64,BBBB' });
  const [second, first] = listAudit(db, { entity: 'company' });
  assert.deepEqual(first.changes.map((x) => x.field), ['City', 'Stamp']);
  assert.match(first.changes[1].after, /^Picture [0-9a-f]{6}$/);
  assert.notEqual(second.changes[0].before, second.changes[0].after);
  assert.throws(() => db.run("UPDATE auditLog SET label = 'x'"), /cannot be changed/);
  assert.throws(() => db.run('DELETE FROM auditLog'), /cannot be deleted/);
});

test('stress: 700 random changes never break the books', () => {
  const db = fresh();
  let seed = 20261129;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
  const pick = <T>(list: T[]): T => list[int(0, list.length - 1)];
  const day = () => addDays('2026-03-15', int(0, 420)); // three financial years

  saveOpenings(db, [{ id: systemLedger(db, 'CASH'), opening: 777700 }, { id: listLedgers(db).find((l) => l.name === 'Capital Account')!.id, opening: -123400 }]);
  const bank = saveLedger(db, { name: 'Bank', grp: 'bank', opening: 5000000 }).id;
  const cash = systemLedger(db, 'CASH');
  const customers = [BUYER, '', OUTSIDER].map((gstin, i) => saveParty(db, { name: `C${i}`, kind: 'customer', gstin, stateCode: '29', opening: int(-2, 5) * 10000 }).id);
  const suppliers = [OUTSIDER, BUYER].map((gstin, i) => saveParty(db, { name: `S${i}`, kind: 'supplier', gstin, opening: -int(0, 4) * 10000 }).id);
  const items = Array.from({ length: 4 }, (_, i) => saveItem(db, { name: `I${i}`, openingQty: int(0, 8), openingRate: int(50, 900), purchaseRate: 500 }).id);
  const spend = listLedgers(db).filter((l) => l.grp === 'indirect_expenses' || l.grp === 'direct_expenses').map((l) => l.id);
  const lines = (): DocLine[] => Array.from({ length: int(1, 4) }, () => line({
    itemId: rnd() < 0.7 ? pick(items) : null, name: 'Thing', qty: int(1, 5) + (rnd() < 0.2 ? 0.5 : 0), rate: int(100, 99999) / 100, discountPct: rnd() < 0.2 ? int(1, 30) : 0, gstRate: pick([0, 5, 18, 28]),
  }));

  let saved = 0;
  let refused = 0;
  let n = 0;
  for (let step = 1; step <= 700; step++) {
    const all = listVouchers(db, { types: ['invoice', 'credit_note', 'purchase', 'debit_note', 'expense', 'receipt', 'payment', 'contra', 'journal', 'stock_adjustment'] });
    try {
      const action = all.length > 20 ? rnd() : 0;
      if (action < 0.72) {
        const type = pick<VoucherType>(['invoice', 'invoice', 'purchase', 'purchase', 'credit_note', 'debit_note', 'expense', 'receipt', 'receipt', 'payment', 'payment', 'contra', 'journal', 'stock_adjustment']);
        const same = all.filter((v) => v.type === type && v.status === 'active');
        const id = same.length && rnd() < 0.3 ? pick(same).id : undefined;
        const date = id && rnd() < 0.6 ? all.find((v) => v.id === id)!.date : day();
        const sales = type === 'invoice' || type === 'credit_note' || type === 'receipt';
        const partyId = rnd() < 0.06 ? pick([...customers, ...suppliers]) : pick(sales ? customers : suppliers);
        const input: VoucherInput = { id, type, date, partyId, lines: lines(), itc: rnd() < 0.8, refNo: type === 'purchase' || type === 'expense' ? `R${++n}` : '', docDiscount: rnd() < 0.2 ? int(1, 500) : 0, roundOff: rnd() < 0.7, reverseCharge: rnd() < 0.1 };
        if (type === 'credit_note' || type === 'debit_note') {
          const bills = all.filter((v) => v.type === (type === 'credit_note' ? 'invoice' : 'purchase') && v.partyId === partyId && v.status === 'active');
          if (bills.length && rnd() < 0.8) { const b = pick(bills); input.againstId = b.id; input.date = addDays(b.date, int(0, 20)); input.lines = [line({ itemId: pick(items), qty: 1, rate: int(1, 200) })]; }
          input.affectsStock = rnd() < 0.7;
        }
        if (type === 'expense') { input.lines = input.lines!.map((l) => ({ ...l, itemId: null, ledgerId: pick(spend), qty: 1 })); if (rnd() < 0.5) input.accountId = pick([cash, bank]); }
        if (type === 'receipt' || type === 'payment') {
          input.accountId = pick([cash, bank]);
          input.amount = int(1, 300000);
          input.tds = rnd() < 0.2 ? int(1, 5000) : 0;
          input.discount = rnd() < 0.2 ? int(1, 500) : 0;
          let left = input.amount + input.tds + input.discount;
          input.allocations = [];
          for (const b of openBills(db, partyId, type === 'receipt' ? 'receivable' : 'payable', id)) {
            const use = Math.min(left, b.balance);
            if (use > 0 && rnd() < 0.8) { input.allocations.push({ againstId: b.id, amount: use }); left -= use; }
          }
        }
        if (type === 'contra') { input.accountId = bank; input.ledgerId = cash; input.amount = int(1, 90000); }
        if (type === 'journal') {
          const a = int(1, 90000); const b = int(1, 90000); const l = listLedgers(db);
          input.entries = [{ ledgerId: pick(l).id, debit: a + b, credit: 0, note: '' }, { ledgerId: pick(l).id, debit: 0, credit: a, note: '' }, { ledgerId: pick(l).id, debit: 0, credit: b, note: '' }];
        }
        if (type === 'stock_adjustment') input.lines = [line({ itemId: pick(items), qty: pick([-3, -1, 2, 4]), rate: rnd() < 0.5 ? int(50, 900) : 0 })];
        saveVoucher(db, input);
      } else if (action < 0.82) cancelVoucher(db, pick(all).id, 'test');
      else if (action < 0.9) { const c = all.filter((v) => v.status === 'cancelled'); if (c.length) restoreVoucher(db, pick(c).id); }
      else if (action < 0.95) {
        const bill = all.find((v) => v.type === 'invoice' && v.balance > 0 && v.partyId && openCredits(db, v.partyId, 'receivable').length);
        if (bill) { const cr = openCredits(db, bill.partyId!, 'receivable')[0]; applyCredit(db, cr.id, bill.id, Math.min(cr.available, bill.balance)); }
      } else removeVoucher(db, pick(all).id);
      saved++;
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
      refused++;
    }
    if (step % 35 === 0) checkBooks(db, ['2026-03-31', '2026-07-15', '2026-12-31', '2027-03-31', '2027-05-31']);
  }
  console.log(`   ${saved} changes saved, ${refused} invalid ones correctly refused, ${listVouchers(db, { types: ['invoice', 'receipt', 'purchase', 'payment'] }).length} main vouchers left`);
  assert.ok(saved > 400);
  assert.equal(getPrefs(db).creditDays, 30);
  assert.equal(db.integrityProblem(), null);
});
