import type { SystemCode } from '@shared/accounts';
import { isISODate, monthInfo, monthOf, type ISODate } from '@shared/dates';
import type { Paise } from '@shared/money';
import type { JournalLine, Voucher } from '@shared/types';
import { AppError, type Db } from '../db';
import { setOff } from './gst';
import { systemLedger } from './masters';
import { saveVoucher } from './vouchers';

export interface GstEntryPreview {
  month: string;
  date: ISODate;
  lines: { name: string; debit: Paise; credit: Paise }[];
  toPay: Paise;
  creditLeft: Paise;
  /** Set when this month's entry was already made. */
  existing: { id: number; number: string } | null;
  entries: JournalLine[];
}

/**
 * The month-end GST journal. It clears the output tax ledgers using input credit (in the
 * order rule 88A requires) and moves what must be paid in cash to "GST Payable (net)".
 * Credit that is not needed stays in the input ledgers for next month.
 */
export function gstEntryPreview(db: Db, date: ISODate): GstEntryPreview {
  if (!isISODate(date)) throw new AppError('Choose a month.');
  const month = monthInfo(monthOf(date));
  const balance = (code: SystemCode): Paise => db.value<number>(`
    SELECT l.opening + COALESCE((SELECT SUM(p.amount) FROM posted p WHERE p.ledgerId = l.id AND p.date <= ?), 0) FROM ledgers l WHERE l.code = ?`, month.to, code);
  const heads = ['igst', 'cgst', 'sgst'] as const;
  const code = (prefix: 'OUT' | 'IN' | 'RCM', h: (typeof heads)[number]) => `${prefix}_${h.toUpperCase()}` as SystemCode;
  const liability = { igst: Math.max(0, -balance('OUT_IGST')), cgst: Math.max(0, -balance('OUT_CGST')), sgst: Math.max(0, -balance('OUT_SGST')) };
  const credit = { igst: Math.max(0, balance('IN_IGST')), cgst: Math.max(0, balance('IN_CGST')), sgst: Math.max(0, balance('IN_SGST')) };
  const s = setOff(liability, credit);

  const entries: JournalLine[] = [];
  let toPay = 0;
  const add = (ledger: SystemCode, debit: Paise, creditAmount: Paise) => {
    if (debit || creditAmount) entries.push({ ledgerId: systemLedger(db, ledger), debit, credit: creditAmount, note: '' });
  };
  for (const h of heads) add(code('OUT', h), liability[h], 0);
  for (const h of heads) {
    const rcm = Math.max(0, -balance(code('RCM', h)));
    add(code('RCM', h), rcm, 0);
    toPay += s.cash[h] + rcm;
  }
  for (const h of heads) add(code('IN', h), 0, credit[h] - s.left[h]);
  add('GST_PAYABLE', 0, toPay);

  const names = new Map(db.all('SELECT id, name FROM ledgers').map((l) => [l.id as number, l.name as string]));
  const existing = db.get("SELECT id, number FROM vouchers WHERE type = 'journal' AND status = 'active' AND refNo = ?", refFor(month.key));
  return {
    month: month.label, date: month.to, entries, toPay, creditLeft: s.left.igst + s.left.cgst + s.left.sgst,
    lines: entries.map((e) => ({ name: names.get(e.ledgerId)!, debit: e.debit, credit: e.credit })),
    existing: existing ? { id: existing.id, number: existing.number } : null,
  };
}
const refFor = (monthKey: string): string => `GST ${monthKey}`;

export function postGstEntry(db: Db, date: ISODate): Voucher {
  const p = gstEntryPreview(db, date);
  if (p.existing) throw new AppError(`The GST entry for ${p.month} is already posted as ${p.existing.number}. Delete that one first to make it again.`);
  if (p.entries.length < 2) throw new AppError(`There is no GST to set off for ${p.month}.`);
  return saveVoucher(db, {
    type: 'journal', date: p.date, refNo: refFor(monthOf(p.date)), entries: p.entries, narration: `GST set-off for ${p.month}`,
  });
}
