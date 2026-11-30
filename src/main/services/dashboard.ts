import { addDays, fyMonths, fyOf, fyRange, isISODate, monthInfo, monthOf, shiftFy, today, type FY, type ISODate } from '@shared/dates';
import type { Paise } from '@shared/money';
import type { Dashboard, FundsOverview, MonthRow, VoucherSummary, VoucherType } from '@shared/types';
import { AppError, type Db } from '../db';
import { fundsBalanceAt, moneyFlows, monthlyFigures, outstanding, profitAndLoss } from './books';
import { ewayDue } from './eway';
import { listItems, listLedgers } from './masters';
import { getCompany, getPrefs, readSetting } from './settings';
import { stockValuesAt } from './stock';
import { isFundGroup, listVouchers } from './vouchers';

export function dashboard(db: Db, fy: FY, backupAt: string | null, on: ISODate = today()): Dashboard {
  const { from, to } = fyRange(fy);
  const asOf = on < from ? from : on > to ? to : on;
  const infos = fyMonths(fy);
  const figures = monthlyFigures(db, fy);
  const months: MonthRow[] = figures.map((m, i) => ({
    key: m.key, label: infos[i].label, short: infos[i].short, invoices: m.invoices, billed: m.billed, turnover: m.turnover, purchases: m.purchases,
    expenses: m.directExpenses + m.indirectExpenses, grossProfit: m.grossProfit, netProfit: m.netProfit, moneyIn: m.moneyIn, moneyOut: m.moneyOut, future: infos[i].from > on,
  }));
  const add = (k: keyof Omit<MonthRow, 'key' | 'label' | 'short' | 'future'>) => months.reduce((n, m) => n + m[k], 0);
  // The year's profit also includes any opening figures, so it matches the Profit & Loss report.
  const year = profitAndLoss(db, from, to);

  const lastFy = fyRange(shiftFy(fy, -1));
  const sameDay = `${Number(asOf.slice(0, 4)) - 1}${asOf.slice(4)}`;
  const lastTo = isISODate(sameDay) ? sameDay : addDays(asOf, -365);
  const hadLastYear = db.value<number>("SELECT COUNT(*) FROM vouchers WHERE type = 'invoice' AND status = 'active' AND date BETWEEN ? AND ?", lastFy.from, lastFy.to) > 0;

  const thisMonth = monthInfo(monthOf(asOf));
  const prevMonth = monthInfo(monthOf(addDays(thisMonth.from, -1)));
  const current = months.find((m) => m.key === thisMonth.key)!;
  const lastMonthBilled = db.value<number | null>(`SELECT SUM(CASE type WHEN 'invoice' THEN total ELSE -total END) FROM vouchers
    WHERE status = 'active' AND type IN ('invoice', 'credit_note') AND date BETWEEN ? AND ?`, prevMonth.from, prevMonth.to) ?? 0;

  const owed = outstanding(db, 'receivable', on);
  const owing = outstanding(db, 'payable', on);
  const positive = (list: { net: Paise }[]) => list.reduce((n, p) => n + Math.max(0, p.net), 0);
  const lateBills = owed.flatMap((p) => p.bills).filter((b) => b.overdueDays > 0);

  const ledgers = listLedgers(db);
  const funds = ledgers.filter((l) => isFundGroup(l.grp) && (l.active || l.balance)).map((l) => ({ id: l.id, name: l.name, grp: l.grp, balance: l.balance }));
  const gstCodes = ['OUT_CGST', 'OUT_SGST', 'OUT_IGST', 'IN_CGST', 'IN_SGST', 'IN_IGST', 'RCM_CGST', 'RCM_SGST', 'RCM_IGST', 'GST_PAYABLE'];
  const gstDue = -ledgers.filter((l) => l.code && gstCodes.includes(l.code)).reduce((n, l) => n + l.balance, 0) || 0;

  const topCustomers = db.all(`
    SELECT v.partyId AS id, l.name, SUM(CASE v.type WHEN 'invoice' THEN v.taxable ELSE -v.taxable END) AS value
    FROM vouchers v JOIN parties p ON p.id = v.partyId JOIN ledgers l ON l.id = p.ledgerId
    WHERE v.status = 'active' AND v.type IN ('invoice', 'credit_note') AND v.date BETWEEN ? AND ?
    GROUP BY v.partyId HAVING value > 0 ORDER BY value DESC LIMIT 5`, from, to) as unknown as Dashboard['topCustomers'];
  const topItems = db.all(`
    SELECT COALESCE(i.name, vi.name) AS name, SUM(CASE v.type WHEN 'invoice' THEN vi.qty ELSE -vi.qty END) AS qty,
      SUM(CASE v.type WHEN 'invoice' THEN vi.taxable ELSE -vi.taxable END) AS value
    FROM vouchers v JOIN voucherItems vi ON vi.voucherId = v.id LEFT JOIN items i ON i.id = vi.itemId
    WHERE v.status = 'active' AND v.type IN ('invoice', 'credit_note') AND v.date BETWEEN ? AND ?
    GROUP BY COALESCE('#' || vi.itemId, lower(vi.name)) HAVING value > 0 ORDER BY value DESC LIMIT 5`, from, to) as unknown as Dashboard['topItems'];

  const items = getPrefs(db).stockMode === 'auto' ? listItems(db).filter((i) => i.trackStock && i.active) : [];
  const company = getCompany(db);
  const overdueBills = listVouchers(db, { types: ['invoice'], status: 'active', pay: 'overdue' }).sort((a, b) => (a.dueDate ?? '').localeCompare(b.dueDate ?? ''));

  return {
    fy, asOf, months,
    totals: {
      invoices: add('invoices'), billed: add('billed'), turnover: year.turnover, purchases: add('purchases'), expenses: add('expenses'),
      grossProfit: year.grossProfit, netProfit: year.netProfit, moneyIn: add('moneyIn'), moneyOut: add('moneyOut'),
    },
    lastYearTurnover: hadLastYear ? profitAndLoss(db, lastFy.from, lastTo).turnover : null,
    month: {
      label: thisMonth.label, billed: current.billed, turnover: current.turnover, invoices: current.invoices, lastMonthBilled, lastMonthLabel: prevMonth.short,
    },
    receivable: positive(owed), overdue: lateBills.reduce((n, b) => n + b.balance, 0), overdueCount: lateBills.length, payable: positive(owing),
    funds, fundsTotal: funds.reduce((n, f) => n + f.balance, 0),
    stockValue: stockValuesAt(db, [on])[0], gstDue, topCustomers, topItems,
    recent: listVouchers(db, { types: ['invoice'], limit: 6 }),
    overdueBills: overdueBills.slice(0, 5),
    lowStock: items.filter((i) => i.qty >= 0 && i.reorderLevel > 0 && i.qty <= i.reorderLevel).slice(0, 8)
      .map((i) => ({ id: i.id, name: i.name, qty: i.qty, reorderLevel: i.reorderLevel, unit: i.unit })),
    negativeStock: items.filter((i) => i.qty < 0).length,
    missingBills: db.value<number>(`SELECT COUNT(*) FROM vouchers v WHERE v.status = 'active' AND v.type IN ('purchase', 'expense') AND v.date BETWEEN ? AND ?
      AND NOT EXISTS (SELECT 1 FROM attachments a WHERE a.voucherId = v.id)`, from, to),
    ewayDue: fy === fyOf(on) ? ewayDue(db, on) : [],
    setup: {
      signature: !!(company.signature || company.stamp), logo: !!company.logo,
      openingBalances: db.value<number>('SELECT COUNT(*) FROM ledgers WHERE opening <> 0') > 0,
      numberChecked: !!readSetting(db, 'numberChecked') || db.value<number>("SELECT COUNT(*) FROM vouchers WHERE type = 'invoice'") > 1,
      auditor: !!getPrefs(db).auditorEmail, backupAt,
    },
  };
}

/* ------------------------------ Funds ------------------------------ */

export function fundsOverview(db: Db, fy: FY, on: ISODate = today()): FundsOverview {
  const { from, to } = fyRange(fy);
  const month = monthInfo(monthOf(on));
  const moved = new Map(db.all(`
    SELECT ledgerId, SUM(CASE WHEN amount > 0 AND date BETWEEN :from AND :to THEN amount ELSE 0 END) AS moneyIn,
      SUM(CASE WHEN amount < 0 AND date BETWEEN :from AND :to THEN -amount ELSE 0 END) AS moneyOut, SUM(clearedOn IS NULL) AS open
    FROM posted GROUP BY ledgerId`, { from: month.from, to: month.to }).map((r) => [r.ledgerId as number, r]));
  const accounts = listLedgers(db).filter((l) => isFundGroup(l.grp) && (l.active || l.balance)).map((l) => ({
    id: l.id, name: l.name, grp: l.grp, balance: l.balance,
    monthIn: moved.get(l.id)?.moneyIn ?? 0, monthOut: moved.get(l.id)?.moneyOut ?? 0, unreconciled: l.grp === 'cash' ? 0 : moved.get(l.id)?.open ?? 0,
  }));
  const total = accounts.reduce((n, a) => n + a.balance, 0);

  const infos = fyMonths(fy);
  const months = monthlyFigures(db, fy).map((m, i) => ({
    key: m.key, short: infos[i].short, label: infos[i].label, moneyIn: m.moneyIn, moneyOut: m.moneyOut, closing: fundsBalanceAt(db, infos[i].to), future: infos[i].from > on,
  }));

  const flows = moneyFlows(db, from, to);
  const byKind = (k: 'moneyIn' | 'moneyOut') => {
    const map = new Map<string, Paise>();
    for (const f of flows) if (f[k]) map.set(f.kind, (map.get(f.kind) ?? 0) + f[k]);
    return [...map].map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value);
  };

  const open = (types: VoucherType[]): VoucherSummary[] => listVouchers(db, { types, status: 'active', pay: 'open' })
    .filter((v) => v.payStatus !== 'none').sort((a, b) => (a.dueDate ?? a.date).localeCompare(b.dueDate ?? b.date));
  const dueIn = open(['invoice']);
  const dueOut = open(['purchase', 'expense']);
  const steps: [string, number][] = [['Already due', 0], ['Next 7 days', 7], ['8 to 15 days', 15], ['16 to 30 days', 30], ['31 to 60 days', 60], ['61 to 90 days', 90]];
  let balance = total;
  let last = '0000-00-00';
  const forecast = steps.map(([label, days]) => {
    const until = addDays(on, days);
    const within = (list: VoucherSummary[]) => list.filter((v) => (v.dueDate ?? v.date) > last && (v.dueDate ?? v.date) <= until).reduce((n, v) => n + v.balance, 0);
    const expectedIn = within(dueIn);
    const expectedOut = within(dueOut);
    balance += expectedIn - expectedOut;
    last = until;
    return { label, date: until, expectedIn, expectedOut, balance };
  });

  return { asOf: on, accounts, total, months, inflows: byKind('moneyIn'), outflows: byKind('moneyOut'), forecast, dueIn: dueIn.slice(0, 8), dueOut: dueOut.slice(0, 8) };
}

/* ------------------------------ Bank reconciliation ------------------------------ */

export interface BankEntry {
  id: number; voucherId: number; type: VoucherType; number: string; date: ISODate; name: string; refNo: string; mode: string; amount: Paise; clearedOn: ISODate | null;
}
export interface Reconciliation { bookBalance: Paise; notCredited: Paise; notDebited: Paise; bankBalance: Paise; entries: BankEntry[] }

/** Entries not yet seen in the bank on `asOf`, plus (optionally) the ones already matched in the period. */
export function reconciliation(db: Db, ledgerId: number, from: ISODate, asOf: ISODate, showMatched: boolean): Reconciliation {
  const ledger = listLedgers(db).find((l) => l.id === ledgerId);
  if (!ledger || !isFundGroup(ledger.grp)) throw new AppError('Choose a bank account.');
  const bookBalance = ledger.opening + (db.value<number | null>('SELECT SUM(amount) FROM posted WHERE ledgerId = ? AND date <= ?', ledgerId, asOf) ?? 0);
  const open = db.get(`SELECT COALESCE(SUM(CASE WHEN amount > 0 THEN amount END), 0) AS credit, COALESCE(SUM(CASE WHEN amount < 0 THEN -amount END), 0) AS debit
    FROM posted WHERE ledgerId = ? AND date <= ? AND (clearedOn IS NULL OR clearedOn > ?)`, ledgerId, asOf, asOf)!;
  const entries = db.all(`
    SELECT id, voucherId, type, number, date, about AS name, refNo, mode, amount, clearedOn FROM posted
    WHERE ledgerId = :id AND date <= :asOf AND (clearedOn IS NULL OR clearedOn > :asOf OR (:matched = 1 AND date >= :from)) ORDER BY date, id`,
    { id: ledgerId, asOf, from, matched: showMatched }) as unknown as BankEntry[];
  return { bookBalance, notCredited: open.credit, notDebited: open.debit, bankBalance: bookBalance - open.credit + open.debit, entries };
}

export function setCleared(db: Db, entryId: number, clearedOn: ISODate | null): void {
  const e = db.get('SELECT * FROM posted WHERE id = ?', entryId);
  if (!e) throw new AppError('This entry no longer exists. Please refresh the list.');
  if (clearedOn !== null) {
    if (!isISODate(clearedOn)) throw new AppError('Enter the date shown in the bank statement.', 'clearedOn');
    if (clearedOn < e.date) throw new AppError('The bank date cannot be before the date of the entry.', 'clearedOn');
  }
  db.run('UPDATE entries SET clearedOn = ? WHERE id = ?', clearedOn, entryId);
}

export const currentFy = (): FY => fyOf(today());
