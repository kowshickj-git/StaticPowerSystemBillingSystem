import { GROUPS, rootGroup, type GroupCode } from '@shared/accounts';
import { addDays, daysBetween, fyMonths, fyOf, fyRange, today, type FY, type ISODate } from '@shared/dates';
import type { Paise } from '@shared/money';
import type { VoucherType } from '@shared/types';
import type { Db } from '../db';
import { getPrefs } from './settings';
import { openingStockValue, stockValuesAt } from './stock';

/**
 * Signed amounts throughout: debit positive, credit negative.
 *
 * Stock is not posted to a ledger. As in Tally, the profit and loss account brings in
 * opening stock and takes out closing stock, and the balance sheet shows closing stock
 * as an asset. With every voucher summing to zero this gives:
 *   assets + closing stock = liabilities + profit to date + difference in opening balances
 */

export interface LedgerRow { id: number; name: string; grp: GroupCode; opening: Paise; partyId: number | null }

export function ledgerRows(db: Db): LedgerRow[] {
  return db.all('SELECT l.id, l.name, l.grp, l.opening, p.id AS partyId FROM ledgers l LEFT JOIN parties p ON p.ledgerId = l.id ORDER BY l.name') as unknown as LedgerRow[];
}
const isNominal = (grp: GroupCode): boolean => GROUPS[grp].statement !== 'bs';

/** Debits and credits per ledger between two dates (inclusive). */
export function movements(db: Db, from: ISODate | null, to: ISODate | null): Map<number, { debit: Paise; credit: Paise }> {
  const rows = db.all(`
    SELECT ledgerId, SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END) AS debit, SUM(CASE WHEN amount < 0 THEN -amount ELSE 0 END) AS credit
    FROM posted WHERE date >= ? AND date <= ? GROUP BY ledgerId`, from ?? '0000-00-00', to ?? '9999-99-99');
  return new Map(rows.map((r) => [r.ledgerId, { debit: r.debit, credit: r.credit }]));
}
const net = (m: Map<number, { debit: Paise; credit: Paise }>, id: number): Paise => {
  const x = m.get(id);
  return x ? x.debit - x.credit : 0;
};

/**
 * Opening balances on income and expense ledgers only make sense when the books start
 * part-way through a year. They then belong to that first year.
 */
function nominalOpeningCounts(db: Db, from: ISODate, to: ISODate): boolean {
  const start = getPrefs(db).booksFrom;
  return from < start && start <= to && fyOf(from) === fyOf(start);
}

/* ------------------------------ Profit and loss ------------------------------ */

export interface PlLine { id: number; name: string; amount: Paise }
export interface ProfitLoss {
  from: ISODate;
  to: ISODate;
  openingStock: Paise;
  closingStock: Paise;
  sales: PlLine[];
  directIncome: PlLine[];
  purchases: PlLine[];
  directExpenses: PlLine[];
  indirectIncome: PlLine[];
  indirectExpenses: PlLine[];
  turnover: Paise;
  grossProfit: Paise;
  netProfit: Paise;
}
const sum = (rows: { amount: Paise }[]): Paise => rows.reduce((n, r) => n + r.amount, 0);

export function profitAndLoss(db: Db, from: ISODate, to: ISODate): ProfitLoss {
  const moved = movements(db, from, to);
  const withOpening = nominalOpeningCounts(db, from, to);
  const rows = ledgerRows(db);
  const pick = (grp: GroupCode): PlLine[] => {
    const sign = GROUPS[grp].nature === 'income' ? -1 : 1;
    return rows.filter((l) => l.grp === grp)
      .map((l) => ({ id: l.id, name: l.name, amount: sign * (net(moved, l.id) + (withOpening ? l.opening : 0)) || 0 }))
      .filter((l) => l.amount !== 0);
  };
  const [openingStock, closingStock] = stockValuesAt(db, [addDays(from, -1), to]);
  const sales = pick('sales');
  const directIncome = pick('direct_income');
  const purchases = pick('purchases');
  const directExpenses = pick('direct_expenses');
  const indirectIncome = pick('indirect_income');
  const indirectExpenses = pick('indirect_expenses');
  const grossProfit = sum(sales) + sum(directIncome) + closingStock - openingStock - sum(purchases) - sum(directExpenses);
  return {
    from, to, openingStock, closingStock, sales, directIncome, purchases, directExpenses, indirectIncome, indirectExpenses,
    turnover: sum(sales), grossProfit, netProfit: grossProfit + sum(indirectIncome) - sum(indirectExpenses),
  };
}

/** All profit since the books began, up to and including a date. */
export function profitToDate(db: Db, to: ISODate): Paise {
  const moved = movements(db, null, to);
  const nominal = ledgerRows(db).filter((l) => isNominal(l.grp)).reduce((n, l) => n + l.opening + net(moved, l.id), 0);
  return -nominal + stockValuesAt(db, [to])[0] - openingStockValue(db);
}

/** Opening balances should net to zero. Anything left over is shown, never hidden. */
export function openingDifference(db: Db): Paise {
  return (db.value<number | null>('SELECT SUM(opening) FROM ledgers') ?? 0) + openingStockValue(db);
}

/** Income and expense openings that belong to the year starting on `yearStart` (books begun part-way through it). */
function midYearOpenings(db: Db, yearStart: ISODate): Paise {
  const start = getPrefs(db).booksFrom;
  if (!(start > yearStart && fyOf(start) === fyOf(yearStart))) return 0;
  return ledgerRows(db).filter((l) => isNominal(l.grp)).reduce((n, l) => n + l.opening, 0);
}

/** Profit of all years before the one starting on `yearStart`. */
const earlierProfit = (db: Db, yearStart: ISODate): Paise => profitToDate(db, addDays(yearStart, -1)) + midYearOpenings(db, yearStart);

/* ------------------------------ Trial balance ------------------------------ */

export interface TrialRow { id: number | null; name: string; grp: GroupCode | null; opening: Paise; debit: Paise; credit: Paise; closing: Paise }

export function trialBalance(db: Db, from: ISODate, to: ISODate): TrialRow[] {
  const yearStart = fyRange(fyOf(from)).from;
  const dayBefore = addDays(from, -1);
  const all = movements(db, null, dayBefore);
  const thisYear = from === yearStart ? new Map<number, { debit: Paise; credit: Paise }>() : movements(db, yearStart, dayBefore);
  const period = movements(db, from, to);
  const booksFrom = getPrefs(db).booksFrom;
  const midYear = booksFrom > yearStart && fyOf(booksFrom) === fyOf(yearStart);

  const rows: TrialRow[] = ledgerRows(db).map((l) => {
    const opening = isNominal(l.grp) ? net(thisYear, l.id) + (midYear ? l.opening : 0) : l.opening + net(all, l.id);
    const p = period.get(l.id) ?? { debit: 0, credit: 0 };
    return { id: l.id, name: l.name, grp: l.grp, opening, debit: p.debit, credit: p.credit, closing: opening + p.debit - p.credit };
  });
  const still = (name: string, amount: Paise): TrialRow => ({ id: null, name, grp: null, opening: amount, debit: 0, credit: 0, closing: amount });
  const openingStock = stockValuesAt(db, [addDays(yearStart, -1)])[0];
  rows.push(still(`Opening stock (${yearStart.slice(8)}-${yearStart.slice(5, 7)}-${yearStart.slice(0, 4)})`, openingStock));
  rows.push(still('Profit & Loss A/c (earlier years)', -earlierProfit(db, yearStart)));
  rows.push(still('Difference in opening balances', -openingDifference(db)));
  return rows.filter((r) => r.opening || r.debit || r.credit || r.closing);
}

/* ------------------------------ Balance sheet ------------------------------ */

export interface SheetGroup {
  name: string;
  total: Paise;
  lines: { id: number | null; name: string; amount: Paise; indent: number; heading?: boolean }[];
}
export interface BalanceSheet {
  to: ISODate;
  liabilities: SheetGroup[];
  assets: SheetGroup[];
  totalLiabilities: Paise;
  totalAssets: Paise;
  difference: Paise;
}

export function balanceSheet(db: Db, to: ISODate): BalanceSheet {
  const moved = movements(db, null, to);
  const rows = ledgerRows(db).filter((l) => !isNominal(l.grp))
    .map((l) => ({ ...l, balance: l.opening + net(moved, l.id) })).filter((l) => l.balance !== 0);

  const build = (root: GroupCode, sign: 1 | -1): SheetGroup | null => {
    const codes = (Object.keys(GROUPS) as GroupCode[]).filter((c) => rootGroup(c) === root);
    const lines: SheetGroup['lines'] = [];
    let total = 0;
    for (const code of codes) {
      const list = rows.filter((l) => l.grp === code);
      if (!list.length) continue;
      const groupTotal = sign * list.reduce((n, l) => n + l.balance, 0);
      total += groupTotal;
      if (code !== root) lines.push({ id: null, name: GROUPS[code].name, amount: groupTotal, indent: 1, heading: true });
      for (const l of list) lines.push({ id: l.id, name: l.name, amount: sign * l.balance, indent: code === root ? 1 : 2 });
    }
    return lines.length ? { name: GROUPS[root].name, total, lines } : null;
  };

  const liabilities = (['capital', 'loans', 'current_liabilities', 'suspense'] as GroupCode[]).map((c) => build(c, -1)).filter((g) => g !== null);
  const yearStart = fyRange(fyOf(to)).from;
  const earlier = earlierProfit(db, yearStart);
  const current = profitToDate(db, to) - earlier;
  const transferred = -rows.filter((l) => l.grp === 'profit_loss').reduce((n, l) => n + l.balance, 0);
  const profit: SheetGroup = { name: 'Profit & Loss A/c', total: earlier + current + transferred, lines: [] };
  if (earlier) profit.lines.push({ id: null, name: 'Earlier years', amount: earlier, indent: 1 });
  profit.lines.push({ id: null, name: `This year (FY ${fyOf(to)})`, amount: current, indent: 1 });
  if (transferred) profit.lines.push({ id: rows.find((l) => l.grp === 'profit_loss')?.id ?? null, name: 'Transfers', amount: transferred, indent: 1 });
  liabilities.push(profit);

  const assets = (['fixed_assets', 'investments', 'current_assets'] as GroupCode[]).map((c) => build(c, 1)).filter((g) => g !== null);
  const stock = stockValuesAt(db, [to])[0];
  if (stock) {
    let current2 = assets.find((g) => g.name === GROUPS.current_assets.name);
    if (!current2) { current2 = { name: GROUPS.current_assets.name, total: 0, lines: [] }; assets.push(current2); }
    current2.total += stock;
    current2.lines.unshift({ id: null, name: 'Closing stock', amount: stock, indent: 1 });
  }

  const difference = openingDifference(db);
  if (difference > 0) liabilities.push({ name: 'Difference in opening balances', total: difference, lines: [] });
  if (difference < 0) assets.push({ name: 'Difference in opening balances', total: -difference, lines: [] });
  const total = (groups: SheetGroup[]) => groups.reduce((n, g) => n + g.total, 0);
  return { to, liabilities, assets, totalLiabilities: total(liabilities), totalAssets: total(assets), difference };
}

/* ------------------------------ Month by month ------------------------------ */

export interface MonthFigures {
  key: string;
  invoices: number;
  billed: Paise;
  turnover: Paise;
  directIncome: Paise;
  purchases: Paise;
  directExpenses: Paise;
  indirectIncome: Paise;
  indirectExpenses: Paise;
  openingStock: Paise;
  closingStock: Paise;
  grossProfit: Paise;
  netProfit: Paise;
  moneyIn: Paise;
  moneyOut: Paise;
}

export function monthlyFigures(db: Db, fy: FY): MonthFigures[] {
  const months = fyMonths(fy);
  const { from, to } = fyRange(fy);
  const byGroup = new Map<string, Paise>();
  for (const r of db.all(`SELECT substr(p.date, 1, 7) AS month, l.grp, SUM(p.amount) AS amount FROM posted p JOIN ledgers l ON l.id = p.ledgerId
      WHERE p.date BETWEEN ? AND ? GROUP BY 1, 2`, from, to)) byGroup.set(`${r.month}|${r.grp}`, r.amount);
  // "Billed" is what customers were charged, including GST, less credit notes.
  const billed = new Map(db.all(`SELECT substr(date, 1, 7) AS month, SUM(CASE type WHEN 'invoice' THEN total ELSE -total END) AS billed, SUM(type = 'invoice') AS n
      FROM vouchers WHERE status = 'active' AND type IN ('invoice', 'credit_note') AND date BETWEEN ? AND ? GROUP BY 1`, from, to).map((r) => [r.month as string, r]));
  const cash = new Map(db.all(`
      SELECT month, SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END) AS moneyIn, SUM(CASE WHEN amount < 0 THEN -amount ELSE 0 END) AS moneyOut FROM (
        SELECT substr(p.date, 1, 7) AS month, SUM(p.amount) AS amount FROM posted p JOIN ledgers l ON l.id = p.ledgerId
        WHERE l.grp IN ('cash', 'bank', 'bank_od') AND p.date BETWEEN ? AND ? GROUP BY p.voucherId
      ) GROUP BY month`, from, to).map((r) => [r.month as string, r]));
  const stock = stockValuesAt(db, [addDays(from, -1), ...months.map((m) => m.to)]);

  return months.map((m, i) => {
    const g = (grp: GroupCode): Paise => byGroup.get(`${m.key}|${grp}`) ?? 0;
    const turnover = -g('sales') || 0;
    const directIncome = -g('direct_income') || 0;
    const indirectIncome = -g('indirect_income') || 0;
    const grossProfit = turnover + directIncome + stock[i + 1] - stock[i] - g('purchases') - g('direct_expenses');
    return {
      key: m.key, invoices: billed.get(m.key)?.n ?? 0, billed: billed.get(m.key)?.billed ?? 0, turnover, directIncome,
      purchases: g('purchases'), directExpenses: g('direct_expenses'), indirectIncome, indirectExpenses: g('indirect_expenses'),
      openingStock: stock[i], closingStock: stock[i + 1], grossProfit, netProfit: grossProfit + indirectIncome - g('indirect_expenses'),
      moneyIn: cash.get(m.key)?.moneyIn ?? 0, moneyOut: cash.get(m.key)?.moneyOut ?? 0,
    };
  });
}

/* ------------------------------ Receivables and payables ------------------------------ */

export interface OutstandingBill {
  id: number | null;
  type: VoucherType | 'opening';
  number: string;
  date: ISODate | null;
  dueDate: ISODate | null;
  total: Paise;
  balance: Paise;
  /** Days past the due date; zero or less means not due yet. */
  overdueDays: number;
}
export interface OutstandingParty {
  partyId: number;
  ledgerId: number;
  name: string;
  phone: string;
  bills: OutstandingBill[];
  billsTotal: Paise;
  /** Advances, refunds and journal entries not tied to a bill. Negative reduces what is due. */
  onAccount: Paise;
  net: Paise;
  buckets: [notDue: Paise, upTo30: Paise, upTo60: Paise, upTo90: Paise, over90: Paise];
}

/**
 * Open bills as of a date. The party's bills plus `onAccount` always equal the ledger
 * balance, so this ties back to the trial balance.
 */
export function outstanding(db: Db, side: 'receivable' | 'payable', asOf: ISODate = today()): OutstandingParty[] {
  const moved = movements(db, null, asOf);
  const billsOf = (types: string): Map<number, OutstandingBill[]> => {
    const map = new Map<number, OutstandingBill[]>();
    for (const r of db.all(`
      SELECT v.id, v.type, v.number, v.refNo, v.date, v.dueDate, v.total, v.partyId, v.total - COALESCE(
        (SELECT SUM(a.amount) FROM activeAllocations a WHERE a.againstId = v.id AND a.date <= :asOf), 0) AS balance
      FROM vouchers v WHERE v.status = 'active' AND v.partyId IS NOT NULL AND v.date <= :asOf AND ${types} ORDER BY v.date, v.id`, { asOf })) {
      if (r.balance <= 0) continue;
      const list = map.get(r.partyId) ?? [];
      list.push({
        id: r.id, type: r.type, number: r.type !== 'invoice' && r.refNo ? `${r.refNo} (${r.number})` : r.number,
        date: r.date, dueDate: r.dueDate, total: r.total, balance: r.balance, overdueDays: daysBetween(r.dueDate ?? r.date, asOf),
      });
      map.set(r.partyId, list);
    }
    return map;
  };
  const sales = billsOf("v.type = 'invoice'");
  const spends = billsOf("(v.type = 'purchase' OR (v.type = 'expense' AND v.accountId IS NULL))");
  const openingUsed = new Map<string, Paise>(db.all(`
    SELECT partyId, type IN ('receipt', 'credit_note') AS receivable, SUM(amount) AS used FROM activeAllocations
    WHERE againstId IS NULL AND date <= ? GROUP BY 1, 2`, asOf).map((r) => [`${r.partyId}|${r.receivable}`, r.used]));
  const booksFrom = getPrefs(db).booksFrom;

  const out: OutstandingParty[] = [];
  for (const p of db.all('SELECT p.id, p.ledgerId, p.phone, l.name, l.grp, l.opening FROM parties p JOIN ledgers l ON l.id = p.ledgerId ORDER BY l.name')) {
    const ledgerBalance: Paise = p.opening + net(moved, p.ledgerId);
    const openingBill = (kind: 'receivable' | 'payable'): OutstandingBill[] => {
      const size = kind === 'receivable' ? p.opening : -p.opening;
      const left = size > 0 ? size - (openingUsed.get(`${p.id}|${kind === 'receivable' ? 1 : 0}`) ?? 0) : 0;
      return left > 0 ? [{ id: null, type: 'opening', number: 'Opening balance', date: null, dueDate: null, total: size, balance: left, overdueDays: Math.max(1, daysBetween(booksFrom, asOf)) }] : [];
    };
    const receivable = [...openingBill('receivable'), ...(sales.get(p.id) ?? [])];
    const payable = [...openingBill('payable'), ...(spends.get(p.id) ?? [])];
    const total = (bills: OutstandingBill[]) => bills.reduce((n, b) => n + b.balance, 0);
    const bills = side === 'receivable' ? receivable : payable;
    const billsTotal = total(bills);
    // Amounts not tied to a bill are shown on the side the party belongs to, and never twice.
    const homeSide = p.grp === 'debtors' ? 'receivable' : 'payable';
    const loose = ledgerBalance - total(receivable) + total(payable);
    const onAccount = side !== homeSide ? 0 : side === 'receivable' ? loose : -loose || 0;
    if (!bills.length && !onAccount) continue;
    const buckets: OutstandingParty['buckets'] = [0, 0, 0, 0, 0];
    for (const b of bills) buckets[b.overdueDays <= 0 ? 0 : b.overdueDays <= 30 ? 1 : b.overdueDays <= 60 ? 2 : b.overdueDays <= 90 ? 3 : 4] += b.balance;
    out.push({ partyId: p.id, ledgerId: p.ledgerId, name: p.name, phone: p.phone, bills, billsTotal, onAccount, net: billsTotal + onAccount, buckets });
  }
  return out;
}

/* ------------------------------ Where money came from and went ------------------------------ */

export type FlowKind = 'Customers' | 'Suppliers' | 'Expenses' | 'GST and TDS' | 'Loans' | 'Capital and drawings' | 'Assets and deposits' | 'Other income' | 'Other';

function flowKind(grp: GroupCode): FlowKind {
  switch (grp) {
    case 'debtors': case 'sales': return 'Customers';
    case 'creditors': case 'purchases': return 'Suppliers';
    case 'direct_expenses': case 'indirect_expenses': return 'Expenses';
    case 'duties_taxes': return 'GST and TDS';
    case 'loans': case 'secured_loans': case 'unsecured_loans': return 'Loans';
    case 'capital': case 'reserves': case 'profit_loss': return 'Capital and drawings';
    case 'fixed_assets': case 'investments': case 'deposits': case 'loans_advances': return 'Assets and deposits';
    case 'direct_income': case 'indirect_income': return 'Other income';
    default: return 'Other';
  }
}

export interface FlowRow { kind: FlowKind; ledger: string; ledgerId: number; moneyIn: Paise; moneyOut: Paise }

/** Each movement of cash or bank money, put against the main account on its other side. */
export function moneyFlows(db: Db, from: ISODate, to: ISODate): FlowRow[] {
  const rows = db.all(`
    WITH cash AS (
      SELECT p.voucherId, SUM(p.amount) AS net FROM posted p JOIN ledgers l ON l.id = p.ledgerId
      WHERE l.grp IN ('cash', 'bank', 'bank_od') AND p.date BETWEEN ? AND ? GROUP BY p.voucherId HAVING SUM(p.amount) <> 0)
    SELECT c.voucherId, c.net, l.id AS ledgerId, l.name, l.grp, e.amount
    FROM cash c JOIN entries e ON e.voucherId = c.voucherId JOIN ledgers l ON l.id = e.ledgerId
    WHERE l.grp NOT IN ('cash', 'bank', 'bank_od')
    ORDER BY c.voucherId, (e.amount > 0) = (c.net > 0), ABS(e.amount) DESC`, from, to);
  const out = new Map<number, FlowRow>();
  let last = -1;
  for (const r of rows) {
    if (r.voucherId === last) continue; // only the main opposite account
    last = r.voucherId;
    const row = out.get(r.ledgerId) ?? { kind: flowKind(r.grp), ledger: r.name, ledgerId: r.ledgerId, moneyIn: 0, moneyOut: 0 };
    if (r.net > 0) row.moneyIn += r.net;
    else row.moneyOut -= r.net;
    out.set(r.ledgerId, row);
  }
  return [...out.values()];
}

/** Cash accounts that closed a day below zero. That cannot really happen, so auditors ask about it. */
export function cashBelowZero(db: Db, from: ISODate, to: ISODate): { id: number; name: string; first: ISODate; lowest: Paise }[] {
  const out: { id: number; name: string; first: ISODate; lowest: Paise }[] = [];
  for (const l of db.all("SELECT id, name, opening FROM ledgers WHERE grp = 'cash' ORDER BY name")) {
    // Everything before the period counts as part of its first day.
    const days = new Map<ISODate, Paise>([[from, l.opening]]);
    for (const d of db.all('SELECT date, SUM(amount) AS amount FROM posted WHERE ledgerId = ? AND date <= ? GROUP BY date ORDER BY date', l.id, to)) {
      const day = d.date < from ? from : d.date;
      days.set(day, (days.get(day) ?? 0) + d.amount);
    }
    let balance = 0;
    let first: ISODate | null = null;
    let lowest = 0;
    for (const [day, amount] of days) {
      balance += amount;
      if (balance < 0) first ??= day;
      lowest = Math.min(lowest, balance);
    }
    if (first) out.push({ id: l.id, name: l.name, first, lowest });
  }
  return out;
}

export function fundsBalanceAt(db: Db, date: ISODate): Paise {
  return db.value<number>(`
    SELECT COALESCE((SELECT SUM(opening) FROM ledgers WHERE grp IN ('cash', 'bank', 'bank_od')), 0)
      + COALESCE((SELECT SUM(p.amount) FROM posted p JOIN ledgers l ON l.id = p.ledgerId WHERE l.grp IN ('cash', 'bank', 'bank_od') AND p.date <= ?), 0)`, date);
}
