/**
 * Money is held everywhere as whole paise (integers). Nothing is ever added up in
 * floating-point rupees, so totals cannot drift by a paisa.
 */
export type Paise = number;

/** Exact round(a * b / d), half away from zero. All three must be integers. */
export function mulDiv(a: number, b: number, d: number): number {
  const num = BigInt(a) * BigInt(b);
  const den = BigInt(d);
  const negative = num < 0n !== den < 0n;
  const n = num < 0n ? -num : num;
  const m = den < 0n ? -den : den;
  const q = (n * 2n + m) / (m * 2n);
  const out = Number(q);
  return negative && out !== 0 ? -out : out;
}

/** A decimal number as an integer scaled by 10^dp, without binary rounding surprises. */
export function scaled(value: number, dp: number): number {
  if (!Number.isFinite(value)) return 0;
  // toPrecision(15) drops the binary tail (1.005 is stored as 1.00499999999999989...)
  const clean = Number(value.toPrecision(15));
  const shifted = Number(`${clean}e${dp}`);
  const n = Number.isFinite(shifted) ? shifted : clean * 10 ** dp;
  const r = n < 0 ? -Math.round(-n) : Math.round(n);
  return r === 0 ? 0 : r;
}

export function roundTo(value: number, dp: number): number {
  return scaled(value, dp) / 10 ** dp;
}

/**
 * Reads what a person typed: "12,500.50", "₹ 1,200", or a small sum like "1500*2+250".
 * Blank is 0; anything unreadable is NaN.
 */
export function parseNumber(value: number | string | null | undefined): number {
  if (value === null || value === undefined) return 0;
  if (typeof value === 'number') return value;
  const text = value.replace(/[₹,\s]/g, '').replace(/^(rs\.?|inr)/i, '');
  if (text === '') return 0;
  if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(text)) return Number(text);
  return evaluate(text);
}

/** Tiny arithmetic reader (+ - * / and brackets). Never uses eval. */
function evaluate(text: string): number {
  if (!/^[\d.+\-*/()]+$/.test(text) || text.length > 60) return NaN;
  let i = 0;
  const expr = (): number => {
    let v = term();
    while (text[i] === '+' || text[i] === '-') v = text[i++] === '+' ? v + term() : v - term();
    return v;
  };
  const term = (): number => {
    let v = factor();
    while (text[i] === '*' || text[i] === '/') v = text[i++] === '*' ? v * factor() : v / factor();
    return v;
  };
  const factor = (): number => {
    if (text[i] === '-') { i++; return -factor(); }
    if (text[i] === '+') { i++; return factor(); }
    if (text[i] === '(') {
      i++;
      const v = expr();
      if (text[i] !== ')') return NaN;
      i++;
      return v;
    }
    const m = /^(\d+\.?\d*|\.\d+)/.exec(text.slice(i));
    if (!m) return NaN;
    i += m[0].length;
    return Number(m[0]);
  };
  const result = expr();
  return i === text.length && Number.isFinite(result) ? result : NaN;
}

/** Rupees (number or typed text) to paise. Unreadable input becomes 0. */
export function toPaise(value: number | string | null | undefined): Paise {
  const n = parseNumber(value);
  return Number.isNaN(n) ? 0 : scaled(n, 2);
}

export const toRupees = (paise: Paise): number => paise / 100;

/** qty × rate in paise. Quantity keeps 3 decimals and rate keeps 4. */
export function lineAmount(qty: number, rate: number): Paise {
  return mulDiv(scaled(qty, 3), scaled(rate, 4), 100_000);
}

/** pct% of an amount, rounded to the paisa. */
export function percentOf(amount: Paise, pct: number): Paise {
  return mulDiv(amount, scaled(pct, 4), 1_000_000);
}

/** Splits `total` across `weights` so the parts add back to exactly `total`. */
export function apportion(total: Paise, weights: number[]): Paise[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (total === 0 || sum <= 0) return weights.map(() => 0);
  const parts = weights.map((w) => Number((BigInt(total) * BigInt(w)) / BigInt(sum)));
  let left = total - parts.reduce((a, b) => a + b, 0);
  const order = weights
    .map((w, i) => ({ i, rest: Number((BigInt(total) * BigInt(w)) % BigInt(sum)) }))
    .sort((a, b) => b.rest - a.rest || a.i - b.i);
  for (let k = 0; left > 0 && k < order.length; k++, left--) parts[order[k].i] += 1;
  return parts;
}

const fmt2 = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmt0 = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
const fmtQty = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 3 });
const fmtRate = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 4 });

/** 1234500 → "12,345.00" (Indian grouping: 1,23,45,678.90) */
export const money = (paise: Paise): string => fmt2.format((paise === 0 ? 0 : paise) / 100);
/** 1234500 → "₹12,345.00" */
export const inr = (paise: Paise): string => (paise < 0 ? `-₹${money(-paise)}` : `₹${money(paise)}`);
/** 1234500 → "₹12,345" (no paise) */
export const inr0 = (paise: Paise): string => {
  const r = Math.round(Math.abs(paise) / 100);
  return `${paise < 0 && r !== 0 ? '-' : ''}₹${fmt0.format(r)}`;
};
export const qtyText = (n: number): string => fmtQty.format(n);
export const rateText = (n: number): string => fmtRate.format(n);

/** Short form for dashboards: ₹950, ₹92.0K, ₹4.25 L, ₹1.30 Cr */
export function inrShort(paise: Paise): string {
  const sign = paise < 0 ? '-' : '';
  const r = Math.abs(paise) / 100;
  const body = r >= 99_99_500 ? `${(r / 1e7).toFixed(2)} Cr`
    : r >= 99_950 ? `${(r / 1e5).toFixed(2)} L`
    : r >= 10_000 ? `${(r / 1e3).toFixed(1)}K`
    : fmt0.format(Math.round(r));
  return `${sign}₹${body}`;
}
