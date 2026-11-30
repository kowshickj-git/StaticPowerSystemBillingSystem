import path from 'node:path';
import { buildFileName, type FileNameInfo } from '@shared/filenames';
import {
  buildPrintModel, documentHtml, printableFromVoucher, reportCsv, reportHtml, voucherHtml, type CopyKind, type DigitalMark, type PrintSource,
} from '@shared/print';
import type { Ledger, Report, Voucher } from '@shared/types';
import { PRINTABLE_DOCS, VOUCHERS } from '@shared/vouchers';
import type { Session } from '../companies';
import type { Db } from '../db';
import type { Printer } from '../printer';
import { AppError } from '../db';
import { freePath, writeSafely } from '../services/files';
import { listLedgers } from '../services/masters';
import { getCompany, getPrefs } from '../services/settings';
import { getTemplate } from '../services/templates';
import { getVoucher } from '../services/vouchers';
import { invoiceWorkbook, reportWorkbook, workbookBytes } from './xlsx';

export type DocFormat = 'pdf' | 'xlsx' | 'png';
export type ReportFormat = 'pdf' | 'xlsx' | 'csv';
/** Signs a finished PDF. Passed in, because it needs Windows. */
export interface Signer { mark: DigitalMark; sign(pdf: Buffer): Promise<Buffer> }

export interface DocOptions {
  templateId?: number | null;
  copies?: CopyKind[];
  signer?: Signer | null;
}

export const invoiceBank = (db: Db): Ledger | null => {
  const id = getPrefs(db).invoiceBankId;
  const banks = listLedgers(db).filter((l) => (l.grp === 'bank' || l.grp === 'bank_od') && l.accountNo);
  return banks.find((l) => l.id === id) ?? banks[0] ?? null;
};

function sourceFor(db: Db, v: Voucher, templateId?: number | null): Omit<PrintSource, 'copy'> {
  return {
    company: getCompany(db), prefs: getPrefs(db), template: getTemplate(db, templateId ?? v.templateId), bank: invoiceBank(db), doc: printableFromVoucher(v),
  };
}
export const usesTemplates = (v: Pick<Voucher, 'type'>): boolean => PRINTABLE_DOCS.includes(v.type);

/** The page shown on screen, printed and saved as a PDF. They are all the same page. */
export function voucherPage(db: Db, id: number, opt: DocOptions = {}): { html: string; voucher: Voucher } {
  const voucher = getVoucher(db, id);
  const html = usesTemplates(voucher)
    ? documentHtml({ ...sourceFor(db, voucher, opt.templateId), digital: opt.signer?.mark }, opt.copies?.length ? opt.copies : ['original'])
    : voucherHtml(voucher, getCompany(db), getTemplate(db).config.accent);
  return { html, voucher };
}

export function fileInfo(v: Voucher): FileNameInfo {
  return {
    number: v.number, party: v.partyName, date: v.date, fy: v.fy, item: v.lines[0]?.name ?? VOUCHERS[v.type].label,
    type: VOUCHERS[v.type].label, totalRupees: v.total / 100,
  };
}
export const documentName = (db: Db, v: Voucher): string => buildFileName(getPrefs(db).filePattern, fileInfo(v));

export const exportRoot = (s: Session): string => getPrefs(s.db).exportFolder || s.outDir;
/** For example: <exports>\FY 2026-27\Invoices */
export const documentFolder = (s: Session, v: Voucher): string => path.join(exportRoot(s), `FY ${v.fy}`, VOUCHERS[v.type].plural);

export async function renderDocument(db: Db, printer: Printer, id: number, format: DocFormat, opt: DocOptions = {}): Promise<Buffer> {
  if (format === 'xlsx') {
    const voucher = getVoucher(db, id);
    if (!usesTemplates(voucher)) throw new AppError(`Excel is available for invoices and other bills. Please save this ${VOUCHERS[voucher.type].label.toLowerCase()} as a PDF.`);
    const src = sourceFor(db, voucher, opt.templateId);
    const model = buildPrintModel({ ...src, copy: opt.copies?.[0] ?? 'original' });
    return workbookBytes(invoiceWorkbook(model, src.template.layout, model.totals.total));
  }
  const { html } = voucherPage(db, id, opt);
  if (format === 'png') return printer.png(html);
  const pdf = await printer.pdf(html);
  return opt.signer ? opt.signer.sign(pdf) : pdf;
}

/** Saves a document under its automatic name, or to `file` when the person chose one. */
export async function saveDocument(s: Session, printer: Printer, id: number, format: DocFormat, opt: DocOptions & { file?: string } = {}): Promise<string> {
  const data = await renderDocument(s.db, printer, id, format, opt);
  const v = getVoucher(s.db, id);
  const file = opt.file ?? freePath(documentFolder(s, v), documentName(s.db, v), `.${format}`);
  writeSafely(file, data);
  return file;
}

/* ------------------------------ Reports ------------------------------ */

export const isLandscape = (reports: Report[]): boolean => reports.some((r) => r.sections.some((x) => x.landscape));
export const reportName = (r: Report): string => {
  const subject = r.id === 'ledger' || r.id === 'statement' ? ` - ${r.sections[0].title.replace(/^Statement: /, '')}` : '';
  return `${r.title}${subject} - ${r.period}`;
};

export async function renderReport(db: Db, printer: Printer, report: Report, format: ReportFormat): Promise<Buffer> {
  const company = getCompany(db);
  if (format === 'csv') return Buffer.from(reportCsv(report), 'utf8');
  if (format === 'xlsx') return workbookBytes(reportWorkbook(report, company));
  const landscape = isLandscape([report]);
  return printer.pdf(reportHtml([report], company, landscape), { report: true, landscape });
}

export async function saveReport(s: Session, printer: Printer, report: Report, format: ReportFormat, file?: string): Promise<string> {
  const data = await renderReport(s.db, printer, report, format);
  const target = file ?? freePath(path.join(exportRoot(s), 'Reports'), reportName(report), `.${format}`);
  writeSafely(target, data);
  return target;
}
