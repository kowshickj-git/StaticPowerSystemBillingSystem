/** Dates are plain 'YYYY-MM-DD' text, so they sort correctly and never shift with time zones. */
export type ISODate = string;

const pad = (n: number) => String(n).padStart(2, '0');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function toISO(d: Date): ISODate {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
export const today = (): ISODate => toISO(new Date());

export function isISODate(s: unknown): s is ISODate {
  if (typeof s !== 'string') return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const d = new Date(+m[1], +m[2] - 1, +m[3]);
  return d.getFullYear() === +m[1] && d.getMonth() === +m[2] - 1 && d.getDate() === +m[3];
}

function parts(iso: ISODate): [number, number, number] {
  const [y, m, d] = iso.split('-').map(Number);
  return [y, m, d];
}

export function addDays(iso: ISODate, days: number): ISODate {
  const [y, m, d] = parts(iso);
  return toISO(new Date(y, m - 1, d + days));
}

export function daysBetween(from: ISODate, to: ISODate): number {
  const [y1, m1, d1] = parts(from);
  const [y2, m2, d2] = parts(to);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86_400_000);
}

/** 2026-10-06 → 06-10-2026 (the format printed on invoices) */
export function formatDate(iso: ISODate | null | undefined): string {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  return `${d}-${m}-${y}`;
}
/** 2026-10-06 → 6 Oct 2026 */
export function formatDateLong(iso: ISODate | null | undefined): string {
  if (!iso) return '';
  const [y, m, d] = parts(iso);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

/** Reads 6-10-26, 06/10/2026, 6.10.2026, 2026-10-06 or 06102026. Returns null when it is not a real date. */
export function parseDate(text: string): ISODate | null {
  const t = text.trim();
  if (isISODate(t)) return t;
  let m = /^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{2}|\d{4})$/.exec(t);
  if (!m) m = /^(\d{2})(\d{2})(\d{4})$/.exec(t);
  if (!m) return null;
  const y = m[3].length === 2 ? 2000 + +m[3] : +m[3];
  const iso = `${y}-${pad(+m[2])}-${pad(+m[1])}`;
  return isISODate(iso) ? iso : null;
}

/** Indian financial year, April to March. 2026-10-06 → "2026-27" */
export type FY = string;
export function fyOf(iso: ISODate): FY {
  const [y, m] = parts(iso);
  const start = m >= 4 ? y : y - 1;
  return `${start}-${pad((start + 1) % 100)}`;
}
/** "2026-27" → "26-27" (as used in SPS/26-27/75) */
export const fyShort = (fy: FY): string => `${fy.slice(2, 4)}-${fy.slice(5, 7)}`;
export function fyRange(fy: FY): { from: ISODate; to: ISODate } {
  const start = Number(fy.slice(0, 4));
  return { from: `${start}-04-01`, to: `${start + 1}-03-31` };
}
export function shiftFy(fy: FY, years: number): FY {
  return fyOf(`${Number(fy.slice(0, 4)) + years}-04-01`);
}

export interface MonthInfo { key: string; label: string; short: string; from: ISODate; to: ISODate }
export function monthInfo(key: string): MonthInfo {
  const [y, m] = key.split('-').map(Number);
  const last = new Date(y, m, 0).getDate();
  return { key, label: `${MONTHS[m - 1]} ${y}`, short: MONTHS[m - 1], from: `${key}-01`, to: `${key}-${pad(last)}` };
}
export const monthOf = (iso: ISODate): string => iso.slice(0, 7);
export function fyMonths(fy: FY): MonthInfo[] {
  const start = Number(fy.slice(0, 4));
  return Array.from({ length: 12 }, (_, i) => {
    const m = 4 + i;
    return monthInfo(m <= 12 ? `${start}-${pad(m)}` : `${start + 1}-${pad(m - 12)}`);
  });
}

export function quarterRange(iso: ISODate): { from: ISODate; to: ISODate } {
  const [y, m] = parts(iso);
  const first = Math.floor((m - 1) / 3) * 3 + 1;
  return { from: `${y}-${pad(first)}-01`, to: monthInfo(`${y}-${pad(first + 2)}`).to };
}

export type PeriodPreset = 'this_month' | 'last_month' | 'this_quarter' | 'last_quarter' | 'this_fy' | 'last_fy' | 'custom';
export const PERIOD_LABELS: Record<PeriodPreset, string> = {
  this_month: 'This month', last_month: 'Last month', this_quarter: 'This quarter', last_quarter: 'Last quarter',
  this_fy: 'This financial year', last_fy: 'Last financial year', custom: 'Custom dates',
};
export function periodRange(preset: Exclude<PeriodPreset, 'custom'>, on: ISODate = today()): { from: ISODate; to: ISODate } {
  switch (preset) {
    case 'this_month': { const m = monthInfo(monthOf(on)); return { from: m.from, to: m.to }; }
    case 'last_month': { const m = monthInfo(monthOf(addDays(`${monthOf(on)}-01`, -1))); return { from: m.from, to: m.to }; }
    case 'this_quarter': return quarterRange(on);
    case 'last_quarter': return quarterRange(addDays(quarterRange(on).from, -1));
    case 'this_fy': return fyRange(fyOf(on));
    case 'last_fy': return fyRange(shiftFy(fyOf(on), -1));
  }
}

/** "Oct 2026", "FY 2026-27" or "01-10-2026 to 15-10-2026" */
export function describePeriod(from: ISODate, to: ISODate): string {
  const m = monthInfo(monthOf(from));
  if (m.from === from && m.to === to) return m.label;
  const fy = fyRange(fyOf(from));
  if (fy.from === from && fy.to === to) return `FY ${fyOf(from)}`;
  return `${formatDate(from)} to ${formatDate(to)}`;
}
