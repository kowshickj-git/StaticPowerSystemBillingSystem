import { GROUPS, rootGroup, type GroupCode } from '@shared/accounts';
import { addDays, describePeriod, formatDate, fyMonths, fyOf, fyRange, isISODate, monthInfo, type ISODate } from '@shared/dates';
import { posLabel } from '@shared/gst';
import type { Paise } from '@shared/money';
import { REPORT_BY_ID } from '@shared/reports';
import type { Report, ReportColumn, ReportParams, ReportRow, ReportSection, RowLink, VoucherType } from '@shared/types';
import { VOUCHERS, VOUCHER_TYPES } from '@shared/vouchers';
import { AppError, type Db } from '../db';
import { aboutSql } from '../schema';
import { listAudit } from './audit';
import {
  balanceSheet, fundsBalanceAt, ledgerRows, moneyFlows, monthlyFigures, movements, outstanding, profitAndLoss, trialBalance,
  type PlLine, type SheetGroup,
} from './books';
import { ewayReport } from './eway';
import { gstr1, gstr3b, inward, itcRegister, totals } from './gst';
import { getLedger, getParty } from './masters';
import { getPrefs } from './settings';
import { allStockMoves, stockPositions, type StockMove } from './stock';
import { numberGaps } from './vouchers';

const text = (key: string, label: string, width = 14): ReportColumn => ({ key, label, width });
const money = (key: string, label: string, width = 15): ReportColumn => ({ key, label, type: 'money', width });
const date = (key = 'date', label = 'Date'): ReportColumn => ({ key, label, type: 'date', width: 12 });
const sum = (rows: { amount: Paise }[]): Paise => rows.reduce((n, r) => n + r.amount, 0);
const pct = (part: number, whole: number): number | null => (whole ? Math.round((part / whole) * 1000) / 10 : null);
const typeLabel = (t: VoucherType): string => VOUCHERS[t].label;
const withTotal = (rows: ReportRow[], keys: string[], labelKey: string, label = 'Total'): ReportRow[] =>
  rows.length ? [...rows, totals(label, rows, keys, labelKey)] : rows;

/* ------------------------------ Two-sided statements ------------------------------ */

interface SideRow { label: string; inner?: Paise; amount?: Paise; strong?: boolean; link?: RowLink; indent?: number }

/** Puts two lists next to each other: Dr | Cr, or Liabilities | Assets. */
function twoSided(left: SideRow[], right: SideRow[], total?: { left: Paise; right: Paise; label?: string }): ReportRow[] {
  const rows: ReportRow[] = [];
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const row: ReportRow = { cells: {}, strong: [], links: {} };
    const put = (s: SideRow | undefined, k: string) => {
      if (!s) return;
      row.cells[k] = `${' '.repeat(s.indent ?? (s.strong ? 0 : 1))}${s.label}`;
      if (s.inner !== undefined) row.cells[`${k}Inner`] = s.inner;
      if (s.amount !== undefined) row.cells[`${k}Amount`] = s.amount;
      if (s.strong) row.strong!.push(k, `${k}Amount`);
      if (s.link) row.links![k] = s.link;
    };
    put(left[i], 'l');
    put(right[i], 'r');
    rows.push(row);
  }
  if (total) rows.push({ kind: 'total', cells: { l: total.label ?? 'Total', lAmount: total.left, r: total.label ?? 'Total', rAmount: total.right } });
  return rows;
}
const sideColumns = (left: string, right: string): ReportColumn[] => [
  text('l', left, 34), money('lInner', 'Amount', 14), money('lAmount', 'Total', 15), text('r', right, 34), money('rInner', 'Amount', 14), money('rAmount', 'Total', 15),
];

function profitLossReport(db: Db, from: ISODate, to: ISODate): ReportSection[] {
  const p = profitAndLoss(db, from, to);
  const ledgerLink = (l: PlLine): RowLink => ({ ledgerId: l.id });

  const rows: ReportRow[] = [];
  const head = (label: string, total: Paise) => rows.push({ kind: 'subtotal', cells: { name: label, total } });
  const lines = (list: PlLine[]) => list.forEach((l) => rows.push({ indent: 1, cells: { name: l.name, amount: l.amount }, link: ledgerLink(l) }));
  head('Sales (turnover)', p.turnover);
  lines(p.sales);
  if (p.directIncome.length) { head('Direct incomes', sum(p.directIncome)); lines(p.directIncome); }
  const cost = p.openingStock + sum(p.purchases) + sum(p.directExpenses) - p.closingStock;
  head('Cost of sales', cost);
  rows.push({ indent: 1, cells: { name: 'Opening stock', amount: p.openingStock }, link: { report: 'stock-summary' } });
  lines(p.purchases);
  lines(p.directExpenses);
  rows.push({ indent: 1, cells: { name: 'Less: closing stock', amount: -p.closingStock || 0 }, link: { report: 'stock-summary' } });
  rows.push({ kind: 'total', cells: { name: `Gross ${p.grossProfit < 0 ? 'loss' : 'profit'}${p.turnover ? ` (${pct(p.grossProfit, p.turnover)}% of sales)` : ''}`, total: p.grossProfit } });
  if (p.indirectIncome.length) { head('Indirect incomes', sum(p.indirectIncome)); lines(p.indirectIncome); }
  if (p.indirectExpenses.length) { head('Indirect expenses', sum(p.indirectExpenses)); lines(p.indirectExpenses); }
  rows.push({ kind: 'total', cells: { name: `Net ${p.netProfit < 0 ? 'loss' : 'profit'}${p.turnover ? ` (${pct(p.netProfit, p.turnover)}% of sales)` : ''}`, total: p.netProfit } });

  const group = (label: string, list: PlLine[]): SideRow[] =>
    list.length ? [{ label, amount: sum(list), strong: true }, ...list.map((l) => ({ label: l.name, inner: l.amount, link: ledgerLink(l) }))] : [];
  const gross = p.grossProfit;
  const net = p.netProfit;
  const tradingLeft: SideRow[] = [
    { label: 'Opening stock', amount: p.openingStock, strong: true }, ...group('Purchase accounts', p.purchases), ...group('Direct expenses', p.directExpenses),
    ...(gross >= 0 ? [{ label: 'Gross profit c/d', amount: gross, strong: true }] : []),
  ];
  const tradingRight: SideRow[] = [
    ...group('Sales accounts', p.sales), ...group('Direct incomes', p.directIncome), { label: 'Closing stock', amount: p.closingStock, strong: true },
    ...(gross < 0 ? [{ label: 'Gross loss c/d', amount: -gross, strong: true }] : []),
  ];
  const side = (list: SideRow[]) => list.reduce((n, r) => n + (r.amount ?? 0), 0);
  const plLeft: SideRow[] = [
    ...(gross < 0 ? [{ label: 'Gross loss b/d', amount: -gross, strong: true }] : []), ...group('Indirect expenses', p.indirectExpenses),
    ...(net >= 0 ? [{ label: 'Net profit', amount: net, strong: true }] : []),
  ];
  const plRight: SideRow[] = [
    ...(gross >= 0 ? [{ label: 'Gross profit b/d', amount: gross, strong: true }] : []), ...group('Indirect incomes', p.indirectIncome),
    ...(net < 0 ? [{ label: 'Net loss', amount: -net, strong: true }] : []),
  ];

  const notes: string[] = [];
  const prefs = getPrefs(db);
  if (prefs.stockMode === 'auto') {
    const negative = [...stockPositions(db, to).values()].filter((s) => s.qty < 0).length;
    if (p.turnover > 0 && !p.purchases.length && !p.openingStock && !p.closingStock) notes.push('No purchases or stock are entered for this period, so gross profit is the same as sales. Enter your purchase bills and opening stock to see the real profit.');
    if (negative) notes.push(`${negative} item(s) were sold without a purchase entry, so gross profit may look higher than it really is. Enter the purchase bills or opening stock to correct it.`);
  } else notes.push('Closing stock uses the values typed in Items & Stock > Stock value.');
  return [
    {
      id: 'statement', title: 'Profit & Loss', notes,
      figures: [{ label: 'Turnover', value: p.turnover }, { label: 'Gross profit', value: gross }, { label: 'Net profit', value: net }],
      columns: [text('name', 'Particulars', 50), money('amount', 'Amount', 18), money('total', 'Total', 18)], rows,
    },
    {
      id: 't-format', title: 'Trading and P&L (T format)', landscape: true, columns: sideColumns('Debit', 'Credit'),
      rows: [
        ...twoSided(tradingLeft, tradingRight, { left: side(tradingLeft), right: side(tradingRight) }),
        ...twoSided(plLeft, plRight, { left: side(plLeft), right: side(plRight) }),
      ],
    },
  ];
}

function balanceSheetReport(db: Db, to: ISODate): ReportSection[] {
  const b = balanceSheet(db, to);
  const list = (groups: SheetGroup[]): SideRow[] => groups.flatMap((g) => [
    { label: g.name, amount: g.total, strong: true } as SideRow,
    ...g.lines.map((l) => ({ label: l.heading ? `${l.name}:` : l.name, inner: l.heading ? undefined : l.amount, indent: l.indent, link: l.id ? { ledgerId: l.id } : undefined })),
  ]);
  return [{
    id: 'balance-sheet', title: 'Balance Sheet', landscape: true, columns: sideColumns('Liabilities', 'Assets'),
    rows: twoSided(list(b.liabilities), list(b.assets), { left: b.totalLiabilities, right: b.totalAssets }),
    notes: b.difference
      ? ['The opening balances do not agree, so the difference is shown separately. It goes away once all opening balances (bank, cash, capital, customers, suppliers, stock) are entered.'] : [],
  }];
}

/* ------------------------------ Accounts ------------------------------ */

const GROUP_ORDER: GroupCode[] = ['capital', 'loans', 'current_liabilities', 'profit_loss', 'suspense', 'fixed_assets', 'investments', 'current_assets',
  'sales', 'direct_income', 'purchases', 'direct_expenses', 'indirect_income', 'indirect_expenses'];

function trialBalanceReport(db: Db, from: ISODate, to: ISODate): ReportSection[] {
  const data = trialBalance(db, from, to);
  const dr = (n: Paise) => (n > 0 ? n : null);
  const cr = (n: Paise) => (n < 0 ? -n : null);
  const cells = (name: string, x: { opening: Paise; debit: Paise; credit: Paise; closing: Paise }) => ({
    name, openingDr: dr(x.opening), openingCr: cr(x.opening), debit: x.debit || null, credit: x.credit || null, closingDr: dr(x.closing), closingCr: cr(x.closing),
  });
  const keys = ['openingDr', 'openingCr', 'debit', 'credit', 'closingDr', 'closingCr'];
  const rows: ReportRow[] = [];
  const groups: ReportRow[] = [];
  for (const root of [...GROUP_ORDER, null]) {
    const list = data.filter((r) => (r.grp ? rootGroup(r.grp) === root : root === null));
    if (!list.length) continue;
    rows.push({ kind: 'heading', cells: { name: root ? GROUPS[root].name : 'Stock, profit and differences' } });
    for (const r of list) rows.push({ indent: 1, cells: cells(r.name, r), link: r.id ? { ledgerId: r.id } : undefined });
    const add = (k: 'opening' | 'debit' | 'credit' | 'closing') => list.reduce((n, r) => n + r[k], 0);
    if (root) groups.push({ cells: cells(GROUPS[root].name, { opening: add('opening'), debit: add('debit'), credit: add('credit'), closing: add('closing') }) });
    // Opening stock and the opening difference can cancel out, so each keeps its own row.
    else for (const r of list) groups.push({ cells: cells(r.name, r) });
  }
  const columns: ReportColumn[] = [
    text('name', 'Particulars', 36), money('openingDr', 'Opening Dr'), money('openingCr', 'Opening Cr'), money('debit', 'Debit'), money('credit', 'Credit'),
    money('closingDr', 'Closing Dr'), money('closingCr', 'Closing Cr'),
  ];
  return [
    { id: 'ledgers', title: 'Trial Balance', landscape: true, columns, rows: withTotal(rows, keys, 'name') },
    { id: 'groups', title: 'By group', landscape: true, columns, rows: withTotal(groups, keys, 'name') },
  ];
}

function ledgerSection(db: Db, ledgerId: number, from: ISODate, to: ISODate): ReportSection {
  const ledger = getLedger(db, ledgerId);
  const nominal = GROUPS[ledger.grp].statement !== 'bs';
  // Income and expense accounts start every year from zero.
  const yearStart = fyRange(fyOf(from)).from;
  const before = addDays(from, -1);
  const booksFrom = getPrefs(db).booksFrom;
  const openingCounts = !nominal || (booksFrom > yearStart && fyOf(booksFrom) === fyOf(yearStart));
  const earlier = movements(db, nominal ? yearStart : null, before).get(ledgerId) ?? { debit: 0, credit: 0 };
  let balance = (openingCounts ? ledger.opening : 0) + earlier.debit - earlier.credit;
  const opening = balance;
  let debit = 0;
  let credit = 0;
  const rows: ReportRow[] = [{ kind: 'muted', cells: { date: from, name: 'Opening balance', balance: opening } }];
  for (const e of db.all(`
    SELECT p.*, COALESCE((SELECT l2.name FROM entries e2 JOIN ledgers l2 ON l2.id = e2.ledgerId
        WHERE e2.voucherId = p.voucherId AND e2.ledgerId <> p.ledgerId AND (e2.amount > 0) <> (p.amount > 0) ORDER BY ABS(e2.amount) DESC LIMIT 1), p.partyName) AS other
    FROM posted p WHERE p.ledgerId = ? AND p.date BETWEEN ? AND ? ORDER BY p.date, p.voucherId, p.id`, ledgerId, from, to)) {
    balance += e.amount;
    debit += Math.max(0, e.amount);
    credit += Math.max(0, -e.amount);
    const details = [e.refNo && `Ref ${e.refNo}`, e.mode, e.note || e.narration].filter(Boolean).join(', ');
    rows.push({
      link: { voucherId: e.voucherId },
      cells: { date: e.date, name: e.other, type: typeLabel(e.type), number: e.number, details, debit: e.amount > 0 ? e.amount : null, credit: e.amount < 0 ? -e.amount : null, balance },
    });
  }
  rows.push({ kind: 'total', cells: { name: 'Closing balance', debit, credit, balance } });
  return {
    id: `ledger-${ledgerId}`, title: ledger.name, landscape: true,
    figures: [{ label: 'Opening', value: opening }, { label: 'Debits', value: debit }, { label: 'Credits', value: credit }, { label: 'Closing', value: balance }],
    columns: [date(), text('name', 'Particulars', 30), text('type', 'Type', 15), text('number', 'No.', 16), text('details', 'Details', 28), money('debit', 'Debit'), money('credit', 'Credit'), { key: 'balance', label: 'Balance', type: 'balance', width: 18 }],
    rows,
  };
}

function dayBook(db: Db, from: ISODate, to: ISODate): ReportSection[] {
  const list = db.all(`SELECT v.*, ${aboutSql('v')} AS about FROM vouchers v WHERE status = 'active' AND date BETWEEN ? AND ?
    AND type IN (${VOUCHER_TYPES.filter((t) => VOUCHERS[t].posts).map((t) => `'${t}'`).join(',')}) ORDER BY date, id`, from, to);
  const rows: ReportRow[] = list.map((v) => ({
    link: { voucherId: v.id },
    cells: { date: v.date, name: v.about, type: typeLabel(v.type), number: v.number, details: [v.refNo && `Ref ${v.refNo}`, v.narration].filter(Boolean).join(', '), amount: v.total },
  }));
  const byType = VOUCHER_TYPES.filter((t) => VOUCHERS[t].posts).map((t) => {
    const of = list.filter((v) => v.type === t);
    return { cells: { type: VOUCHERS[t].plural, count: of.length, amount: of.reduce((n, v) => n + v.total, 0) } } as ReportRow;
  }).filter((r) => r.cells.count);
  return [
    { id: 'day-book', title: 'Day Book', columns: [date(), text('name', 'Particulars', 34), text('type', 'Type', 16), text('number', 'No.', 16), text('details', 'Details', 34), money('amount', 'Amount')], rows },
    { id: 'by-type', title: 'By type', columns: [text('type', 'Type', 24), { key: 'count', label: 'Entries', type: 'int', width: 10 }, money('amount', 'Amount', 18)], rows: byType },
  ];
}

function entriesReport(db: Db, from: ISODate, to: ISODate): ReportSection[] {
  const rows: ReportRow[] = db.all(`
    SELECT p.*, l.name AS ledger, l.grp FROM posted p JOIN ledgers l ON l.id = p.ledgerId WHERE p.date BETWEEN ? AND ? ORDER BY p.date, p.voucherId, p.amount < 0, p.id`, from, to)
    .map((e) => ({
      link: { voucherId: e.voucherId },
      cells: {
        date: e.date, type: typeLabel(e.type), number: e.number, name: e.about, ledger: e.ledger, group: GROUPS[e.grp as GroupCode].name,
        debit: e.amount > 0 ? e.amount : null, credit: e.amount < 0 ? -e.amount : null, details: e.note || e.narration,
      },
    }));
  return [{
    id: 'entries', title: 'All Accounting Entries', landscape: true,
    columns: [date(), text('type', 'Type', 15), text('number', 'No.', 15), text('name', 'Name', 26), text('ledger', 'Ledger', 26), text('group', 'Group', 20), money('debit', 'Debit'), money('credit', 'Credit'), text('details', 'Narration', 26)],
    rows: withTotal(rows, ['debit', 'credit'], 'ledger'),
  }];
}

function moneyFlowReport(db: Db, from: ISODate, to: ISODate): ReportSection[] {
  const flows = moneyFlows(db, from, to);
  const opening = fundsBalanceAt(db, addDays(from, -1));
  const closing = fundsBalanceAt(db, to);
  const kinds = [...new Set(flows.map((f) => f.kind))];
  const part = (k: 'moneyIn' | 'moneyOut'): ReportRow[] =>
    kinds.map((kind) => ({ indent: 1, cells: { name: kind, amount: flows.filter((f) => f.kind === kind).reduce((n, f) => n + f[k], 0) } }) as ReportRow)
      .filter((r) => r.cells.amount).sort((a, b) => Number(b.cells.amount) - Number(a.cells.amount));
  const totalIn = flows.reduce((n, f) => n + f.moneyIn, 0);
  const totalOut = flows.reduce((n, f) => n + f.moneyOut, 0);
  return [
    {
      id: 'summary', title: 'Fund Flow',
      figures: [{ label: 'Money in', value: totalIn }, { label: 'Money out', value: totalOut }, { label: 'Change', value: totalIn - totalOut }],
      notes: ['Transfers between your own accounts are left out.'],
      columns: [text('name', 'Particulars', 44), money('amount', 'Amount', 20)],
      rows: [
        { kind: 'subtotal', cells: { name: `Cash and bank on ${formatDate(from)}`, amount: opening } },
        { kind: 'heading', cells: { name: 'Money in' } }, ...part('moneyIn'), { kind: 'subtotal', cells: { name: 'Total money in', amount: totalIn } },
        { kind: 'heading', cells: { name: 'Money out' } }, ...part('moneyOut'), { kind: 'subtotal', cells: { name: 'Total money out', amount: totalOut } },
        { kind: 'total', cells: { name: `Cash and bank on ${formatDate(to)}`, amount: closing } },
      ],
    },
    {
      id: 'details', title: 'By account',
      columns: [text('kind', 'Kind', 22), text('name', 'Account', 36), money('moneyIn', 'Money in'), money('moneyOut', 'Money out')],
      rows: withTotal([...flows].sort((a, b) => a.kind.localeCompare(b.kind) || b.moneyIn + b.moneyOut - a.moneyIn - a.moneyOut)
        .map((f) => ({ link: { ledgerId: f.ledgerId }, cells: { kind: f.kind, name: f.ledger, moneyIn: f.moneyIn || null, moneyOut: f.moneyOut || null } })), ['moneyIn', 'moneyOut'], 'kind'),
    },
  ];
}

/* ------------------------------ Sales and purchases ------------------------------ */

const gstKeys = ['taxable', 'cgst', 'sgst', 'igst', 'roundOff', 'total'];
const gstColumns = (): ReportColumn[] => [money('taxable', 'Taxable'), money('cgst', 'CGST', 12), money('sgst', 'SGST', 12), money('igst', 'IGST', 12), money('roundOff', 'Round off', 10), money('total', 'Total')];

function salesRegister(db: Db, from: ISODate, to: ISODate): ReportSection[] {
  const list = db.all(`SELECT v.*, o.number AS against FROM vouchers v LEFT JOIN vouchers o ON o.id = v.againstId
    WHERE v.type IN ('invoice', 'credit_note') AND v.date BETWEEN ? AND ? ORDER BY v.date, v.seq, v.id`, from, to);
  const rowsOf = (type: VoucherType): ReportRow[] => list.filter((v) => v.type === type).map((v) => {
    const on = v.status === 'active';
    return {
      link: { voucherId: v.id }, kind: on ? 'row' : 'muted',
      cells: {
        date: v.date, number: v.number, name: v.partyName, gstin: v.gstin, pos: posLabel(v.pos), ...(type === 'credit_note' ? { against: v.against ?? '' } : {}),
        taxable: on ? v.taxable : 0, cgst: on ? v.cgst : 0, sgst: on ? v.sgst : 0, igst: on ? v.igst : 0, roundOff: on ? v.roundOff : 0, total: on ? v.total : 0,
        status: on ? '' : 'Cancelled',
      },
    };
  });
  const base = [date(), text('number', 'Number', 16), text('name', 'Customer', 28), text('gstin', 'GSTIN', 18), text('pos', 'Place of supply', 16)];
  const active = list.filter((v) => v.status === 'active');
  const signed = (k: string) => active.reduce((n, v) => n + (v.type === 'invoice' ? 1 : -1) * v[k], 0);
  const rates: ReportRow[] = db.all(`
    SELECT CASE WHEN v.taxMode = 'none' THEN 0 ELSE vi.gstRate END AS rate, SUM(s.sign * vi.taxable) AS taxable, SUM(s.sign * vi.cgst) AS cgst, SUM(s.sign * vi.sgst) AS sgst, SUM(s.sign * vi.igst) AS igst
    FROM vouchers v JOIN voucherItems vi ON vi.voucherId = v.id JOIN (SELECT 'invoice' AS type, 1 AS sign UNION ALL SELECT 'credit_note', -1) s ON s.type = v.type
    WHERE v.status = 'active' AND v.date BETWEEN ? AND ? GROUP BY 1 ORDER BY 1`, from, to)
    .map((r) => ({ cells: { rate: r.rate, taxable: r.taxable, cgst: r.cgst, sgst: r.sgst, igst: r.igst, tax: r.cgst + r.sgst + r.igst } }));
  return [
    {
      id: 'invoices', title: 'Invoices', landscape: true, columns: [...base, ...gstColumns(), text('status', 'Status', 10)], rows: withTotal(rowsOf('invoice'), gstKeys, 'number'),
      figures: [
        { label: 'Invoices', value: 0, plain: String(active.filter((v) => v.type === 'invoice').length) }, { label: 'Turnover (before GST)', value: signed('taxable') },
        { label: 'GST', value: signed('cgst') + signed('sgst') + signed('igst') }, { label: 'Billed (with GST)', value: signed('total') },
      ],
      notes: list.some((v) => v.type === 'credit_note') ? ['The figures above are after credit notes.'] : [],
    },
    { id: 'credit-notes', title: 'Credit notes', landscape: true, columns: [...base, text('against', 'Against', 16), ...gstColumns(), text('status', 'Status', 10)], rows: withTotal(rowsOf('credit_note'), gstKeys, 'number') },
    {
      id: 'by-rate', title: 'By GST rate', notes: ['After credit notes.'],
      columns: [{ key: 'rate', label: 'GST rate', type: 'pct', width: 12 }, money('taxable', 'Taxable'), money('cgst', 'CGST'), money('sgst', 'SGST'), money('igst', 'IGST'), money('tax', 'Total GST')],
      rows: rates.length ? [...rates, { ...totals('', rates, ['taxable', 'cgst', 'sgst', 'igst', 'tax'], 'x') }] : [],
    },
  ];
}

function purchaseRegister(db: Db, from: ISODate, to: ISODate): ReportSection[] {
  const heads = new Map<number, string>(db.all(`SELECT vi.voucherId AS id, GROUP_CONCAT(DISTINCT l.name) AS heads FROM voucherItems vi JOIN ledgers l ON l.id = vi.ledgerId GROUP BY vi.voucherId`)
    .map((r) => [r.id, String(r.heads).split(',').join(', ')]));
  const list = inward(db, from, to);
  const make = (type: VoucherType): ReportRow[] => withTotal(list.filter((v) => v.type === type).map((v) => ({
    link: { voucherId: v.id },
    cells: {
      date: v.date, number: v.number, name: v.name, gstin: v.gstin, refNo: v.refNo, refDate: v.refDate, head: heads.get(v.id) ?? '',
      taxable: v.taxable, cgst: v.cgst, sgst: v.sgst, igst: v.igst, roundOff: (v as unknown as { roundOff: number }).roundOff, total: v.total,
      itc: v.cgst + v.sgst + v.igst === 0 ? '' : v.reverseCharge ? (v.itc ? 'RCM, claimed' : 'RCM') : v.itc ? 'Claimed' : 'No',
    },
  })), gstKeys, 'number');
  const columns = [date(), text('number', 'Entry no.', 15), text('name', 'Supplier', 26), text('gstin', 'GSTIN', 18), text('refNo', 'Bill no.', 15), date('refDate', 'Bill date'), text('head', 'Booked under', 20), ...gstColumns(), text('itc', 'GST credit', 11)];
  const bought = list.filter((v) => v.type !== 'expense');
  return [
    {
      id: 'purchases', title: 'Purchase bills', landscape: true, columns, rows: make('purchase'),
      figures: [{ label: 'Purchases after returns (before GST)', value: bought.reduce((n, v) => n + v.sign * v.taxable, 0) }, { label: 'Total with GST', value: bought.reduce((n, v) => n + v.sign * v.total, 0) }],
    },
    { id: 'debit-notes', title: 'Debit notes', landscape: true, columns, rows: make('debit_note') },
  ];
}

function expenseRegister(db: Db, from: ISODate, to: ISODate): ReportSection[] {
  const spend = db.all(`
    SELECT l.id, l.name, l.grp, substr(p.date, 1, 7) AS month, SUM(p.amount) AS amount FROM posted p JOIN ledgers l ON l.id = p.ledgerId
    WHERE l.grp IN ('direct_expenses', 'indirect_expenses') AND p.date BETWEEN ? AND ? GROUP BY l.id, 4 ORDER BY l.grp, l.name`, from, to);
  const months = [...new Set(spend.map((r) => r.month as string))].sort();
  const heads = new Map<number, ReportRow>();
  for (const r of spend) {
    const row: ReportRow = heads.get(r.id) ?? { link: { ledgerId: r.id }, cells: { name: r.name, group: GROUPS[r.grp as GroupCode].name, total: 0 } };
    row.cells[r.month] = r.amount;
    row.cells.total = (row.cells.total as number) + r.amount;
    heads.set(r.id, row);
  }
  const byHead = [...heads.values()];
  const matrix = months.length <= 12 ? months : [];
  const lines: ReportRow[] = db.all(`
    SELECT v.id, v.date, v.number, v.partyName, v.refNo, v.mode, vi.name, l.name AS head, vi.taxable, vi.cgst + vi.sgst + vi.igst AS tax, v.reverseCharge, a.name AS account
    FROM vouchers v JOIN voucherItems vi ON vi.voucherId = v.id LEFT JOIN ledgers l ON l.id = vi.ledgerId LEFT JOIN ledgers a ON a.id = v.accountId
    WHERE v.status = 'active' AND v.type = 'expense' AND v.date BETWEEN ? AND ? ORDER BY v.date, v.id, vi.position`, from, to).map((r) => ({
    link: { voucherId: r.id },
    cells: {
      date: r.date, number: r.number, head: r.head, name: r.name === r.head ? '' : r.name, paidTo: r.partyName, refNo: r.refNo, account: r.account ?? 'On credit',
      taxable: r.taxable, tax: r.tax || null, total: r.taxable + (r.reverseCharge ? 0 : r.tax),
    },
  }));
  return [
    {
      id: 'by-head', title: 'By head', landscape: matrix.length > 3,
      figures: [{ label: 'Total expenses', value: byHead.reduce((n, r) => n + (r.cells.total as number), 0) }],
      notes: ['Includes expenses entered through purchase bills, payments and journal entries.'],
      columns: [text('name', 'Expense head', 30), text('group', 'Type', 18), ...matrix.map((m) => money(m, monthInfo(m).label, 13)), money('total', 'Total')],
      rows: withTotal(byHead, [...matrix, 'total'], 'name'),
    },
    {
      id: 'entries', title: 'Expense entries', landscape: true,
      columns: [date(), text('number', 'No.', 14), text('head', 'Head', 22), text('name', 'Description', 22), text('paidTo', 'Paid to', 20), text('refNo', 'Bill no.', 13), text('account', 'Paid from', 14), money('taxable', 'Amount'), money('tax', 'GST', 11), money('total', 'Total')],
      rows: withTotal(lines, ['taxable', 'tax', 'total'], 'number'),
    },
  ];
}

function monthlySummary(db: Db, to: ISODate): ReportSection[] {
  const fy = fyOf(to);
  const months = monthlyFigures(db, fy);
  const { from, to: end } = fyRange(fy);
  const year = profitAndLoss(db, from, end);
  const rows: ReportRow[] = months.map((m, i) => ({
    cells: {
      month: fyMonths(fy)[i].label, invoices: m.invoices, billed: m.billed, turnover: m.turnover, purchases: m.purchases, direct: m.directExpenses,
      stock: m.closingStock - m.openingStock, gross: m.grossProfit, grossPct: pct(m.grossProfit, m.turnover), indirect: m.indirectExpenses, net: m.netProfit,
    },
  }));
  const broughtIn = year.turnover - months.reduce((n, m) => n + m.turnover, 0);
  if (broughtIn || year.netProfit !== months.reduce((n, m) => n + m.netProfit, 0)) {
    rows.unshift({ kind: 'muted', cells: { month: 'Opening figures', turnover: broughtIn, gross: year.grossProfit - months.reduce((n, m) => n + m.grossProfit, 0), net: year.netProfit - months.reduce((n, m) => n + m.netProfit, 0) } });
  }
  const total = totals('Year', rows, ['invoices', 'billed', 'turnover', 'purchases', 'direct', 'stock', 'gross', 'indirect', 'net'], 'month');
  total.cells.grossPct = pct(total.cells.gross as number, total.cells.turnover as number);
  return [{
    id: 'monthly', title: `Monthly Summary, FY ${fy}`, landscape: true,
    figures: [{ label: 'Turnover', value: year.turnover }, { label: 'Gross profit', value: year.grossProfit }, { label: 'Net profit', value: year.netProfit }],
    notes: ['"Billed" includes GST. Turnover is before GST. Both are after credit notes.', 'Gross profit = turnover + direct income - purchases - direct expenses + change in stock.'],
    columns: [
      text('month', 'Month', 14), { key: 'invoices', label: 'Invoices', type: 'int', width: 9 }, money('billed', 'Billed'), money('turnover', 'Turnover'), money('purchases', 'Purchases'),
      money('direct', 'Direct expenses', 14), money('stock', 'Change in stock', 14), money('gross', 'Gross profit'), { key: 'grossPct', label: 'Gross %', type: 'pct', width: 9 },
      money('indirect', 'Other expenses', 14), money('net', 'Net profit'),
    ],
    rows: [...rows, total],
  }];
}

function customerSales(db: Db, from: ISODate, to: ISODate): ReportSection[] {
  const list = db.all(`
    SELECT v.partyId, l.name, p.gstin, SUM(v.type = 'invoice') AS invoices,
      SUM(CASE v.type WHEN 'invoice' THEN v.taxable ELSE -v.taxable END) AS taxable, SUM(CASE v.type WHEN 'invoice' THEN v.total ELSE -v.total END) AS total
    FROM vouchers v JOIN parties p ON p.id = v.partyId JOIN ledgers l ON l.id = p.ledgerId
    WHERE v.status = 'active' AND v.type IN ('invoice', 'credit_note') AND v.date BETWEEN ? AND ? GROUP BY v.partyId ORDER BY taxable DESC`, from, to);
  const all = list.reduce((n, r) => n + r.taxable, 0);
  const rows: ReportRow[] = list.map((r) => ({ link: { partyId: r.partyId }, cells: { name: r.name, gstin: r.gstin, invoices: r.invoices, taxable: r.taxable, tax: r.total - r.taxable, total: r.total, share: pct(r.taxable, all) } }));
  return [{
    id: 'customers', title: 'Sales by Customer', notes: ['After credit notes. GST includes round-off.'],
    columns: [text('name', 'Customer', 34), text('gstin', 'GSTIN', 18), { key: 'invoices', label: 'Invoices', type: 'int', width: 9 }, money('taxable', 'Before GST'), money('tax', 'GST', 13), money('total', 'With GST'), { key: 'share', label: 'Share', type: 'pct', width: 8 }],
    rows: withTotal(rows, ['invoices', 'taxable', 'tax', 'total'], 'name'),
  }];
}

function itemSales(db: Db, from: ISODate, to: ISODate): ReportSection[] {
  const costs = new Map<number, Paise>();
  const tracked = new Set<number>(db.all('SELECT id FROM items WHERE trackStock = 1').map((r) => r.id));
  for (const m of allStockMoves(db, to)) {
    if (m.date < from) continue;
    if (m.type === 'invoice') costs.set(m.itemId, (costs.get(m.itemId) ?? 0) + m.cost);
    if (m.type === 'credit_note') costs.set(m.itemId, (costs.get(m.itemId) ?? 0) - m.cost);
  }
  const list = db.all(`
    SELECT vi.itemId, COALESCE(i.name, vi.name) AS name, MAX(vi.hsn) AS hsn, MAX(vi.unit) AS unit,
      SUM(CASE v.type WHEN 'invoice' THEN vi.qty ELSE -vi.qty END) AS qty, SUM(CASE v.type WHEN 'invoice' THEN vi.taxable ELSE -vi.taxable END) AS taxable
    FROM vouchers v JOIN voucherItems vi ON vi.voucherId = v.id LEFT JOIN items i ON i.id = vi.itemId
    WHERE v.status = 'active' AND v.type IN ('invoice', 'credit_note') AND v.date BETWEEN ? AND ?
    GROUP BY COALESCE('#' || vi.itemId, lower(vi.name)) ORDER BY taxable DESC`, from, to);
  const rows: ReportRow[] = list.map((r) => {
    const cost = r.itemId && tracked.has(r.itemId) ? costs.get(r.itemId) ?? 0 : null;
    return {
      link: r.itemId ? { itemId: r.itemId } : undefined,
      cells: {
        name: r.name, hsn: r.hsn, qty: Math.round(r.qty * 1000) / 1000, unit: r.unit, taxable: r.taxable, cost,
        margin: cost === null ? null : r.taxable - cost, marginPct: cost === null ? null : pct(r.taxable - cost, r.taxable),
      },
    };
  });
  return [{
    id: 'items', title: 'Sales & Profit by Item', notes: ['Cost uses the average purchase cost of stock-tracked items. Items that are not stock-tracked show no cost.'],
    columns: [text('name', 'Item', 36), text('hsn', 'HSN/SAC', 10), { key: 'qty', label: 'Quantity', type: 'qty', width: 10 }, text('unit', 'Unit', 8), money('taxable', 'Sales before GST'), money('cost', 'Cost'), money('margin', 'Margin'), { key: 'marginPct', label: 'Margin %', type: 'pct', width: 9 }],
    rows: withTotal(rows, ['taxable', 'cost', 'margin'], 'name'),
  }];
}

/* ------------------------------ Money due ------------------------------ */

function outstandingReport(db: Db, side: 'receivable' | 'payable', asOf: ISODate): ReportSection[] {
  const list = outstanding(db, side, asOf);
  const who = side === 'receivable' ? 'Customer' : 'Supplier';
  const buckets = ['b0', 'b1', 'b2', 'b3', 'b4'];
  const rows: ReportRow[] = [...list].sort((a, b) => b.net - a.net).map((p) => ({
    link: { partyId: p.partyId },
    cells: { name: p.name, phone: p.phone, ...Object.fromEntries(buckets.map((k, i) => [k, p.buckets[i] || null])), bills: p.billsTotal, onAccount: p.onAccount || null, net: p.net },
  }));
  const bills: ReportRow[] = list.flatMap((p) => p.bills.map((b) => ({
    link: b.id ? { voucherId: b.id } : { partyId: p.partyId },
    cells: { name: p.name, number: b.number, date: b.date, dueDate: b.dueDate, days: b.overdueDays > 0 ? b.overdueDays : null, total: b.total, balance: b.balance },
  })));
  const overdue = list.reduce((n, p) => n + p.buckets[1] + p.buckets[2] + p.buckets[3] + p.buckets[4], 0);
  return [
    {
      id: 'summary', title: side === 'receivable' ? 'Receivables' : 'Payables', landscape: true,
      figures: [{ label: side === 'receivable' ? 'You will receive' : 'You need to pay', value: list.reduce((n, p) => n + p.net, 0) }, { label: 'Overdue bills', value: overdue }],
      notes: ['"Not tied to a bill" covers advances, refunds and journal entries. Open bills plus this column always equal the ledger balance.'],
      columns: [
        text('name', who, 30), text('phone', 'Phone', 15), money('b0', 'Not due yet', 13), money('b1', '1-30 days late', 13), money('b2', '31-60 days', 13), money('b3', '61-90 days', 13),
        money('b4', 'Over 90 days', 13), money('bills', 'Open bills'), money('onAccount', 'Not tied to a bill', 14), money('net', 'Net balance'),
      ],
      rows: withTotal(rows, [...buckets, 'bills', 'onAccount', 'net'], 'name'),
    },
    {
      id: 'bills', title: 'Bill by bill',
      columns: [text('name', who, 30), text('number', 'Bill', 22), date('date', 'Bill date'), date('dueDate', 'Due date'), { key: 'days', label: 'Days late', type: 'int', width: 9 }, money('total', 'Bill amount'), money('balance', 'Balance')],
      rows: withTotal(bills, ['balance'], 'name'),
    },
  ];
}

function statementReport(db: Db, partyId: number, from: ISODate, to: ISODate): ReportSection[] {
  const party = getParty(db, partyId);
  const ledger = ledgerSection(db, party.ledgerId, from, to);
  ledger.title = `Statement: ${party.name}`;
  ledger.id = 'statement';
  const side = party.kind === 'supplier' ? 'payable' : 'receivable';
  const open = outstanding(db, side, to).find((p) => p.partyId === partyId);
  const rows: ReportRow[] = (open?.bills ?? []).map((b) => ({
    link: b.id ? { voucherId: b.id } : undefined,
    cells: { number: b.number, date: b.date, dueDate: b.dueDate, days: b.overdueDays > 0 ? b.overdueDays : null, total: b.total, balance: b.balance },
  }));
  return [ledger, {
    id: 'open-bills', title: 'Unpaid bills',
    columns: [text('number', 'Bill', 24), date('date', 'Bill date'), date('dueDate', 'Due date'), { key: 'days', label: 'Days late', type: 'int', width: 9 }, money('total', 'Bill amount'), money('balance', 'Balance')],
    rows: withTotal(rows, ['balance'], 'number'),
    notes: open?.onAccount ? [`Not tied to a bill: ${(open.onAccount / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`] : [],
  }];
}

function tdsRegister(db: Db, from: ISODate, to: ISODate): ReportSection[] {
  const make = (type: VoucherType): ReportRow[] => withTotal(db.all(`
    SELECT v.*, p.gstin AS pGstin, p.pan AS pPan, (SELECT GROUP_CONCAT(b.number, ', ') FROM allocations a JOIN vouchers b ON b.id = a.againstId WHERE a.voucherId = v.id) AS bills
    FROM vouchers v LEFT JOIN parties p ON p.id = v.partyId WHERE v.status = 'active' AND v.type = ? AND v.tds > 0 AND v.date BETWEEN ? AND ? ORDER BY v.date, v.id`, type, from, to)
    .map((v) => ({ link: { voucherId: v.id }, cells: { date: v.date, number: v.number, name: v.partyName, pan: v.pPan, bills: v.bills ?? '', total: v.total, tds: v.tds, amount: v.amount } })), ['total', 'tds', 'amount'], 'number');
  const columns = (paid: string) => [date(), text('number', 'No.', 16), text('name', 'Name', 30), text('pan', 'PAN', 14), text('bills', 'Bills', 24), money('total', 'Amount settled'), money('tds', 'TDS', 13), money('amount', paid)];
  return [
    { id: 'receivable', title: 'TDS deducted by customers', landscape: true, columns: columns('Received'), rows: make('receipt'), notes: ['Match this with Form 26AS. You can claim it against your income tax.'] },
    { id: 'payable', title: 'TDS you deducted', landscape: true, columns: columns('Paid'), rows: make('payment') },
  ];
}

/* ------------------------------ Stock ------------------------------ */

function stockSummary(db: Db, from: ISODate, to: ISODate): ReportSection[] {
  const opening = stockPositions(db, addDays(from, -1));
  const closing = stockPositions(db, to);
  const within = new Map<number, { inQty: number; inValue: Paise; outQty: number; outValue: Paise }>();
  for (const m of allStockMoves(db, to)) {
    if (m.date < from) continue;
    const x = within.get(m.itemId) ?? { inQty: 0, inValue: 0, outQty: 0, outValue: 0 };
    if (m.qty >= 0) { x.inQty += m.qty; x.inValue += m.cost; } else { x.outQty -= m.qty; x.outValue += m.cost; }
    within.set(m.itemId, x);
  }
  const round = (n: number) => Math.round(n * 1000) / 1000;
  const rows: ReportRow[] = db.all('SELECT * FROM items WHERE trackStock = 1 ORDER BY name').map((i) => {
    const o = opening.get(i.id) ?? { qty: 0, value: 0 };
    const c = closing.get(i.id) ?? { qty: 0, value: 0 };
    const w = within.get(i.id) ?? { inQty: 0, inValue: 0, outQty: 0, outValue: 0 };
    return {
      link: { itemId: i.id },
      cells: {
        name: i.name, unit: i.unit, oQty: round(o.qty), oValue: o.value, inQty: round(w.inQty), inValue: w.inValue, outQty: round(w.outQty), outValue: w.outValue,
        cQty: round(c.qty), rate: c.qty > 0 ? Math.round(c.value / c.qty) / 100 : null, cValue: c.value,
        status: c.qty < 0 ? 'Below zero' : i.reorderLevel > 0 && c.qty <= i.reorderLevel ? 'Reorder' : '',
      },
    };
  });
  const qty = (key: string, label: string): ReportColumn => ({ key, label, type: 'qty', width: 10 });
  return [{
    id: 'stock', title: 'Stock Summary', landscape: true,
    figures: [{ label: 'Closing stock value', value: rows.reduce((n, r) => n + (r.cells.cValue as number), 0) }],
    notes: ['Valued at weighted-average cost. "Below zero" means more was sold than the purchases entered.'],
    columns: [
      text('name', 'Item', 30), text('unit', 'Unit', 7), qty('oQty', 'Opening'), money('oValue', 'Value', 13), qty('inQty', 'In'), money('inValue', 'Value', 13),
      qty('outQty', 'Out'), money('outValue', 'Cost', 13), qty('cQty', 'Closing'), { key: 'rate', label: 'Avg. cost', type: 'rate', width: 11 }, money('cValue', 'Value', 13), text('status', 'Status', 10),
    ],
    rows: withTotal(rows, ['oValue', 'inValue', 'outValue', 'cValue'], 'name'),
  }];
}

function stockMovement(db: Db, from: ISODate, to: ISODate, itemId?: number): ReportSection[] {
  const names = new Map<number, string>(db.all('SELECT id, name FROM items').map((i) => [i.id, i.name]));
  const moves = allStockMoves(db, to).filter((m: StockMove) => m.date >= from && (!itemId || m.itemId === itemId));
  const rows: ReportRow[] = moves.map((m) => ({
    link: { voucherId: m.voucherId },
    cells: {
      date: m.date, item: names.get(m.itemId) ?? '', type: typeLabel(m.type), number: m.number, name: m.partyName,
      in: m.qty >= 0 ? m.qty : null, out: m.qty < 0 ? -m.qty : null, cost: m.cost, balance: m.balanceQty, value: m.balanceValue,
    },
  }));
  const qty = (key: string, label: string): ReportColumn => ({ key, label, type: 'qty', width: 9 });
  return [{
    id: 'moves', title: itemId ? `Stock Movement: ${names.get(itemId) ?? ''}` : 'Stock Movement', landscape: true,
    columns: [date(), text('item', 'Item', 28), text('type', 'Type', 15), text('number', 'No.', 15), text('name', 'Name', 26), qty('in', 'In'), qty('out', 'Out'), money('cost', 'Cost', 13), qty('balance', 'Stock'), money('value', 'Stock value', 14)],
    rows,
  }];
}

/* ------------------------------ Audit checks ------------------------------ */

function documentNumbers(db: Db, to: ISODate): ReportSection[] {
  const fy = fyOf(to);
  const rows: ReportRow[] = [];
  for (const type of VOUCHER_TYPES) {
    const list = db.all('SELECT * FROM vouchers WHERE type = ? AND fy = ? ORDER BY seq IS NULL, seq, id', type, fy);
    if (!list.length) continue;
    const series = list.filter((v) => v.seq !== null);
    rows.push({
      cells: {
        type: VOUCHERS[type].plural, first: series[0]?.number ?? '', last: series[series.length - 1]?.number ?? '', count: list.length,
        cancelled: list.filter((v) => v.status === 'cancelled').length, custom: list.length - series.length,
        missing: numberGaps(db, type, fy) || 'None',
      },
    });
  }
  const int = (key: string, label: string): ReportColumn => ({ key, label, type: 'int', width: 11 });
  return [{
    id: 'numbers', title: `Document Numbers, FY ${fy}`, landscape: true,
    notes: ['A missing number usually means a document was deleted. The Edit Log shows what it was. Invoices made before you started using this software are not listed.'],
    columns: [text('type', 'Document', 22), text('first', 'First', 16), text('last', 'Last', 16), int('count', 'Total'), int('cancelled', 'Cancelled'), int('custom', 'Custom no.'), text('missing', 'Missing numbers', 40)],
    rows,
  }];
}

function missingBills(db: Db, from: ISODate, to: ISODate): ReportSection[] {
  const rows: ReportRow[] = db.all(`
    SELECT v.*, ${aboutSql('v')} AS about FROM vouchers v WHERE v.status = 'active' AND v.type IN ('purchase', 'expense') AND v.date BETWEEN ? AND ?
      AND NOT EXISTS (SELECT 1 FROM attachments a WHERE a.voucherId = v.id) ORDER BY v.date, v.id`, from, to)
    .map((v) => ({ link: { voucherId: v.id }, cells: { date: v.date, type: typeLabel(v.type), number: v.number, name: v.about, refNo: v.refNo, total: v.total } }));
  return [{
    id: 'missing', title: 'Missing Bill Copies', notes: ['Open an entry to attach a photo or PDF of the bill.'],
    columns: [date(), text('type', 'Type', 16), text('number', 'Entry no.', 16), text('name', 'Name', 34), text('refNo', 'Bill no.', 18), money('total', 'Total')],
    rows: withTotal(rows, ['total'], 'number'),
  }];
}

function editLog(db: Db, from: ISODate, to: ISODate): ReportSection[] {
  const title = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  const rows: ReportRow[] = listAudit(db, { from, to, limit: 20000 }).map((a) => {
    const at = new Date(a.at);
    return {
      link: a.entity === 'voucher' && a.entityId && db.get('SELECT 1 FROM vouchers WHERE id = ?', a.entityId) ? { voucherId: a.entityId } : undefined,
      cells: {
        at: `${formatDate(`${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`)} ${at.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true })}`,
        action: title(a.action), what: a.entity === 'voucher' ? a.label : `${title(a.entity)}: ${a.label}`,
        changes: a.changes.map((c) => `${c.field}: ${c.before || '(blank)'} > ${c.after || '(blank)'}`).join('\n'),
      },
    };
  });
  return [{
    id: 'log', title: 'Edit Log', landscape: true, notes: ['This log is permanent. The database itself refuses to change or delete it.'],
    columns: [text('at', 'When', 20), text('action', 'Action', 11), text('what', 'What', 34), text('changes', 'Changes (before > after)', 70)], rows,
  }];
}

/* ------------------------------ Entry point ------------------------------ */

export function runReport(db: Db, id: string, params: ReportParams): Report {
  const info = REPORT_BY_ID.get(id);
  if (!info) throw new AppError('This report does not exist.');
  const { from, to } = params;
  if (!isISODate(from) || !isISODate(to)) throw new AppError('Choose the dates for this report.', 'from');
  if (from > to && !info.asOf && !info.yearly) throw new AppError('The start date is after the end date.', 'from');
  if (info.needs === 'ledger' && !params.ledgerId) throw new AppError('Choose an account.', 'ledgerId');
  if (info.needs === 'party' && !params.partyId) throw new AppError('Choose a customer or supplier.', 'partyId');

  const build = (): ReportSection[] => {
    switch (id) {
      case 'profit-loss': return profitLossReport(db, from, to);
      case 'balance-sheet': return balanceSheetReport(db, to);
      case 'trial-balance': return trialBalanceReport(db, from, to);
      case 'day-book': return dayBook(db, from, to);
      case 'ledger': return [ledgerSection(db, params.ledgerId!, from, to)];
      case 'cash-bank-book': return ledgerRows(db).filter((l) => l.grp === 'cash' || l.grp === 'bank' || l.grp === 'bank_od').map((l) => ledgerSection(db, l.id, from, to));
      case 'money-flow': return moneyFlowReport(db, from, to);
      case 'entries': return entriesReport(db, from, to);
      case 'monthly-summary': return monthlySummary(db, to);
      case 'sales-register': return salesRegister(db, from, to);
      case 'purchase-register': return purchaseRegister(db, from, to);
      case 'expense-register': return expenseRegister(db, from, to);
      case 'customer-sales': return customerSales(db, from, to);
      case 'item-sales': return itemSales(db, from, to);
      case 'receivables': return outstandingReport(db, 'receivable', to);
      case 'payables': return outstandingReport(db, 'payable', to);
      case 'statement': return statementReport(db, params.partyId!, from, to);
      case 'gstr1': return gstr1(db, from, to);
      case 'gstr3b': return gstr3b(db, from, to);
      case 'itc-register': return itcRegister(db, from, to);
      case 'eway-bills': return ewayReport(db, from, to);
      case 'tds-register': return tdsRegister(db, from, to);
      case 'stock-summary': return stockSummary(db, from, to);
      case 'stock-movement': return stockMovement(db, from, to, params.itemId);
      case 'document-numbers': return documentNumbers(db, to);
      case 'missing-bills': return missingBills(db, from, to);
      case 'edit-log': return editLog(db, from, to);
      default: throw new AppError('This report does not exist.');
    }
  };
  const period = info.asOf ? `As on ${formatDate(to)}` : info.yearly ? `FY ${fyOf(to)}` : describePeriod(from, to);
  return { id, title: info.title, period, sections: build() };
}
