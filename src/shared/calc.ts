import { apportion, lineAmount, mulDiv, percentOf, type Paise } from './money';
import type { TaxMode } from './gst';

export interface CalcLine {
  hsn: string;
  qty: number;
  rate: number;
  discountPct: number;
  gstRate: number;
}

export interface CalcOptions {
  mode: TaxMode;
  /** A flat discount on the whole bill, taken off before tax and shared across the lines. */
  docDiscount?: Paise;
  /** Round the final total to the nearest rupee. */
  roundOff?: boolean;
  /** Buyer pays the tax to the government directly, so it is not added to the bill. */
  reverseCharge?: boolean;
}

export interface LineTotals {
  /** qty × rate */
  gross: Paise;
  /** after the line discount, before any whole-bill discount (the printed "Amount") */
  amount: Paise;
  /** the value tax is charged on */
  taxable: Paise;
  cgst: Paise;
  sgst: Paise;
  igst: Paise;
}

export interface TaxRow {
  hsn: string;
  rate: number;
  taxable: Paise;
  cgst: Paise;
  sgst: Paise;
  igst: Paise;
}

export interface DocTotals {
  lines: LineTotals[];
  /** sum of line amounts, before the whole-bill discount */
  subtotal: Paise;
  lineDiscount: Paise;
  docDiscount: Paise;
  taxable: Paise;
  cgst: Paise;
  sgst: Paise;
  igst: Paise;
  tax: Paise;
  roundOff: Paise;
  total: Paise;
  byRate: TaxRow[];
  byHsn: TaxRow[];
}

/**
 * Tax is worked out and rounded per line, then added up. The HSN table, the rate
 * table and the invoice total therefore always agree to the paisa.
 */
export function computeDoc(lines: CalcLine[], opt: CalcOptions): DocTotals {
  const gross = lines.map((l) => lineAmount(l.qty, l.rate));
  const amounts = lines.map((l, i) => gross[i] - percentOf(gross[i], l.discountPct));
  const subtotal = sum(amounts);
  const docDiscount = Math.max(0, Math.min(opt.docDiscount ?? 0, Math.max(0, subtotal)));
  const cuts = apportion(docDiscount, amounts.map((a) => Math.max(0, a)));

  const out: LineTotals[] = lines.map((l, i) => {
    const taxable = amounts[i] - cuts[i];
    const half = opt.mode === 'intra' ? percentOf(taxable, l.gstRate / 2) : 0;
    const igst = opt.mode === 'inter' ? percentOf(taxable, l.gstRate) : 0;
    return { gross: gross[i], amount: amounts[i], taxable, cgst: half, sgst: half, igst };
  });

  const taxable = sum(out.map((l) => l.taxable));
  const cgst = sum(out.map((l) => l.cgst));
  const sgst = sum(out.map((l) => l.sgst));
  const igst = sum(out.map((l) => l.igst));
  const tax = cgst + sgst + igst;
  const exact = taxable + (opt.reverseCharge ? 0 : tax);
  const total = opt.roundOff ? mulDiv(exact, 1, 100) * 100 : exact;

  return {
    lines: out, subtotal, lineDiscount: sum(gross) - subtotal, docDiscount, taxable, cgst, sgst, igst, tax,
    roundOff: total - exact, total,
    byRate: group(lines, out, (l) => String(l.gstRate)).map((r) => ({ ...r, hsn: '' })).sort((a, b) => a.rate - b.rate),
    byHsn: group(lines, out, (l) => `${l.hsn}|${l.gstRate}`),
  };
}

function sum(values: number[]): number {
  return values.reduce((a, b) => a + b, 0);
}

function group(lines: CalcLine[], totals: LineTotals[], keyOf: (l: CalcLine) => string): TaxRow[] {
  const map = new Map<string, TaxRow>();
  lines.forEach((l, i) => {
    const key = keyOf(l);
    const row = map.get(key) ?? { hsn: l.hsn, rate: l.gstRate, taxable: 0, cgst: 0, sgst: 0, igst: 0 };
    row.taxable += totals[i].taxable;
    row.cgst += totals[i].cgst;
    row.sgst += totals[i].sgst;
    row.igst += totals[i].igst;
    map.set(key, row);
  });
  return [...map.values()].sort((a, b) => a.hsn.localeCompare(b.hsn) || a.rate - b.rate);
}

/** Converts a price that already includes GST to the basic rate: 1,180 at 18% → 1,000. */
export function rateBeforeTax(inclusive: number, gstRate: number): number {
  return Math.round((inclusive * 100 / (100 + gstRate)) * 10_000) / 10_000;
}
