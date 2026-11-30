import { addDays, fyOf, fyRange, monthInfo, monthOf, today, type ISODate } from '@shared/dates';
import { gstinCheckDigit } from '@shared/gst';
import { lineAmount } from '@shared/money';
import type { DocLine, RegType } from '@shared/types';
import type { Db } from '../db';
import { postGstEntry } from './gstEntry';
import { listLedgers, saveItem, saveLedger, saveOpenings, saveParty, systemLedger } from './masters';
import { initBooks } from './seed';
import { getPrefs, savePrefs, writeSetting } from './settings';
import { openBills, saveVoucher } from './vouchers';

/** Made-up GSTINs: they pass the checksum but use a PAN (AAAAA....) that is never issued. */
const fakeGstin = (state: string, n: number): string => {
  const first = `${state}AAAAA${String(n).padStart(4, '0')}A1Z`;
  return first + gstinCheckDigit(first);
};

/**
 * Fills a new company with made-up trading for this financial year, up to today.
 * It uses the same functions as real entries, so it obeys the same rules.
 */
export function loadDemo(db: Db, on: ISODate = today()): void {
  let seed = 7919;
  const rnd = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
  const int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
  const pick = <T>(list: T[]): T => list[int(0, list.length - 1)];

  const start = fyRange(fyOf(on)).from;
  db.tx(() => {
    initBooks(db, {
      name: 'DEMO POWER SYSTEMS', tagline: 'Sample company with made-up data', address: '12, Sample Street\nGuindy', city: 'Chennai', pincode: '600032',
      stateCode: '33', phone: '+91 00000 00000', email: 'demo@example.com', gstin: fakeGstin('33', 1),
    });
    savePrefs(db, { booksFrom: start, hideGettingStarted: true, auditorName: 'Sample & Co.', auditorEmail: 'auditor@example.com' });
    writeSetting(db, 'numberChecked', true);

    const bank = saveLedger(db, { name: 'Demo Bank Current A/c', grp: 'bank', opening: 90000000, accountName: 'DEMO POWER SYSTEMS', bankName: 'Demo Bank', accountNo: '000000000000', ifsc: 'DEMO0000001', branch: 'Guindy', upiId: 'demo@upi' });
    savePrefs(db, { invoiceBankId: bank.id });
    const items = ([
      ['1 kVA Online UPS', '8504', 11500, 8200, 14, 6], ['3 kVA Online UPS', '8504', 27500, 20400, 8, 4], ['5 kVA / 120 V Online UPS', '8504', 45000, 35200, 6, 3],
      ['10 kVA Online UPS', '8504', 86000, 69000, 3, 2], ['12 V 26 Ah SMF Battery', '8507', 2650, 2050, 60, 40], ['12 V 42 Ah SMF Battery', '8507', 4100, 3250, 50, 30],
      ['Battery Rack (16 batteries)', '9403', 6200, 4300, 8, 4],
    ] as const).map(([name, hsn, saleRate, purchaseRate, qty, reorderLevel]) =>
      saveItem(db, { name, hsn, saleRate, purchaseRate, openingQty: qty, openingRate: purchaseRate, reorderLevel, unit: 'nos', category: name.includes('UPS') ? 'UPS' : 'Batteries', details: name.includes('UPS') ? 'Warranty: 2 years' : '' }));
    const services = ([['UPS Installation', '995461', 2500], ['Annual Maintenance Contract', '998719', 9500]] as const)
      .map(([name, hsn, saleRate]) => saveItem(db, { name, hsn, saleRate, kind: 'service', unit: name.startsWith('Annual') ? 'year' : 'job' }));

    const stock = items.reduce((n, i) => n + lineAmount(i.openingQty, i.openingRate), 0);
    const ledgers = listLedgers(db);
    const ledger = (name: string) => ledgers.find((l) => l.name === name)!.id;
    const cash = systemLedger(db, 'CASH');
    saveOpenings(db, [{ id: cash, opening: 4500000 }, { id: ledger('Capital Account'), opening: -(90000000 + 4500000 + stock) }]);

    const customer = (name: string, state: string, gst: number | null, city: string, regType?: RegType) => saveParty(db, {
      name, kind: 'customer', stateCode: state, gstin: gst ? fakeGstin(state, gst) : '', regType, address: `${int(1, 90)}, Sample Road`, city, pincode: '', creditDays: pick([15, 30, 30, 45]), phone: '',
    }).id;
    const customers = [
      customer('Sample Hospital', '33', 11, 'Chennai'), customer('Sample Engineering College', '33', 12, 'Salem'), customer('Sample Textiles', '33', 13, 'Tiruppur'),
      customer('Sample Diagnostic Centre', '34', 14, 'Puducherry'), customer('Sample Software Office', '29', 15, 'Bengaluru'), customer('Sample Hotel', '33', 16, 'Madurai'),
      customer('Sample Apartments Association', '33', null, 'Chennai'),
    ];
    const suppliers = ([['Sample UPS Manufacturing', '27', 31], ['Sample Battery Distributors', '33', 32], ['Sample Racks & Panels', '33', 33]] as const)
      .map(([name, state, n]) => saveParty(db, { name, kind: 'supplier', gstin: fakeGstin(state, n), city: state === '27' ? 'Pune' : 'Chennai', creditDays: 30 }).id);
    const refFields = getPrefs(db).refFields.filter((f) => f.enabled);

    const line = (item: { id: number; name: string; kind: 'goods' | 'service'; hsn: string; unit: string; gstRate: number; details: string }, qty: number, rate: number, discountPct = 0): DocLine =>
      ({ itemId: item.id, ledgerId: null, name: item.name, details: item.details, kind: item.kind, hsn: item.hsn, qty, unit: item.unit, rate, discountPct, gstRate: item.gstRate });

    // Purchases top the shelves up and sales never take more than is there.
    const shelf = new Map(items.map((i) => [i.id, i.openingQty]));
    const take = (item: (typeof items)[number], wanted: number): number => {
      const qty = Math.min(wanted, shelf.get(item.id)!);
      shelf.set(item.id, shelf.get(item.id)! - qty);
      return qty;
    };

    /** Everything that happens on one day, run in date order so stock and balances stay realistic. */
    const plan: { date: ISODate; order: number; run: () => void }[] = [];
    const at = (date: ISODate, order: number, run: () => void) => { if (date <= on) plan.push({ date, order, run }); };
    const growth = [0.8, 0.9, 1, 0.95, 1.1, 1.2, 1.35, 1.25, 1.1, 1.2, 1.3, 1.6];
    let bill = 100;

    for (let m = 0, month = monthOf(start); m < 12; m++) {
      const info = monthInfo(month);
      const day = (d: number) => addDays(info.from, d - 1);
      const k = growth[m];

      items.forEach((item, i) => {
        at(day(2 + i), 1, () => {
          const target = Math.round([6, 6, 6, 3, 48, 48, 4][i] * k);
          const qty = target - shelf.get(item.id)!;
          if (qty <= 0) return;
          shelf.set(item.id, target);
          const supplier = i < 4 ? suppliers[0] : i < 6 ? suppliers[1] : suppliers[2];
          saveVoucher(db, {
            type: 'purchase', date: day(2 + i), partyId: supplier, refNo: `S-${++bill}`, refDate: day(2 + i),
            lines: [line(item, qty, Math.round(item.purchaseRate * (1 + (m * 0.3 + int(-1, 1)) / 100)))],
          });
        });
      });

      const count = Math.round(11 * k) + int(0, 1);
      for (let n = 0; n < count; n++) {
        const date = day(Math.min(27, 3 + Math.round((n * 24) / count) + int(0, 2)));
        at(date, 2, () => {
          const partyId = pick(customers);
          const i = [0, 1, 2, 2, 1, 3, 0, 4, 5][int(0, 8)];
          const lines: DocLine[] = [];
          const sell = (item: (typeof items)[number], wanted: number, discount = 0) => {
            const qty = take(item, wanted);
            if (qty) lines.push(line(item, qty, item.saleRate, discount));
          };
          if (i < 4) {
            sell(items[i], i === 3 ? 1 : int(1, 2), pick([0, 0, 0, 2, 5]));
            if (rnd() < 0.6) sell(items[pick([4, 5])], pick([4, 8, 8]));
            if (rnd() < 0.25) sell(items[6], 1);
          } else sell(items[i], pick([4, 8, 10]));
          if (!lines.length || rnd() < 0.5) lines.push(line(services[i < 4 ? 0 : 1], 1, services[i < 4 ? 0 : 1].saleRate));
          saveVoucher(db, {
            type: 'invoice', date, partyId, lines, templateId: null,
            refs: refFields.map((f) => ({ id: f.id, label: f.label, value: f.id === 'buyerRef' ? pick(['Verbal', 'Email', 'PO-' + int(100, 999)]) : '' })),
          });
        });
      }

      // Customers pay their oldest bills; suppliers are paid after about a month.
      for (const [c, partyId] of customers.entries()) {
        const date = day(10 + ((c * 5) % 17));
        at(date, 3, () => {
          const bills = openBills(db, partyId, 'receivable').filter((b) => b.date && b.date <= addDays(date, -int(12, 30)));
          if (!bills.length || rnd() < 0.12) return;
          const allocations = bills.map((b) => ({ againstId: b.id, amount: b.balance }));
          const total = allocations.reduce((s, a) => s + a.amount, 0);
          const tds = rnd() < 0.2 ? Math.round(total / 1000) : 0;
          saveVoucher(db, { type: 'receipt', date, partyId, accountId: bank.id, amount: total - tds, tds, mode: pick(['Bank transfer (NEFT/RTGS/IMPS)', 'UPI', 'Cheque']), refNo: `REF${int(100000, 999999)}`, allocations });
        });
      }
      for (const [s, partyId] of suppliers.entries()) {
        const date = day(18 + s * 2);
        at(date, 4, () => {
          const bills = openBills(db, partyId, 'payable').filter((b) => b.date && b.date <= addDays(date, -25));
          if (!bills.length) return;
          const allocations = bills.map((b) => ({ againstId: b.id, amount: b.balance }));
          saveVoucher(db, { type: 'payment', date, partyId, accountId: bank.id, amount: allocations.reduce((n, a) => n + a.amount, 0), mode: 'Bank transfer (NEFT/RTGS/IMPS)', refNo: `NEFT${int(100000, 999999)}`, allocations });
        });
      }

      at(day(1), 5, () => saveVoucher(db, { type: 'contra', date: day(1), accountId: bank.id, ledgerId: cash, amount: 3000000, narration: 'Cash for office use' }));
      const spend = (d: number, head: string, rupees: number, account: number, name = '') => at(day(d), 6, () =>
        saveVoucher(db, { type: 'expense', date: day(d), accountId: account, mode: account === cash ? 'Cash' : 'Bank transfer (NEFT/RTGS/IMPS)', lines: [{ itemId: null, ledgerId: ledger(head), name, details: '', kind: 'goods', hsn: '', qty: 1, unit: '', rate: rupees, discountPct: 0, gstRate: 0 }] }));
      spend(5, 'Rent', 18000, bank.id);
      spend(7, 'Salaries & Wages', 54000, bank.id);
      spend(9, 'Electricity', int(2400, 3900), bank.id);
      spend(11, 'Telephone & Internet', 1180, bank.id);
      spend(14, 'Vehicle Fuel & Maintenance', int(5500, 8500), cash);
      spend(16, 'Freight Inward', int(2500, 4200), cash, 'Transport from suppliers');
      spend(21, 'Office Expenses', int(900, 2600), cash);
      spend(24, 'Travelling & Conveyance', int(1500, 4200), cash);
      if (m % 3 === 1) spend(25, 'Advertisement', int(3000, 6000), bank.id);
      at(day(28), 7, () => saveVoucher(db, { type: 'payment', date: day(28), ledgerId: ledger('Drawings'), accountId: bank.id, amount: 3500000, mode: 'Bank transfer (NEFT/RTGS/IMPS)', narration: 'Household' }));

      const next = addDays(info.to, 1);
      if (info.to < on) {
        at(info.to, 8, () => {
          const entry = postGstEntry(db, info.to);
          const due = entry.entries.find((e) => e.ledgerId === systemLedger(db, 'GST_PAYABLE'))?.credit ?? 0;
          const pay = addDays(next, 19);
          if (due && pay <= on) saveVoucher(db, { type: 'payment', date: pay, ledgerId: systemLedger(db, 'GST_PAYABLE'), accountId: bank.id, amount: due, mode: 'Bank transfer (NEFT/RTGS/IMPS)', narration: `GST for ${info.label}` });
        });
      }
      month = monthOf(next);
    }

    plan.sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order);
    for (const step of plan) step.run();

    saveVoucher(db, { type: 'quotation', date: on, partyId: customers[1], lines: [line(items[3], 2, 84500), line(services[0], 2, 2500)], terms: getPrefs(db).quotationTerms });
  });
}
