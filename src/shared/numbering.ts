import { fyShort, type FY, type ISODate } from './dates';

/**
 * Document numbers come from a format such as "SPS/{FY}/{N}":
 *   {FY} 26-27   {FYFULL} 2026-27   {YY} 26   {YYYY} 2026   {MM} 10
 *   {N} the running number; {N2}, {N3}, {N4} pad it with zeros
 * Numbering restarts at 1 on 1 April.
 */
const TOKEN = /\{(FYFULL|FY|YYYY|YY|MM|N[2-6]?)\}/g;

export function formatNumber(format: string, fy: FY, seq: number, date: ISODate): string {
  return format.replace(TOKEN, (_, t: string) => {
    switch (t) {
      case 'FY': return fyShort(fy);
      case 'FYFULL': return fy;
      case 'YYYY': return date.slice(0, 4);
      case 'YY': return date.slice(2, 4);
      case 'MM': return date.slice(5, 7);
      case 'N': return String(seq);
      default: return String(seq).padStart(Number(t[1]), '0');
    }
  });
}

/** The running number inside a document number, or null when the number does not follow the format. */
export function parseSeq(format: string, fy: FY, value: string): number | null {
  let pattern = '';
  let last = 0;
  for (const m of format.matchAll(TOKEN)) {
    pattern += escape(format.slice(last, m.index));
    const t = m[1];
    pattern += t === 'FY' ? escape(fyShort(fy)) : t === 'FYFULL' ? escape(fy)
      : t === 'YYYY' ? '\\d{4}' : t === 'YY' || t === 'MM' ? '\\d{2}' : '(\\d{1,9})';
    last = m.index + m[0].length;
  }
  pattern += escape(format.slice(last));
  const hit = new RegExp(`^${pattern}$`, 'i').exec(value.trim());
  return hit && hit[1] ? Number(hit[1]) : null;
}

function escape(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** GST rule 46(b): at most 16 characters, using only letters, digits, "-" and "/". */
export function gstNumberProblem(value: string): string | null {
  const v = value.trim();
  if (!v) return 'Enter a number.';
  if (v.length > 16) return `GST allows at most 16 characters in this number. "${v}" has ${v.length}.`;
  if (!/^[A-Za-z0-9/-]+$/.test(v)) return 'GST allows only letters, numbers, "/" and "-" in this number.';
  return null;
}

export function formatProblem(format: string, isGstDocument: boolean): string | null {
  const f = format.trim();
  const counters = f.match(/\{N[2-6]?\}/g) ?? [];
  if (counters.length !== 1) return 'Include the running number {N} exactly once.';
  if (/[{}]/.test(f.replace(TOKEN, ''))) return 'There is an unknown { } code. Use {FY}, {FYFULL}, {YYYY}, {YY}, {MM} or {N}.';
  if (isGstDocument) return gstNumberProblem(formatNumber(f, '2026-27', 9999, '2026-10-06'));
  return null;
}
