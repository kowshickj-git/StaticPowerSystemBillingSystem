import fs from 'node:fs';
import path from 'node:path';
import type ExcelJS from 'exceljs';
import { describePeriod, formatDate, fyOf, fyRange, today, type ISODate } from '@shared/dates';
import { safeName } from '@shared/filenames';
import { inr } from '@shared/money';
import { reportHtml } from '@shared/print';
import type { Report, ReportRow, ReportSection, VoucherType } from '@shared/types';
import { VOUCHERS } from '@shared/vouchers';
import type { Session } from '../companies';
import { AppError, type Db } from '../db';
import { zipLib } from '../libs';
import type { Printer } from '../printer';
import { aboutSql } from '../schema';
import { cashBelowZero, openingDifference, profitAndLoss } from '../services/books';
import { attachmentFile, freePath, friendlyFileError, writeSafely } from '../services/files';
import { gstEntryPreview } from '../services/gstEntry';
import { runReport } from '../services/reports';
import { getCompany, getPrefs } from '../services/settings';
import { stockPositions } from '../services/stock';
import { getVoucher, numberGaps } from '../services/vouchers';
import { documentName, exportRoot, renderDocument } from './documents';
import { TALLY_HELP, tallyMasters, tallyVouchers } from './tally';
import { addReportSheet, newWorkbook, reportWorkbook, sectionTitle, workbookBytes } from './xlsx';

export interface PackPreview {
  period: string;
  counts: { type: VoucherType; label: string; count: number; total: number }[];
  turnover: number;
  grossProfit: number;
  netProfit: number;
  billsAttached: number;
  billsMissing: number;
  /** Things worth fixing before sending. */
  checks: { level: 'ok' | 'warn'; text: string; report?: string }[];
}

/** A period that is not over yet ends today, or on the last entry if one is dated later. */
export function packEnd(db: Db, from: ISODate, to: ISODate, on: ISODate = today()): ISODate {
  if (to <= on || from > on) return to;
  const last = db.value<string | null>('SELECT MAX(date) FROM vouchers WHERE date <= ?', to) ?? on;
  return last > on ? last : on;
}

export function packPreview(db: Db, from: ISODate, until: ISODate): PackPreview {
  if (from > until) throw new AppError('The start date is after the end date.', 'from');
  const to = packEnd(db, from, until);
  const posting = (Object.keys(VOUCHERS) as VoucherType[]).filter((t) => VOUCHERS[t].posts);
  const rows = new Map(db.all("SELECT type, COUNT(*) AS n, SUM(total) AS total FROM vouchers WHERE status = 'active' AND date BETWEEN ? AND ? GROUP BY type", from, to).map((r) => [r.type as VoucherType, r]));
  const pl = profitAndLoss(db, from, to);
  const bills = db.get(`SELECT COUNT(*) AS n, COALESCE(SUM(EXISTS (SELECT 1 FROM attachments a WHERE a.voucherId = v.id)), 0) AS attached
    FROM vouchers v WHERE v.status = 'active' AND v.type IN ('purchase', 'expense') AND v.date BETWEEN ? AND ?`, from, to)!;
  const checks: PackPreview['checks'] = [];
  const check = (bad: boolean, warning: string, fine: string, report?: string) => checks.push(bad ? { level: 'warn', text: warning, report } : { level: 'ok', text: fine });
  const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

  const missing = bills.n - bills.attached;
  check(missing > 0, `${plural(missing, 'purchase or expense', 'purchases and expenses')} without a bill copy attached`, 'Every purchase and expense has its bill attached', 'missing-bills');
  const gaps = numberGaps(db, 'invoice', fyOf(to), 8);
  check(gaps !== '', `Missing invoice numbers in FY ${fyOf(to)}: ${gaps}`, 'Invoice numbers have no gaps', 'document-numbers');
  const noHsn = db.value<number>(`SELECT COUNT(DISTINCT v.id) FROM vouchers v JOIN voucherItems i ON i.voucherId = v.id
    WHERE v.status = 'active' AND v.type IN ('invoice', 'credit_note') AND i.hsn = '' AND v.date BETWEEN ? AND ?`, from, to);
  check(noHsn > 0, `${plural(noHsn, 'invoice')} with no HSN/SAC code on some items`, 'Every item sold has an HSN/SAC code', 'gstr1');
  if (getPrefs(db).stockMode === 'auto') {
    const negative = [...stockPositions(db, to).values()].filter((s) => s.qty < 0).length;
    check(negative > 0, `${plural(negative, 'item')} sold without a purchase entry, so gross profit may look too high`, 'Stock quantities are all zero or more', 'stock-summary');
  }
  const short = cashBelowZero(db, from, to);
  check(short.length > 0, `${short.map((c) => `${c.name} goes below zero, first on ${formatDate(c.first)} (lowest ${inr(c.lowest)})`).join('. ')}. An entry or opening balance may be missing`,
    'Cash never goes below zero', 'cash-bank-book');
  const difference = openingDifference(db);
  check(difference !== 0, 'Opening balances do not agree yet (see the Balance Sheet)', 'Opening balances agree', 'balance-sheet');
  const suspense = db.value<number>(`SELECT COALESCE(SUM(l.opening), 0) + COALESCE((SELECT SUM(p.amount) FROM posted p JOIN ledgers x ON x.id = p.ledgerId WHERE x.grp = 'suspense' AND p.date <= ?), 0)
    FROM ledgers l WHERE l.grp = 'suspense'`, to);
  if (suspense) checks.push({ level: 'warn', text: 'There is money in Suspense that needs to be moved to the right account', report: 'trial-balance' });
  if (getCompany(db).gstin && to < today()) {
    const gst = gstEntryPreview(db, to);
    if (!gst.existing && gst.entries.length > 1) checks.push({ level: 'warn', text: `The month-end GST entry for ${gst.month} is not posted yet (optional)`, report: 'gstr3b' });
  }

  return {
    period: describePeriod(from, to),
    counts: posting.map((type) => ({ type, label: VOUCHERS[type].plural, count: rows.get(type)?.n ?? 0, total: rows.get(type)?.total ?? 0 })).filter((c) => c.count),
    turnover: pl.turnover, grossProfit: pl.grossProfit, netProfit: pl.netProfit, billsAttached: bills.attached, billsMissing: missing, checks,
  };
}

/** The reports in the books workbook, in the order an auditor reads them. */
const BOOK: string[] = [
  'profit-loss', 'balance-sheet', 'trial-balance', 'monthly-summary', 'sales-register', 'purchase-register', 'expense-register', 'cash-bank-book', 'money-flow',
  'day-book', 'entries', 'receivables', 'payables', 'itc-register', 'tds-register', 'eway-bills', 'customer-sales', 'item-sales', 'stock-summary', 'document-numbers', 'missing-bills', 'edit-log',
];

async function booksWorkbook(db: Db, from: ISODate, to: ISODate): Promise<Buffer> {
  const company = getCompany(db);
  const period = describePeriod(from, to);
  const wb = newWorkbook(company.name);
  const contents = wb.addWorksheet('Contents', { pageSetup: { paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
  contents.getColumn(1).width = 34;
  contents.getColumn(2).width = 52;
  contents.getColumn(3).width = 12;
  contents.addRow([company.name]).font = { name: 'Calibri', size: 16, bold: true };
  contents.addRow([`Books of account  |  ${period}`]).font = { name: 'Calibri', size: 12 };
  if (company.gstin) contents.addRow([`GSTIN: ${company.gstin}`]);
  contents.addRow([]);
  const head = contents.addRow(['Sheet', 'What it shows', 'Rows']);
  head.eachCell((c) => {
    c.font = { name: 'Calibri', bold: true, color: { argb: 'FFFFFFFF' } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2F3CA8' } };
  });
  for (const id of BOOK) {
    const report = runReport(db, id, { from, to });
    for (const s of report.sections) {
      const count = s.rows.filter((r) => r.kind !== 'total').length;
      // Leave out empty extra tables, but always include the main one.
      if (!count && s !== report.sections[0]) continue;
      const name = sectionTitle(report, s);
      const ws = addReportSheet(wb, shortName(id, s, report), name, report.period, s, company);
      const row = contents.addRow([{ text: ws.name, hyperlink: `#'${ws.name.replace(/'/g, "''")}'!A1` } as ExcelJS.CellHyperlinkValue, report.period === period ? name : `${name} (${report.period})`, count]);
      row.getCell(1).font = { name: 'Calibri', color: { argb: 'FF2F3CA8' }, underline: true };
    }
  }
  contents.views = [{ showGridLines: false }];
  return workbookBytes(wb);
}
function shortName(id: string, s: ReportSection, report: Report): string {
  if (id === 'cash-bank-book') return s.title;
  const base: Record<string, string> = {
    'profit-loss': 'P&L', 'sales-register': 'Sales', 'purchase-register': 'Purchases', 'expense-register': 'Expenses', 'itc-register': 'GST credit', 'tds-register': 'TDS',
    entries: 'All Entries', 'monthly-summary': 'Monthly Summary', 'customer-sales': 'Sales by Customer', 'item-sales': 'Sales by Item',
  };
  const title = base[id] ?? report.title;
  return s === report.sections[0] ? title : `${title} - ${s.title}`;
}

export interface PackOptions { from: ISODate; to: ISODate; documents: boolean; bills: boolean; tally: boolean }
export interface PackResult { folder: string; zip: string; files: number; size: number; problems: string[] }

/** Builds the folder and a ZIP of it, ready to email to the auditor. */
export async function createPack(s: Session, printer: Printer, opt: PackOptions, progress: (done: number, total: number, label: string) => void): Promise<PackResult> {
  const { db } = s;
  const { from } = opt;
  const to = packEnd(db, from, opt.to);
  const preview = packPreview(db, from, to);
  const company = getCompany(db);
  const base = freePath(path.join(exportRoot(s), 'Auditor Packs'), `${company.name} - Auditor Pack - ${preview.period}`, '.zip').replace(/\.zip$/, '');
  let folder = base;
  for (let n = 2; fs.existsSync(folder); n++) folder = `${base} (${n})`;
  const problems: string[] = [];
  const contents: ReportRow[] = [];
  const inside = (name: string, about: string) => contents.push({ cells: { name, about } });
  let files = 0;
  const save = (relative: string, data: Buffer | string) => {
    writeSafely(path.join(folder, relative), data);
    files++;
  };

  const documents = opt.documents
    ? db.all("SELECT id, type FROM vouchers WHERE type IN ('invoice', 'credit_note', 'debit_note') AND date BETWEEN ? AND ? ORDER BY type DESC, date, seq, id", from, to) : [];
  const bills = opt.bills
    ? db.all(`SELECT a.id, a.name, v.type, v.number, ${aboutSql('v')} AS about FROM attachments a JOIN vouchers v ON v.id = a.voucherId
        WHERE v.status = 'active' AND v.date BETWEEN ? AND ? ORDER BY v.type, v.date, v.id, a.id`, from, to) : [];
  const total = 5 + documents.length + bills.length + (opt.tally ? 1 : 0);
  let done = 0;
  const step = async (label: string) => {
    progress(done++, total, label);
    // Let the window repaint between steps.
    await new Promise((r) => setTimeout(r, 0));
  };

  try {
    fs.mkdirSync(folder, { recursive: true });
    await step('Books in Excel');
    save('1 Books of account.xlsx', await booksWorkbook(db, from, to));
    inside('1 Books of account.xlsx', 'Profit & Loss, Balance Sheet, Trial Balance, registers, cash and bank books, outstandings, stock and checks');

    await step('GST working papers');
    save('2 GSTR-1.xlsx', await workbookBytes(reportWorkbook(runReport(db, 'gstr1', { from, to }), company)));
    save('3 GSTR-3B and GST credit.xlsx', await workbookBytes((() => {
      const a = runReport(db, 'gstr3b', { from, to });
      const b = runReport(db, 'itc-register', { from, to });
      return reportWorkbook({ ...a, title: 'GST', sections: [...a.sections, ...b.sections] }, company);
    })()));
    inside('2 GSTR-1.xlsx', 'Sales tables in the same columns as the GST offline tool');
    inside('3 GSTR-3B and GST credit.xlsx', 'Tax summary and supplier bills to match with GSTR-2B');

    await step('Financial statements');
    const statements = ['profit-loss', 'balance-sheet', 'trial-balance'].map((id) => runReport(db, id, { from, to }));
    statements[0].sections = statements[0].sections.slice(0, 1);
    save('4 Financial statements.pdf', await printer.pdf(reportHtml(statements, company, true), { report: true, landscape: true }));
    inside('4 Financial statements.pdf', 'Profit & Loss, Balance Sheet and Trial Balance to print');

    if (opt.tally) {
      await step('Tally files');
      const v = tallyVouchers(db, from, to);
      save('Tally import/1 Tally masters.xml', tallyMasters(db));
      save('Tally import/2 Tally vouchers.xml', v.xml);
      save('Tally import/Read me.txt', TALLY_HELP.replace(/\n/g, '\r\n'));
      inside('Tally import', `Files for Tally's Import screen (${v.count} vouchers). Please try them on a copy first.`);
    }

    const used = new Set<string>();
    const unique = (dir: string, name: string, ext: string) => {
      for (let n = 1; ; n++) {
        const p = `${dir}/${safeName(name, 100)}${n > 1 ? ` (${n})` : ''}${ext}`;
        if (!used.has(p.toLowerCase())) { used.add(p.toLowerCase()); return p; }
      }
    };
    for (const d of documents) {
      const v = getVoucher(db, d.id);
      await step(`${VOUCHERS[v.type].label} ${v.number}`);
      const name = documentName(db, v);
      // Number first, so the folder sorts in number order whatever naming style is used.
      const ordered = name.startsWith(safeName(v.number)) ? name : `${safeName(v.number)}_${name}`;
      save(unique(VOUCHERS[v.type].plural, ordered, '.pdf'), await renderDocument(db, printer, v.id, 'pdf', { copies: ['none'] }));
    }
    for (const type of ['invoice', 'credit_note', 'debit_note'] as VoucherType[]) {
      const n = documents.filter((d) => d.type === type).length;
      if (n) inside(VOUCHERS[type].plural, `${n} PDF${n === 1 ? '' : 's'}${type === 'invoice' ? ' (cancelled ones are marked)' : ''}`);
    }

    for (const b of bills) {
      await step(`Bill: ${b.name}`);
      const file = attachmentFile(db, s.filesDir, b.id);
      if (!file) { problems.push(`The file "${b.name}" attached to ${b.number} could not be found.`); continue; }
      const ext = path.extname(b.name);
      const dir = `Attached bills/${VOUCHERS[b.type as VoucherType].plural}`;
      const target = path.join(folder, unique(dir, `${b.number} ${b.about} - ${path.basename(b.name, ext)}`, ext));
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(file.file, target);
      files++;
    }
    if (bills.length) inside('Attached bills', `${bills.length} supplier bill${bills.length === 1 ? '' : 's'} and other attachments, named after their entry`);

    await step('Cover page');
    const prefs = getPrefs(db);
    const money = (label: string, value: number): ReportRow => ({ cells: { label, value } });
    const cover: Report = {
      id: 'cover', title: 'Auditor Pack', period: preview.period,
      sections: [
        {
          id: 'summary', title: 'Summary',
          figures: [{ label: 'Turnover (before GST)', value: preview.turnover }, { label: 'Gross profit', value: preview.grossProfit }, { label: 'Net profit', value: preview.netProfit }],
          columns: [{ key: 'label', label: 'Entries in this period', width: 40 }, { key: 'count', label: 'Number', type: 'int', width: 12 }, { key: 'value', label: 'Amount', type: 'money', width: 20 }],
          rows: preview.counts.map((c) => ({ cells: { ...money(c.label, c.total).cells, count: c.count } })),
        },
        { id: 'contents', title: 'What is in this pack', columns: [{ key: 'name', label: 'File or folder', width: 30 }, { key: 'about', label: 'Contents', width: 60 }], rows: contents },
        {
          id: 'checks', title: 'Checks made', columns: [{ key: 'result', label: 'Result', width: 14 }, { key: 'text', label: 'Check', width: 76 }],
          rows: [...preview.checks.map((c) => ({ cells: { result: c.level === 'ok' ? 'OK' : 'Please note', text: c.text } })), ...problems.map((text) => ({ cells: { result: 'Please note', text } }))],
          notes: [`Prepared on ${formatDate(today())}${prefs.auditorName ? ` for ${prefs.auditorName}` : ''}. Figures come from the books as they stood then and are unaudited.`,
            ...(from === fyRange(fyOf(from)).from ? [] : ['The Balance Sheet shows the position on the last day. Profit & Loss covers only this period.'])],
        },
      ],
    };
    save('0 Read me first.pdf', await printer.pdf(reportHtml([cover], company, false), { report: true }));

    await step('Making the ZIP file');
    const zip = new (zipLib())();
    const root = path.basename(folder);
    const walk = (dir: string) => {
      for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, f.name);
        if (f.isDirectory()) walk(full);
        else zip.file(`${root}/${path.relative(folder, full).replace(/\\/g, '/')}`, fs.readFileSync(full));
      }
    };
    walk(folder);
    const bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 5 } });
    const zipFile = `${folder}.zip`;
    writeSafely(zipFile, bytes);
    progress(total, total, 'Done');
    return { folder, zip: zipFile, files, size: bytes.length, problems };
  } catch (e) {
    fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    throw friendlyFileError(e, folder);
  }
}
