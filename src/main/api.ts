import path from 'node:path';
import { fyOf, isISODate, shiftFy, today, type FY, type ISODate } from '@shared/dates';
import { EWAY_PORTAL, type EwayDetails } from '@shared/eway';
import { inr } from '@shared/money';
import { reportHtml, type CopyKind } from '@shared/print';
import type { Company, Preferences, ReportParams, Template, VoucherFilter, VoucherInput, VoucherType } from '@shared/types';
import { companyPrefix, PRINTABLE_DOCS, VOUCHERS } from '@shared/vouchers';
import type { Companies } from './companies';
import { AppError } from './db';
import { createPack, packPreview, type PackOptions, type PackResult } from './export/auditor';
import {
  documentName, exportRoot, invoiceBank, isLandscape, reportName, saveDocument, saveReport, voucherPage, type DocFormat, type ReportFormat, type Signer,
} from './export/documents';
import type { Printer } from './printer';
import { listAudit } from './services/audit';
import { autoBackup, backupFolders, fullBackup, lastBackupAt, listBackups, stampNow } from './services/backup';
import { dashboard, fundsOverview, reconciliation, setCleared } from './services/dashboard';
import { addAttachments, attachmentFile, ATTACHMENT_EXTENSIONS, freePath, removeAttachment, removeStored, writeSafely } from './services/files';
import { clearEwayNumber, ewayFilePath, ewayView, makeEwayFile, saveEwayDetails, setEwayNumber, skipEway } from './services/eway';
import { gstEntryPreview, postGstEntry } from './services/gstEntry';
import { importTemplate, runImport } from './services/importer';
import {
  getParty, listItems, listLedgers, listParties, removeItem, removeLedger, removeParty, saveItem, saveLedger, saveOpenings, saveParty,
  type ItemInput, type LedgerInput, type PartyInput,
} from './services/masters';
import { runReport } from './services/reports';
import { getCompany, getPrefs, listSeries, nextNumber, saveCompany, savePrefs, saveSeries } from './services/settings';
import { listStockValues, removeStockValue, saveStockValue, stockMoves } from './services/stock';
import { listTemplates, removeTemplate, saveTemplate, setDefaultTemplate } from './services/templates';
import {
  applyCredit, cancelVoucher, getVoucher, listVouchers, openBills, openCredits, removeAllocation, removeVoucher, restoreVoucher, saveVoucher,
} from './services/vouchers';
import { createSigner, listCertificates } from './sign';

/** The parts of Windows the app needs. Kept separate so everything else can be tested without a window. */
export interface Desktop {
  version: string;
  chooseFiles(title: string, extensions: string[], multiple: boolean): Promise<string[]>;
  chooseFolder(title: string, start: string): Promise<string | null>;
  chooseSave(title: string, suggested: string, extension: string): Promise<string | null>;
  openPath(target: string): Promise<void>;
  reveal(target: string): void;
  openUrl(url: string): Promise<void>;
  /** Puts a file on the clipboard, so it can be pasted into WhatsApp or an email. */
  copyFile(target: string): Promise<void>;
  setDirty(dirty: boolean): void;
  progress(data: { done: number; total: number; label: string }): void;
}

export interface DocRequest { templateId?: number | null; copies?: CopyKind[] }

const DOC_EXT: Record<DocFormat, true> = { pdf: true, xlsx: true, png: true };
const REPORT_EXT: Record<ReportFormat, true> = { pdf: true, xlsx: true, csv: true };

export function createApi(companies: Companies, printer: Printer, desk: Desktop) {
  const session = () => {
    if (!companies.session) throw new AppError('No company is open. Please restart the software.');
    return companies.session;
  };
  const db = () => session().db;
  /** Only files this software has just made (or chosen by the person) can be opened from the screens. */
  const known = new Set<string>();
  const remember = (file: string): string => { known.add(path.resolve(file)); return file; };
  const check = (file: string): string => {
    const full = path.resolve(file);
    if (!known.has(full)) throw new AppError('This file can no longer be opened from here.');
    return full;
  };
  const docFormat = (f: DocFormat): DocFormat => { if (!DOC_EXT[f]) throw new AppError('Unknown file type.'); return f; };
  const reportFormat = (f: ReportFormat): ReportFormat => { if (!REPORT_EXT[f]) throw new AppError('Unknown file type.'); return f; };

  /** Invoices are digitally signed when that is switched on in Settings. */
  const signerFor = async (id: number, format: DocFormat, force = false): Promise<Signer | null> => {
    const prefs = getPrefs(db());
    if (format !== 'pdf' || !prefs.signCert || !(prefs.signAlways || force)) return null;
    const v = getVoucher(db(), id);
    if (!PRINTABLE_DOCS.includes(v.type) || v.status !== 'active') return null;
    const company = getCompany(db());
    return createSigner(prefs.signCert, company.name, company.city);
  };
  const exportDoc = async (id: number, format: DocFormat, opt: DocRequest & { file?: string; sign?: boolean } = {}): Promise<string> =>
    remember(await saveDocument(session(), printer, id, docFormat(format), { ...opt, signer: await signerFor(id, format, opt.sign) }));

  const snapshot = () => {
    const s = session();
    const prefs = getPrefs(s.db);
    const now = today();
    const first = s.db.value<string | null>('SELECT MIN(fy) FROM vouchers') ?? fyOf(now);
    const last = s.db.value<string | null>('SELECT MAX(fy) FROM vouchers') ?? fyOf(now);
    const years: FY[] = [];
    const end = [last, fyOf(now)].sort().pop()!;
    for (let fy = [first, fyOf(prefs.booksFrom), fyOf(now)].sort()[0]; fy <= end && years.length < 40; fy = shiftFy(fy, 1)) years.push(fy);
    return {
      version: desk.version, companyId: s.id, demo: s.demo, company: getCompany(s.db), prefs, today: now, fy: fyOf(now), years: years.reverse(),
      prefix: companyPrefix(getCompany(s.db).name), bank: invoiceBank(s.db), templates: listTemplates(s.db), companies: companies.list(),
      exportFolder: exportRoot(s), backupFolder: backupFolders(companies.place)[0], lastBackup: lastBackupAt(s.db),
    };
  };

  return {
    app: {
      /** False on a new computer, until the first company is set up. */
      ready: () => !!companies.session,
      state: snapshot,
      setDirty: (dirty: boolean) => desk.setDirty(!!dirty),
      open: (file: string) => desk.openPath(check(file)),
      reveal: (file: string) => desk.reveal(check(file)),
      copyFile: (file: string) => desk.copyFile(check(file)),
      openFolder: async (which: 'exports' | 'backups') => {
        const folder = which === 'backups' ? backupFolders(companies.place)[0] : exportRoot(session());
        await desk.openPath(folder);
      },
      chooseFolder: (title: string, start: string) => desk.chooseFolder(String(title).slice(0, 100), start),
    },

    companies: {
      open: (id: string) => { companies.open(id); return snapshot(); },
      create: (input: Partial<Company> & { name: string }) => { companies.create(input); return snapshot(); },
      demo: () => { companies.createDemo(); return snapshot(); },
      /** Sets up the first company from a backup. False when no file was chosen. */
      fromBackup: async () => {
        const source = (await desk.chooseFiles('Choose a backup from your other computer', ['zip', 'sqlite'], false))[0];
        if (!source) return false;
        await companies.createFromBackup(source);
        return true;
      },
      remove: (id: string) => ({ keptAt: companies.remove(id) }),
    },

    settings: {
      saveCompany: (patch: Partial<Company>) => {
        const saved = saveCompany(db(), patch);
        companies.syncName();
        return saved;
      },
      savePrefs: (patch: Partial<Preferences>) => savePrefs(db(), patch),
      series: (date: ISODate) => listSeries(db(), isISODate(date) ? date : today()),
      saveSeries: (type: VoucherType, date: ISODate, format: string, next: number) => saveSeries(db(), type, date, format, next),
      nextNumber: (type: VoucherType, date: ISODate) => nextNumber(db(), type, isISODate(date) ? date : today()).number,
      certificates: () => listCertificates(),
    },

    masters: {
      all: () => ({ ledgers: listLedgers(db()), parties: listParties(db()), items: listItems(db()) }),
      saveLedger: (input: LedgerInput) => saveLedger(db(), input),
      removeLedger: (id: number) => removeLedger(db(), id),
      saveOpenings: (rows: { id: number; opening: number }[]) => saveOpenings(db(), rows),
      saveParty: (input: PartyInput) => saveParty(db(), input),
      removeParty: (id: number) => removeParty(db(), id),
      saveItem: (input: ItemInput) => saveItem(db(), input),
      removeItem: (id: number) => removeItem(db(), id),
      itemMoves: (id: number) => stockMoves(db(), id),
      stockValues: () => listStockValues(db()),
      saveStockValue: (date: ISODate, value: number) => saveStockValue(db(), date, value),
      removeStockValue: (date: ISODate) => removeStockValue(db(), date),
    },

    vouchers: {
      list: (filter: VoucherFilter) => listVouchers(db(), filter),
      get: (id: number) => getVoucher(db(), id),
      save: (input: VoucherInput) => saveVoucher(db(), input),
      cancel: (id: number, reason: string) => cancelVoucher(db(), id, reason),
      restore: (id: number) => restoreVoucher(db(), id),
      remove: (id: number) => {
        const files = removeVoucher(db(), id);
        removeStored(session().filesDir, files);
      },
      openBills: (partyId: number, side: 'receivable' | 'payable', except = 0) => openBills(db(), partyId, side, except),
      openCredits: (partyId: number, side: 'receivable' | 'payable') => openCredits(db(), partyId, side),
      applyCredit: (creditId: number, billId: number, amount: number) => applyCredit(db(), creditId, billId, amount),
      removeAllocation: (creditId: number, billId: number | null) => removeAllocation(db(), creditId, billId),
      history: (id: number) => listAudit(db(), { entity: 'voucher', entityId: id, limit: 100 }),
    },

    eway: {
      view: (id: number) => ewayView(db(), id),
      save: (id: number, details: EwayDetails) => saveEwayDetails(db(), id, details),
      /** One file for the government portal, from every document that is ready. */
      makeFile: (ids: number[]) => {
        const result = makeEwayFile(db(), exportRoot(session()), ids);
        if (result.file) remember(result.file);
        return result;
      },
      setNumber: (id: number, input: { number: string; madeOn: ISODate | ''; validTo: ISODate | '' }) => setEwayNumber(db(), id, input),
      clearNumber: (id: number) => clearEwayNumber(db(), id),
      skip: (id: number, reason: string) => skipEway(db(), id, reason),
      showFile: (id: number) => desk.reveal(ewayFilePath(db(), id)),
      openPortal: () => desk.openUrl(EWAY_PORTAL),
    },

    files: {
      choose: async (voucherId: number) => {
        const chosen = await desk.chooseFiles('Attach a bill or document', ATTACHMENT_EXTENSIONS, true);
        return chosen.length ? addAttachments(db(), session().filesDir, voucherId, chosen) : [];
      },
      pick: () => desk.chooseFiles('Attach a bill or document', ATTACHMENT_EXTENSIONS, true),
      add: (voucherId: number, paths: string[]) => addAttachments(db(), session().filesDir, voucherId, paths.filter((p) => typeof p === 'string' && path.isAbsolute(p))),
      open: async (id: number) => {
        const a = attachmentFile(db(), session().filesDir, id);
        if (!a) throw new AppError('This file could not be found. It may be in a backup.');
        await desk.openPath(a.file);
      },
      remove: (id: number) => removeAttachment(db(), session().filesDir, id),
    },

    templates: {
      save: (t: Partial<Template> & Pick<Template, 'name' | 'layout' | 'config'>) => saveTemplate(db(), t),
      remove: (id: number) => removeTemplate(db(), id),
      setDefault: (id: number) => setDefaultTemplate(db(), id),
    },

    docs: {
      html: (id: number, opt: DocRequest = {}) => voucherPage(db(), id, opt).html,
      save: (id: number, format: DocFormat, opt: DocRequest & { sign?: boolean } = {}) => exportDoc(id, format, opt),
      saveAs: async (id: number, format: DocFormat, opt: DocRequest & { sign?: boolean } = {}) => {
        const name = documentName(db(), getVoucher(db(), id));
        const file = await desk.chooseSave('Save as', path.join(exportRoot(session()), `${name}.${docFormat(format)}`), format);
        return file ? exportDoc(id, format, { ...opt, file }) : null;
      },
      saveMany: async (ids: number[], format: DocFormat) => {
        let last = '';
        for (const [i, id] of ids.entries()) {
          desk.progress({ done: i, total: ids.length, label: getVoucher(db(), id).number });
          last = await exportDoc(id, format);
        }
        desk.progress({ done: ids.length, total: ids.length, label: 'Done' });
        return { count: ids.length, last };
      },
      print: async (id: number, opt: DocRequest = {}) => printer.print(voucherPage(db(), id, opt).html),
      copy: async (id: number, format: DocFormat, opt: DocRequest = {}) => {
        const file = await exportDoc(id, format, opt);
        await desk.copyFile(file);
        return file;
      },
      /** Saves the PDF, copies it, and opens the chat or email with the message filled in. Nothing is sent by itself. */
      share: async (id: number, by: 'whatsapp' | 'email', opt: DocRequest = {}) => {
        const v = getVoucher(db(), id);
        const company = getCompany(db());
        const party = v.partyId ? getParty(db(), v.partyId) : null;
        const kind = VOUCHERS[v.type].title;
        const file = await exportDoc(id, 'pdf', opt);
        await desk.copyFile(file);
        const amount = v.type === 'receipt' || v.type === 'payment' ? v.amount : v.total;
        const message = `Dear ${party?.contact || v.partyName},\n\nPlease find attached ${kind} ${v.number} for ${inr(amount)}.\n\nThank you,\n${company.name}${company.phone ? `\n${company.phone}` : ''}`;
        if (by === 'whatsapp') {
          const digits = (party?.phone || v.billTo?.phone || '').split(/[,/;]/)[0].replace(/\D/g, '').replace(/^0+/, '');
          const phone = digits.length === 10 ? `91${digits}` : digits.length > 10 && digits.length <= 15 ? digits : '';
          await desk.openUrl(`https://wa.me/${phone}?text=${encodeURIComponent(message)}`);
        } else {
          await desk.openUrl(`mailto:${encodeURIComponent(party?.email ?? '').replace(/%40/g, '@')}?subject=${encodeURIComponent(`${kind} ${v.number} from ${company.name}`)}&body=${encodeURIComponent(message)}`);
        }
        return file;
      },
    },

    reports: {
      run: (id: string, params: ReportParams) => runReport(db(), id, params),
      save: async (id: string, params: ReportParams, format: ReportFormat) =>
        remember(await saveReport(session(), printer, runReport(db(), id, params), reportFormat(format))),
      saveAs: async (id: string, params: ReportParams, format: ReportFormat) => {
        const report = runReport(db(), id, params);
        const file = await desk.chooseSave('Save as', path.join(exportRoot(session()), 'Reports', `${reportName(report)}.${reportFormat(format)}`), format);
        return file ? remember(await saveReport(session(), printer, report, format, file)) : null;
      },
      print: async (id: string, params: ReportParams) => {
        const report = runReport(db(), id, params);
        const landscape = isLandscape([report]);
        return printer.print(reportHtml([report], getCompany(db()), landscape), { report: true, landscape });
      },
    },

    dashboard: {
      get: (fy: FY) => dashboard(db(), fy, lastBackupAt(db())),
      funds: (fy: FY) => fundsOverview(db(), fy),
    },

    bank: {
      reconcile: (ledgerId: number, from: ISODate, asOf: ISODate, showMatched: boolean) => reconciliation(db(), ledgerId, from, asOf, showMatched),
      setCleared: (entryId: number, date: ISODate | null) => setCleared(db(), entryId, date),
    },

    gst: {
      entryPreview: (date: ISODate) => gstEntryPreview(db(), date),
      postEntry: (date: ISODate) => postGstEntry(db(), date),
    },

    auditor: {
      preview: (from: ISODate, to: ISODate) => packPreview(db(), from, to),
      create: async (opt: PackOptions): Promise<PackResult> => {
        const result = await createPack(session(), printer, opt, (done, total, label) => desk.progress({ done, total, label }));
        remember(result.folder);
        remember(result.zip);
        return result;
      },
      email: async (zip: string, period: string) => {
        const prefs = getPrefs(db());
        const company = getCompany(db());
        await desk.copyFile(check(zip));
        const subject = `${company.name}: accounts for ${period}`;
        const body = `Dear ${prefs.auditorName || 'Sir/Madam'},\n\nPlease find attached our accounts for ${period}. Please start with "0 Read me first.pdf", which lists everything in the pack.\n\nRegards,\n${company.name}${company.phone ? `\n${company.phone}` : ''}`;
        await desk.openUrl(`mailto:${encodeURIComponent(prefs.auditorEmail).replace(/%40/g, '@')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`);
      },
    },

    backup: {
      list: () => {
        const list = listBackups(companies.place);
        for (const b of list) remember(b.file);
        return list;
      },
      now: () => autoBackup(companies.place, true),
      full: async () => {
        const name = `${getCompany(db()).name} full backup ${stampNow()}`;
        const file = await desk.chooseSave('Save a full backup', path.join(backupFolders(companies.place)[0], `${name}.zip`), 'zip');
        if (!file) return null;
        await fullBackup(companies.place, file);
        return remember(file);
      },
      /** Pass a listed backup, or leave it out to choose a file. Returns null when nothing was chosen. */
      restore: async (file?: string) => {
        const source = file ? check(file) : (await desk.chooseFiles('Choose a backup to restore', ['zip', 'sqlite'], false))[0];
        if (!source) return null;
        return { keptAt: remember(await companies.restore(source)) };
      },
    },

    importer: {
      template: async () => {
        const file = freePath(exportRoot(session()), 'Import sheet', '.xlsx');
        writeSafely(file, await importTemplate());
        return remember(file);
      },
      check: async (file?: string) => {
        const source = file ? check(file) : (await desk.chooseFiles('Choose the filled Excel sheet', ['xlsx'], false))[0];
        if (!source) return null;
        return { file: remember(source), name: path.basename(source), result: await runImport(db(), source, false) };
      },
      run: async (file: string) => {
        const source = check(file);
        // A copy from just before, in case the sheet turns out to be wrong.
        if (!session().demo) autoBackup(companies.place, true);
        return runImport(db(), source, true);
      },
    },

    log: {
      list: (filter: { search?: string; limit?: number }) => listAudit(db(), { search: filter.search, limit: filter.limit }),
    },
  };
}

export type Api = ReturnType<typeof createApi>;
