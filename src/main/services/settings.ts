import { createHash } from 'node:crypto';
import { fyOf, isISODate, today, fyRange, type ISODate } from '@shared/dates';
import { DEFAULT_FILE_PATTERN } from '@shared/filenames';
import { cleanGstin, gstinProblem, panFromGstin, posLabel, stateFromGstin } from '@shared/gst';
import { formatNumber, formatProblem, parseSeq } from '@shared/numbering';
import type { Company, Preferences, SeriesSetting, VoucherType } from '@shared/types';
import { companyPrefix, VOUCHERS, VOUCHER_TYPES } from '@shared/vouchers';
import { AppError, type Db } from '../db';
import { audit, diff } from './audit';

export const EMPTY_COMPANY: Company = {
  name: '', tagline: '', address: '', city: '', pincode: '', stateCode: '', phone: '', email: '', website: '',
  gstin: '', pan: '', udyam: '', logo: '', signature: '', stamp: '', signatory: 'Authorised Signatory',
};

export function defaultPrefs(): Preferences {
  return {
    theme: 'light',
    booksFrom: fyRange(fyOf(today())).from,
    lockDate: '',
    creditDays: 30,
    quoteDays: 15,
    roundOff: true,
    declaration: 'We declare that this invoice shows the actual price of the goods described and that all particulars are true and correct.',
    invoiceTerms: '',
    quotationTerms: 'Prices are valid until the date shown above.\nGST is charged as applicable.',
    refFields: [
      { id: 'deliveryNote', label: 'Delivery Note', enabled: true, defaultValue: '' },
      { id: 'paymentTerms', label: 'Mode/Terms of Payment', enabled: true, defaultValue: '' },
      { id: 'buyerRef', label: "Buyer's Ref.", enabled: true, defaultValue: '' },
      { id: 'otherRef', label: 'Other Reference(s)', enabled: true, defaultValue: '' },
      { id: 'orderDate', label: "Buyer's Order Date", enabled: false, defaultValue: '' },
      { id: 'dispatchedThrough', label: 'Dispatched Through', enabled: false, defaultValue: '' },
      { id: 'destination', label: 'Destination', enabled: false, defaultValue: '' },
      { id: 'vehicleNo', label: 'Vehicle No.', enabled: false, defaultValue: '' },
      { id: 'ewayBill', label: 'e-Way Bill No.', enabled: false, defaultValue: '' },
    ],
    invoiceBankId: null,
    filePattern: DEFAULT_FILE_PATTERN,
    exportFolder: '',
    openAfterExport: true,
    stockMode: 'auto',
    backupFolder: '',
    backupFolder2: '',
    backupKeep: 30,
    auditorName: '',
    auditorEmail: '',
    auditorPhone: '',
    hideGettingStarted: false,
    signCert: '',
    signAlways: false,
    ewayRemind: true,
    ewayInside: 0,
    ewayOutside: 0,
  };
}

export function readSetting<T>(db: Db, key: string): T | undefined {
  const raw = db.value<string | null>('SELECT value FROM settings WHERE key = ?', key);
  return raw === null || raw === undefined ? undefined : (JSON.parse(raw) as T);
}
export function writeSetting(db: Db, key: string, value: unknown): void {
  db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value));
}

export const getCompany = (db: Db): Company => ({ ...EMPTY_COMPANY, ...readSetting<Partial<Company>>(db, 'company') });
export const getPrefs = (db: Db): Preferences => ({ ...defaultPrefs(), ...readSetting<Partial<Preferences>>(db, 'prefs') });

const IMAGE = /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/;
export function assertImage(value: string, what: string): void {
  if (!value) return;
  if (!IMAGE.test(value)) throw new AppError(`The ${what} must be a PNG or JPG picture.`);
  if (value.length > 6_000_000) throw new AppError(`The ${what} picture is too large. Please use one under 4 MB.`);
}

/** A short code for each picture, so the edit log shows when one is replaced. */
const picture = (data: string): string => (data ? `Picture ${createHash('sha256').update(data).digest('hex').slice(0, 6)}` : '');
const describeCompany = (c: Company) => ({
  Name: c.name, Tagline: c.tagline, Address: c.address, City: c.city, PIN: c.pincode, State: posLabel(c.stateCode), Phone: c.phone, Email: c.email, Website: c.website,
  GSTIN: c.gstin, PAN: c.pan, 'Udyam no.': c.udyam, 'Signed by': c.signatory, Logo: picture(c.logo), Signature: picture(c.signature), Stamp: picture(c.stamp),
});

export function saveCompany(db: Db, patch: Partial<Company>): Company {
  const before = getCompany(db);
  const next: Company = { ...before, ...patch };
  next.name = next.name.trim();
  next.gstin = cleanGstin(next.gstin);
  if (!next.name) throw new AppError('Enter the company name.', 'name');
  const problem = gstinProblem(next.gstin);
  if (problem) throw new AppError(problem, 'gstin');
  if (next.gstin) {
    const state = stateFromGstin(next.gstin);
    if (state) next.stateCode = state;
    next.pan = panFromGstin(next.gstin) || next.pan;
  }
  if (!next.stateCode) throw new AppError('Choose your state. It decides between CGST + SGST and IGST.', 'stateCode');
  assertImage(next.logo, 'logo');
  assertImage(next.signature, 'signature');
  assertImage(next.stamp, 'stamp');
  writeSetting(db, 'company', next);
  const changes = diff(describeCompany(before), describeCompany(next));
  if (changes.length) audit(db, 'edited', 'company', null, next.name, changes);
  return next;
}

export function savePrefs(db: Db, patch: Partial<Preferences>): Preferences {
  const before = getPrefs(db);
  const next: Preferences = { ...before, ...patch };
  if (!isISODate(next.booksFrom)) throw new AppError('Enter a valid date for "Books start from".', 'booksFrom');
  if (next.lockDate && !isISODate(next.lockDate)) throw new AppError('Enter a valid lock date.', 'lockDate');
  for (const key of ['creditDays', 'quoteDays'] as const) {
    if (!Number.isInteger(next[key]) || next[key] < 0 || next[key] > 3650) throw new AppError('Enter the number of days as a whole number.', key);
  }
  for (const key of ['ewayInside', 'ewayOutside'] as const) {
    if (!Number.isInteger(next[key]) || next[key] < 0 || next[key] > 1e12) throw new AppError('Enter the e-Way bill limit in rupees.', key);
  }
  next.backupKeep = Math.min(365, Math.max(3, Math.round(next.backupKeep) || 30));
  next.refFields = next.refFields.map((f) => ({ ...f, label: f.label.trim() })).filter((f) => f.label);
  if (next.auditorEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(next.auditorEmail.trim())) {
    throw new AppError("The auditor's email address does not look right.", 'auditorEmail');
  }
  writeSetting(db, 'prefs', next);
  // Only settings that affect the books belong in the edit log.
  const important = (p: Preferences) => ({ 'Books start from': p.booksFrom, 'Books locked up to': p.lockDate, 'Closing stock method': p.stockMode });
  const changes = diff(important(before), important(next));
  if (changes.length) audit(db, 'edited', 'settings', null, 'Accounting settings', changes);
  return next;
}

/* ------------------------------ Numbering ------------------------------ */

interface StoredSeries { format: string; start: Record<string, number> }

function storedSeries(db: Db): Partial<Record<VoucherType, StoredSeries>> {
  return readSetting(db, 'series') ?? {};
}

export function seriesFormat(db: Db, type: VoucherType): string {
  return storedSeries(db)[type]?.format ?? VOUCHERS[type].format.replace('{P}', companyPrefix(getCompany(db).name));
}

/** The next free number for this kind of document in the financial year of `date`. */
export function nextNumber(db: Db, type: VoucherType, date: ISODate): { number: string; seq: number } {
  const fy = fyOf(date);
  const format = seriesFormat(db, type);
  const highest = db.value<number | null>('SELECT MAX(seq) FROM vouchers WHERE type = ? AND fy = ?', type, fy) ?? 0;
  let seq = Math.max(highest + 1, storedSeries(db)[type]?.start[fy] ?? 1);
  // Step over numbers that were typed in by hand.
  for (;;) {
    const number = formatNumber(format, fy, seq, date);
    if (!db.get('SELECT 1 FROM vouchers WHERE type = ? AND fy = ? AND number = ?', type, fy, number)) return { number, seq };
    seq++;
  }
}

export const seqOf = (db: Db, type: VoucherType, date: ISODate, number: string): number | null =>
  parseSeq(seriesFormat(db, type), fyOf(date), number);

export function listSeries(db: Db, date: ISODate): SeriesSetting[] {
  return VOUCHER_TYPES.map((type) => {
    const n = nextNumber(db, type, date);
    return { type, format: seriesFormat(db, type), next: n.seq, preview: n.number };
  });
}

export function saveSeries(db: Db, type: VoucherType, date: ISODate, format: string, next: number): SeriesSetting {
  const clean = format.trim();
  const problem = formatProblem(clean, VOUCHERS[type].gstNumber);
  if (problem) throw new AppError(problem, 'format');
  if (!Number.isInteger(next) || next < 1 || next > 999_999) throw new AppError('The next number must be a whole number, 1 or more.', 'next');
  const fy = fyOf(date);
  const highest = db.value<number | null>('SELECT MAX(seq) FROM vouchers WHERE type = ? AND fy = ?', type, fy) ?? 0;
  if (next <= highest) {
    throw new AppError(`Number ${highest} is already used this financial year, so the next number must be at least ${highest + 1}.`, 'next');
  }
  const before = { Format: seriesFormat(db, type), 'Next number': String(nextNumber(db, type, date).seq) };
  const all = storedSeries(db);
  all[type] = { format: clean, start: { ...all[type]?.start, [fy]: next } };
  writeSetting(db, 'series', all);
  if (type === 'invoice') writeSetting(db, 'numberChecked', true);
  const changes = diff(before, { Format: clean, 'Next number': String(next) });
  if (changes.length) audit(db, 'edited', 'numbering', null, VOUCHERS[type].plural, changes);
  const n = nextNumber(db, type, date);
  return { type, format: clean, next: n.seq, preview: n.number };
}
