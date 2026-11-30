import type { ISODate } from '@shared/dates';
import { mulDiv, roundTo, scaled, toPaise, type Paise } from '@shared/money';
import type { VoucherType } from '@shared/types';
import { AppError, type Db } from '../db';
import { audit } from './audit';
import { getPrefs } from './settings';

/**
 * Stock is valued at moving weighted-average cost.
 *
 * If something is sold before its purchase bill has been entered, the quantity goes
 * negative but the value stays at zero. When the bill arrives, the units already sold
 * become cost of sales and only what is really left counts as stock.
 */
interface State { q: number; value: Paise; lastCost: number }

export interface StockMove {
  itemId: number;
  voucherId: number;
  type: VoucherType;
  number: string;
  date: ISODate;
  partyName: string;
  /** Positive = in, negative = out. */
  qty: number;
  /** Cost of the goods that moved, in paise (positive). */
  cost: Paise;
  /** After this movement. */
  balanceQty: number;
  balanceValue: Paise;
}

interface RawMove {
  itemId: number; voucherId: number; type: VoucherType; number: string; date: ISODate; partyName: string;
  moved: number; rate: number; taxable: number; tax: number; itc: number;
}

const MOVES_SQL = `
  SELECT vi.itemId, v.id AS voucherId, v.type, v.number, v.date, v.partyName, v.itc, vi.rate, vi.taxable,
         vi.cgst + vi.sgst + vi.igst AS tax,
         CASE WHEN v.type IN ('invoice', 'debit_note') THEN -vi.qty ELSE vi.qty END AS moved
  FROM voucherItems vi
  JOIN vouchers v ON v.id = vi.voucherId
  JOIN items i ON i.id = vi.itemId
  WHERE v.status = 'active' AND v.affectsStock = 1 AND i.trackStock = 1
    AND v.type IN ('invoice', 'credit_note', 'purchase', 'debit_note', 'stock_adjustment')`;

/** Runs every stock movement in date order (goods in before goods out on the same day). */
function replay(db: Db, opts: { itemId?: number; upto?: ISODate; before?: (date: ISODate) => void; each?: (m: StockMove) => void }): Map<number, State> {
  const state = new Map<number, State>();
  const fallbackCost = new Map<number, number>();
  const items = opts.itemId
    ? db.all('SELECT * FROM items WHERE trackStock = 1 AND id = ?', opts.itemId)
    : db.all('SELECT * FROM items WHERE trackStock = 1');
  for (const i of items) {
    const q = scaled(i.openingQty, 3);
    state.set(i.id, { q, value: q > 0 ? mulDiv(q, scaled(i.openingRate, 4), 100_000) : 0, lastCost: toPaise(i.openingRate) });
    fallbackCost.set(i.id, toPaise(i.purchaseRate));
  }
  const params: Record<string, string | number> = {};
  let sql = MOVES_SQL;
  if (opts.itemId) { sql += ' AND vi.itemId = :itemId'; params.itemId = opts.itemId; }
  if (opts.upto) { sql += ' AND v.date <= :upto'; params.upto = opts.upto; }
  sql += ' ORDER BY v.date, CASE WHEN moved >= 0 THEN 0 ELSE 1 END, v.id, vi.id';
  const moves = Object.keys(params).length ? db.all<RawMove>(sql, params) : db.all<RawMove>(sql);

  for (const m of moves) {
    opts.before?.(m.date);
    const s = state.get(m.itemId)!;
    const q = scaled(m.moved, 3);
    let cost: Paise;
    if (q >= 0) {
      const unit = s.q > 0 ? s.value / (s.q / 1000) : s.lastCost || fallbackCost.get(m.itemId)!;
      if (m.type === 'purchase') cost = m.taxable + (m.itc ? 0 : m.tax);
      else if (m.type === 'stock_adjustment' && m.rate > 0) cost = mulDiv(q, scaled(m.rate, 4), 100_000);
      else cost = Math.round(unit * (q / 1000));
      const left = s.q + q;
      if (s.q < 0) s.value = left > 0 && q > 0 ? mulDiv(cost, left, q) : 0;
      else s.value += cost;
      s.q = left;
      if (q > 0 && m.type !== 'credit_note') s.lastCost = cost / (q / 1000);
    } else {
      const out = -q;
      cost = s.q <= 0 ? 0 : out >= s.q ? s.value : mulDiv(s.value, out, s.q);
      s.value -= cost;
      s.q -= out;
    }
    opts.each?.({
      itemId: m.itemId, voucherId: m.voucherId, type: m.type, number: m.number, date: m.date, partyName: m.partyName,
      qty: q / 1000, cost, balanceQty: s.q / 1000, balanceValue: s.value,
    });
  }
  return state;
}

export function stockPositions(db: Db, upto?: ISODate): Map<number, { qty: number; value: Paise }> {
  const out = new Map<number, { qty: number; value: Paise }>();
  for (const [id, s] of replay(db, { upto })) out.set(id, { qty: s.q / 1000, value: s.value });
  return out;
}

export function stockMoves(db: Db, itemId: number, upto?: ISODate): StockMove[] {
  const out: StockMove[] = [];
  replay(db, { itemId, upto, each: (m) => out.push(m) });
  return out;
}

export function allStockMoves(db: Db, upto?: ISODate): StockMove[] {
  const out: StockMove[] = [];
  replay(db, { upto, each: (m) => out.push(m) });
  return out;
}

/**
 * Value of stock at the close of each date (dates must be in ascending order).
 * Uses typed-in values when the company does not track stock item by item.
 */
export function stockValuesAt(db: Db, dates: ISODate[]): Paise[] {
  if (getPrefs(db).stockMode === 'manual') {
    return dates.map((d) => db.value<number | null>('SELECT value FROM stockValues WHERE date <= ? ORDER BY date DESC LIMIT 1', d) ?? 0);
  }
  const out: Paise[] = [];
  let total = 0;
  const value = new Map<number, Paise>();
  for (const i of db.all('SELECT id, openingQty, openingRate FROM items WHERE trackStock = 1')) {
    const v = i.openingQty > 0 ? mulDiv(scaled(i.openingQty, 3), scaled(i.openingRate, 4), 100_000) : 0;
    value.set(i.id, v);
    total += v;
  }
  replay(db, {
    upto: dates[dates.length - 1],
    before: (date) => { while (out.length < dates.length && date > dates[out.length]) out.push(total); },
    each: (m) => { total += m.balanceValue - value.get(m.itemId)!; value.set(m.itemId, m.balanceValue); },
  });
  while (out.length < dates.length) out.push(total);
  return out;
}

/** Stock brought in when the books began. */
export function openingStockValue(db: Db): Paise {
  const prefs = getPrefs(db);
  if (prefs.stockMode === 'manual') {
    return db.value<number | null>('SELECT value FROM stockValues WHERE date < ? ORDER BY date DESC LIMIT 1', prefs.booksFrom) ?? 0;
  }
  return db.all('SELECT openingQty, openingRate FROM items WHERE trackStock = 1')
    .reduce((sum, i) => sum + (i.openingQty > 0 ? mulDiv(scaled(i.openingQty, 3), scaled(i.openingRate, 4), 100_000) : 0), 0);
}

/* ------------------------------ Typed-in stock values ------------------------------ */

export function listStockValues(db: Db): { date: ISODate; value: Paise }[] {
  return db.all('SELECT date, value FROM stockValues ORDER BY date DESC');
}
export function saveStockValue(db: Db, date: ISODate, value: Paise): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new AppError('Enter a date.', 'date');
  if (!Number.isInteger(value) || value < 0) throw new AppError('Enter the stock value.', 'value');
  db.run('INSERT INTO stockValues (date, value) VALUES (?, ?) ON CONFLICT (date) DO UPDATE SET value = excluded.value', date, value);
  audit(db, 'edited', 'stock value', null, date, [{ field: 'Closing stock', before: '', after: String(roundTo(value / 100, 2)) }]);
}
export function removeStockValue(db: Db, date: ISODate): void {
  db.run('DELETE FROM stockValues WHERE date = ?', date);
  audit(db, 'deleted', 'stock value', null, date);
}
