import type ExcelJS from 'exceljs';
import { formatDate, isISODate, parseDate, toISO, type ISODate } from '@shared/dates';
import { cleanGstin, findState, stateFromGstin } from '@shared/gst';
import { parseNumber, toPaise } from '@shared/money';
import type { DocLine, Party, PartyKind } from '@shared/types';
import { AppError, type Db } from '../db';
import { excelLib } from '../libs';
import { listItems, listLedgers, listParties, saveItem, saveParty } from './masters';
import { getPrefs } from './settings';
import { openBills, saveVoucher } from './vouchers';

/* ------------------------------ The blank sheet ------------------------------ */

interface Field { key: string; label: string; must?: boolean; width?: number; note?: string; alias?: string[] }
interface SheetDef { name: string; about: string; fields: Field[]; example: (string | number)[] }

const PARTY_FIELDS: Field[] = [
  { key: 'name', label: 'Name', must: true, width: 34, alias: ['customer', 'customername', 'supplier', 'suppliername', 'party', 'partyname'] },
  { key: 'gstin', label: 'GSTIN', width: 20, alias: ['gst', 'gstno', 'gstnumber', 'gstinuin'] },
  { key: 'state', label: 'State', width: 18, note: 'Needed only when there is no GSTIN' },
  { key: 'address', label: 'Address', width: 40 }, { key: 'city', label: 'City', width: 16 }, { key: 'pincode', label: 'PIN code', width: 11, alias: ['pin', 'pincode'] },
  { key: 'phone', label: 'Phone', width: 16, alias: ['mobile', 'phoneno', 'mobileno'] }, { key: 'email', label: 'Email', width: 24 }, { key: 'contact', label: 'Contact person', width: 20 },
  { key: 'creditDays', label: 'Credit days', width: 12 },
  { key: 'opening', label: 'Opening balance', width: 16, note: 'What they owed you (or you owed them) when the books start' },
];
const SETTLE = (verb: string): Field[] => [
  { key: 'paid', label: `Amount ${verb}`, width: 16, note: 'Optional. Put it on the first row of each bill.', alias: [`amt${verb}`] },
  { key: 'paidOn', label: `${verb === 'received' ? 'Received' : 'Paid'} on`, width: 13 },
  { key: 'account', label: verb === 'received' ? 'Received in' : 'Paid from', width: 18, note: 'The exact name of your cash or bank account' },
];
const LINE_FIELDS: Field[] = [
  { key: 'item', label: 'Item', must: true, width: 36, alias: ['description', 'descriptionofgoods', 'itemname', 'product'] },
  { key: 'hsn', label: 'HSN/SAC', width: 11, alias: ['hsn', 'sac', 'hsncode'] }, { key: 'qty', label: 'Quantity', must: true, width: 10, alias: ['qty'] },
  { key: 'unit', label: 'Unit', width: 8 }, { key: 'rate', label: 'Rate', must: true, width: 13, note: 'Before GST', alias: ['price', 'unitprice'] },
  { key: 'discount', label: 'Discount %', width: 11, alias: ['discount', 'disc'] }, { key: 'gst', label: 'GST %', must: true, width: 8, note: 'For example 18', alias: ['gst', 'gstrate', 'tax', 'taxrate'] },
];

export const IMPORT_SHEETS: SheetDef[] = [
  { name: 'Customers', about: 'One row for each customer', fields: PARTY_FIELDS, example: ['Example Hospital', '', 'Tamil Nadu', '12, Main Road', 'Chennai', '600001', '9800000000', '', 'Mr. Kumar', 30, 25000] },
  { name: 'Suppliers', about: 'One row for each supplier', fields: PARTY_FIELDS, example: ['Example Batteries', '', 'Karnataka', '', 'Bengaluru', '', '', '', '', 30, 40000] },
  {
    name: 'Items', about: 'One row for each product or service',
    fields: [
      { key: 'name', label: 'Name', must: true, width: 36, alias: ['item', 'itemname', 'product'] }, { key: 'kind', label: 'Goods or Service', width: 16, alias: ['type'] },
      { key: 'hsn', label: 'HSN/SAC', width: 11, alias: ['hsn', 'sac', 'hsncode'] }, { key: 'unit', label: 'Unit', width: 8 },
      { key: 'sale', label: 'Selling price', width: 14, note: 'Before GST', alias: ['saleprice', 'sellingrate', 'rate'] }, { key: 'purchase', label: 'Purchase price', width: 14, note: 'Before GST', alias: ['purchaserate', 'cost'] },
      { key: 'gst', label: 'GST %', width: 8, alias: ['gst', 'gstrate', 'tax', 'taxrate'] }, { key: 'track', label: 'Track stock', width: 12, note: 'Yes or No' },
      { key: 'qty', label: 'Opening quantity', width: 16, alias: ['openingqty', 'openingstock'] }, { key: 'cost', label: 'Opening rate', width: 13, note: 'Cost of one unit' },
      { key: 'reorder', label: 'Reorder level', width: 13 },
    ],
    example: ['5 kVA Online UPS', 'Goods', '8504', 'nos', 45000, 34000, 18, 'Yes', 4, 34000, 2],
  },
  {
    name: 'Sales', about: 'Invoices you have already made. Use one row per item, and repeat the invoice number for more items.',
    fields: [
      { key: 'number', label: 'Invoice no.', must: true, width: 18, alias: ['invoiceno', 'invoicenumber', 'billno'] }, { key: 'date', label: 'Date', must: true, width: 13, alias: ['invoicedate', 'dated'] },
      { key: 'party', label: 'Customer', must: true, width: 34, alias: ['customername', 'party', 'partyname', 'name'] }, { key: 'gstin', label: 'GSTIN', width: 20, alias: ['gst', 'gstno', 'gstinuin'] },
      { key: 'state', label: 'State', width: 18 }, ...LINE_FIELDS.map((f) => (f.key === 'gst' ? { ...f, alias: ['gstrate', 'tax', 'taxrate', 'gstpercent'] } : f)), ...SETTLE('received'),
    ],
    example: ['SPS/26-27/74', '05-10-2026', 'Example Hospital', '', 'Tamil Nadu', '5 kVA Online UPS', '8504', 2, 'nos', 45000, 0, 18, 106200, '20-10-2026', 'Example Bank'],
  },
  {
    name: 'Purchases', about: 'Supplier bills. Use one row per item, and repeat the bill number for more items.',
    fields: [
      { key: 'number', label: 'Supplier bill no.', must: true, width: 18, alias: ['billno', 'billnumber', 'invoiceno', 'supplierbillno'] }, { key: 'date', label: 'Date', must: true, width: 13, alias: ['billdate'] },
      { key: 'party', label: 'Supplier', must: true, width: 34, alias: ['suppliername', 'party', 'partyname', 'name'] }, { key: 'gstin', label: 'GSTIN', width: 20, alias: ['gst', 'gstno', 'gstinuin'] },
      { key: 'state', label: 'State', width: 18 }, ...LINE_FIELDS.map((f) => (f.key === 'gst' ? { ...f, alias: ['gstrate', 'tax', 'taxrate', 'gstpercent'] } : f)),
      { key: 'itc', label: 'Claim GST credit', width: 16, note: 'Yes or No. Yes needs a GSTIN.' }, ...SETTLE('paid'),
    ],
    example: ['INV-1001', '02-10-2026', 'Example Batteries', '', 'Karnataka', '12 V 42 Ah Battery', '8507', 20, 'nos', 3200, 0, 18, 'No', '', '', ''],
  },
];

export async function importTemplate(): Promise<Buffer> {
  const wb = new (excelLib().Workbook)();
  wb.creator = 'Static Power System Billing Software';
  const help = wb.addWorksheet('Read me', { views: [{ showGridLines: false }] });
  help.getColumn(1).width = 20;
  help.getColumn(2).width = 110;
  help.addRow(['Importing from Excel']).font = { size: 16, bold: true };
  for (const t of [
    'Fill in only the sheets you need and leave the others empty. Then choose this file in Settings > Import.',
    'Columns marked * must be filled in. Columns can be in any order. Type dates as 06-10-2026.',
    'You will see a full check before anything is saved. If one row has a mistake, nothing is imported.',
    'Entries already in the software are skipped, so you can safely import the same file again.',
    'Past invoices: enter all of them from 1 April to get the full yearly turnover. New invoices continue after the highest number.',
  ]) help.addRow(['', t]).getCell(2).alignment = { wrapText: true };
  help.addRow([]);
  help.addRow(['Sheet', 'An example row']).font = { bold: true };
  for (const s of IMPORT_SHEETS) {
    help.addRow([s.name, s.fields.map((f, i) => (s.example[i] === '' ? null : `${f.label}: ${s.example[i]}`)).filter(Boolean).join('  |  ')]).getCell(2).alignment = { wrapText: true, vertical: 'top' };
  }
  for (const s of IMPORT_SHEETS) {
    const ws = wb.addWorksheet(s.name, { views: [{ state: 'frozen', ySplit: 1 }] });
    const head = ws.addRow(s.fields.map((f) => (f.must ? `${f.label} *` : f.label)));
    s.fields.forEach((f, i) => {
      const cell = head.getCell(i + 1);
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: f.must ? 'FF2F3CA8' : 'FF5B6478' } };
      if (f.note) cell.note = f.note;
      const col = ws.getColumn(i + 1);
      col.width = f.width ?? 14;
      // Text columns keep leading zeros and stop long numbers turning into 3.3E+14.
      if (['gstin', 'hsn', 'number', 'phone', 'pincode', 'date', 'paidOn'].includes(f.key)) col.numFmt = '@';
    });
  }
  return Buffer.from((await wb.xlsx.writeBuffer()) as ArrayBuffer);
}

/* ------------------------------ Reading a filled sheet ------------------------------ */

type Raw = Record<string, string | number | Date | null>;
interface ReadRow { sheet: string; row: number; data: Raw }
export interface ImportIssue { sheet: string; row: number; message: string }
export interface ImportResult {
  customers: number; suppliers: number; items: number; sales: number; purchases: number; receipts: number; payments: number;
  skipped: ImportIssue[];
  errors: ImportIssue[];
}

const squash = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '');

function cellValue(v: ExcelJS.CellValue): string | number | Date | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string') return v.trim() || null;
  if (typeof v === 'number' || v instanceof Date) return v;
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if ('result' in v) return cellValue(v.result as ExcelJS.CellValue);
  if ('richText' in v) return v.richText.map((t) => t.text).join('').trim() || null;
  if ('text' in v) return String(v.text).trim() || null;
  return null;
}

async function readWorkbook(file: string): Promise<ReadRow[]> {
  const wb = new (excelLib().Workbook)();
  try {
    await wb.xlsx.readFile(file);
  } catch {
    throw new AppError('This file could not be read. Please save it as an Excel workbook (.xlsx) and try again.');
  }
  const out: ReadRow[] = [];
  let matched = 0;
  for (const def of IMPORT_SHEETS) {
    const ws = wb.worksheets.find((s) => squash(s.name) === squash(def.name));
    if (!ws) continue;
    matched++;
    const columns = new Map<number, string>();
    ws.getRow(1).eachCell((cell, col) => {
      const head = squash(String(cellValue(cell.value) ?? ''));
      const taken = new Set(columns.values());
      const f = def.fields.find((x) => !taken.has(x.key) && squash(x.label) === head) ?? def.fields.find((x) => !taken.has(x.key) && x.alias?.includes(head));
      if (f) columns.set(col, f.key);
    });
    const found = new Set(columns.values());
    const lacking = def.fields.filter((f) => f.must && !found.has(f.key));
    const rows: ReadRow[] = [];
    ws.eachRow((row, n) => {
      if (n === 1) return;
      const data: Raw = {};
      for (const [col, key] of columns) data[key] = cellValue(row.getCell(col).value);
      if (Object.values(data).some((x) => x !== null)) rows.push({ sheet: def.name, row: n, data });
    });
    if (rows.length && lacking.length) throw new AppError(`The "${def.name}" sheet has no column called "${lacking[0].label}". Please use the blank sheet from this page.`);
    out.push(...rows);
    if (out.length > 50_000) throw new AppError('This file has more than 50,000 rows. Please split it into smaller files.');
  }
  if (!matched) throw new AppError(`This file has no sheet called ${IMPORT_SHEETS.map((s) => s.name).join(', ')}. Please use the blank sheet from this page.`);
  if (!out.length) throw new AppError('This file has no rows to import.');
  return out;
}

const str = (v: Raw[string]): string => (v === null || v === undefined ? '' : v instanceof Date ? formatDate(toISO(v)) : typeof v === 'number' ? String(v) : v);
function num(v: Raw[string], label: string, fallback = 0): number {
  if (v === null || v === undefined || v === '') return fallback;
  const n = typeof v === 'number' ? v : v instanceof Date ? NaN : parseNumber(v.replace(/%$/, ''));
  if (!Number.isFinite(n)) throw new AppError(`${label} "${str(v)}" is not a number.`);
  return n;
}
function day(v: Raw[string], label: string): ISODate {
  // Pasting a date as a value leaves Excel's own day number: 46122 means 10-04-2026.
  const serial = typeof v === 'number' ? v : /^\d{5}$/.test(str(v)) ? Number(v) : 0;
  if (serial >= 36526 && serial < 73051) v = new Date(Date.UTC(1899, 11, 30) + Math.floor(serial) * 86_400_000);
  if (v instanceof Date) {
    // Excel dates carry no time zone, so read them in UTC.
    const iso = `${v.getUTCFullYear()}-${String(v.getUTCMonth() + 1).padStart(2, '0')}-${String(v.getUTCDate()).padStart(2, '0')}`;
    if (isISODate(iso)) return iso;
  }
  const iso = parseDate(str(v));
  if (!iso) throw new AppError(str(v) ? `${label} "${str(v)}" is not a valid date. Use the form 06-10-2026.` : `${label} is missing.`);
  return iso;
}
const yes = (v: Raw[string], fallback: boolean): boolean => {
  const t = str(v).toLowerCase();
  return t === '' ? fallback : ['yes', 'y', 'true', '1'].includes(t);
};
/** 0.18 in a percent-formatted cell means 18%. */
const percent = (v: Raw[string], label: string, fallback: number): number => {
  const n = num(v, label, fallback);
  return typeof v === 'number' && n > 0 && n < 1 && n !== 0.25 ? Math.round(n * 10000) / 100 : n;
};

class DryRun extends Error {}

/**
 * Checks (or performs) an import. Both do exactly the same work inside one transaction,
 * so the check can never disagree with the real import. Any error cancels everything.
 */
export async function runImport(db: Db, file: string, commit: boolean): Promise<ImportResult> {
  const rows = await readWorkbook(file);
  const result: ImportResult = { customers: 0, suppliers: 0, items: 0, sales: 0, purchases: 0, receipts: 0, payments: 0, skipped: [], errors: [] };
  try {
    db.tx(() => {
      load(db, rows, result);
      if (!commit || result.errors.length) throw new DryRun();
    });
  } catch (e) {
    if (!(e instanceof DryRun)) throw e;
    if (commit && result.errors.length) throw new AppError(`Nothing was imported: ${result.errors.length} row(s) need fixing first.`);
  }
  return result;
}

function load(db: Db, rows: ReadRow[], result: ImportResult): void {
  const parties = new Map<string, Party>(listParties(db).map((p) => [p.name.toLowerCase(), p]));
  const items = new Map(listItems(db).map((i) => [i.name.toLowerCase(), i]));
  const funds = new Map(listLedgers(db).filter((l) => ['cash', 'bank', 'bank_od'].includes(l.grp)).map((l) => [l.name.toLowerCase(), l.id]));
  const home = db.value<string | null>("SELECT json_extract(value, '$.stateCode') FROM settings WHERE key = 'company'") ?? '';
  const lockDate = getPrefs(db).lockDate;

  /** Runs one step. A mistake is reported against its row and undone, and checking carries on. */
  const attempt = (r: ReadRow, work: () => void) => {
    try {
      db.tx(work);
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
      // The undo may have removed a customer added by this row, so read the list again.
      parties.clear();
      for (const p of listParties(db)) parties.set(p.name.toLowerCase(), p);
      if (result.errors.length < 500) result.errors.push({ sheet: r.sheet, row: r.row, message: e.message.replace(/^Line \d+: /, '') });
    }
  };
  const skip = (r: ReadRow, message: string) => result.skipped.push({ sheet: r.sheet, row: r.row, message });
  const stateOf = (d: Raw): string => {
    const gst = stateFromGstin(str(d.gstin));
    if (gst) return gst;
    const typed = str(d.state);
    const code = findState(typed);
    if (typed && !code) throw new AppError(`The state "${typed}" was not recognised.`);
    return code || home;
  };
  const remember = (p: Party) => parties.set(p.name.toLowerCase(), p);

  for (const r of rows.filter((x) => x.sheet === 'Customers' || x.sheet === 'Suppliers')) {
    const kind: PartyKind = r.sheet === 'Customers' ? 'customer' : 'supplier';
    attempt(r, () => {
      const name = str(r.data.name);
      const existing = parties.get(name.toLowerCase());
      if (existing) {
        if (existing.kind !== kind && existing.kind !== 'both') remember(saveParty(db, { ...existing, kind: 'both' }));
        skip(r, `${name} already exists`);
        return;
      }
      const opening = toPaise(num(r.data.opening, 'Opening balance'));
      const creditDays = r.data.creditDays === null || r.data.creditDays === undefined ? null : num(r.data.creditDays, 'Credit days');
      remember(saveParty(db, {
        name, kind, gstin: str(r.data.gstin), stateCode: stateOf(r.data), address: str(r.data.address), city: str(r.data.city), pincode: str(r.data.pincode),
        phone: str(r.data.phone), email: str(r.data.email), contact: str(r.data.contact), creditDays, opening: kind === 'customer' ? opening : -opening,
      }));
      if (kind === 'customer') result.customers++; else result.suppliers++;
    });
  }

  for (const r of rows.filter((x) => x.sheet === 'Items')) {
    attempt(r, () => {
      const name = str(r.data.name);
      if (items.has(name.toLowerCase())) { skip(r, `${name} already exists`); return; }
      const item = saveItem(db, {
        name, kind: /^serv/i.test(str(r.data.kind)) ? 'service' : 'goods', hsn: str(r.data.hsn), unit: str(r.data.unit) || 'nos',
        saleRate: num(r.data.sale, 'Selling price'), purchaseRate: num(r.data.purchase, 'Purchase price'), gstRate: percent(r.data.gst, 'GST %', 18),
        trackStock: yes(r.data.track, num(r.data.qty, 'Opening quantity') > 0), openingQty: num(r.data.qty, 'Opening quantity'), openingRate: num(r.data.cost, 'Opening rate'),
        reorderLevel: num(r.data.reorder, 'Reorder level'),
      });
      items.set(name.toLowerCase(), item);
      result.items++;
    });
  }

  const importBills = (sheet: 'Sales' | 'Purchases') => {
    const sales = sheet === 'Sales';
    const groups = new Map<string, ReadRow[]>();
    let previous = '';
    for (const r of rows.filter((x) => x.sheet === sheet)) {
      // A blank bill number means "same bill as the row above".
      const key = str(r.data.number) ? `${str(r.data.number).toLowerCase()}|${sales ? '' : str(r.data.party).toLowerCase()}` : previous;
      if (!key) { result.errors.push({ sheet, row: r.row, message: `${sales ? 'Invoice' : 'Bill'} number is missing.` }); continue; }
      previous = key;
      groups.set(key, [...(groups.get(key) ?? []), r]);
    }
    // Oldest first, so stock and balances build up in the order things happened.
    const dated = [...groups.values()].map((group) => {
      let date = '';
      try { date = day(group[0].data.date, 'Date'); } catch { /* reported below */ }
      return { group, date };
    }).sort((a, b) => a.date.localeCompare(b.date));

    for (const { group } of dated) {
      const first = group[0];
      const head = first.data;
      attempt(first, () => {
        const number = str(head.number);
        const date = day(head.date, 'Date');
        for (const r of group.slice(1)) {
          if (r.data.date !== null && r.data.date !== undefined && day(r.data.date, 'Date') !== date) throw new AppError(`${number} has two different dates. See row ${r.row}.`);
          if (sales && str(r.data.party) && str(r.data.party).toLowerCase() !== str(head.party).toLowerCase()) throw new AppError(`${number} has two different customers. See row ${r.row}.`);
        }
        const name = str(head.party);
        if (!name) throw new AppError(`The ${sales ? 'customer' : 'supplier'} name is missing.`);
        const gstin = cleanGstin(str(head.gstin));
        let party = parties.get(name.toLowerCase());
        if (sales
          ? db.get("SELECT 1 FROM vouchers WHERE type = 'invoice' AND number = ? AND date BETWEEN ? AND ?", number, ...yearOf(date))
          : party && db.get("SELECT 1 FROM vouchers WHERE type IN ('purchase', 'expense') AND partyId = ? AND refNo = ? COLLATE NOCASE AND COALESCE(refDate, date) BETWEEN ? AND ?", party.id, number, ...yearOf(date))) {
          skip(first, `${number} is already in your books`);
          return;
        }
        if (lockDate && date <= lockDate) throw new AppError(`The books are locked up to ${formatDate(lockDate)}.`);
        if (!party) {
          party = saveParty(db, { name, kind: sales ? 'customer' : 'supplier', gstin, stateCode: stateOf(head) });
          if (sales) result.customers++; else result.suppliers++;
        } else if (gstin && !party.gstin) party = saveParty(db, { ...party, gstin });
        else if (gstin && party.gstin !== gstin) throw new AppError(`${name} is saved with GSTIN ${party.gstin}, but this row has ${gstin}.`);
        const lines: DocLine[] = group.map((r) => {
          const where = `Row ${r.row}: `;
          try {
            const item = items.get(str(r.data.item).toLowerCase());
            if (!str(r.data.item)) throw new AppError('the item is missing.');
            if (r.data.rate === null || r.data.rate === undefined) throw new AppError('the rate is missing.');
            if (r.data.gst === null || r.data.gst === undefined) throw new AppError('the GST % is missing.');
            return {
              itemId: item?.id ?? null, ledgerId: null, name: str(r.data.item), details: '', kind: item?.kind ?? 'goods', hsn: str(r.data.hsn) || item?.hsn || '',
              qty: num(r.data.qty, 'Quantity'), unit: str(r.data.unit) || item?.unit || 'nos', rate: num(r.data.rate, 'Rate'),
              discountPct: percent(r.data.discount, 'Discount %', 0), gstRate: percent(r.data.gst, 'GST %', 18),
            };
          } catch (e) {
            throw e instanceof AppError ? new AppError(r === first ? e.message : where + e.message) : e;
          }
        });
        const itc = !sales && yes(head.itc, !!party.gstin);
        const v = saveVoucher(db, sales
          ? { type: 'invoice', number, date, partyId: party.id, lines, narration: 'Imported from Excel' }
          : { type: 'purchase', date, partyId: party.id, refNo: number, refDate: date, itc, lines, narration: 'Imported from Excel' });
        // The party may have become "both", or gained a GSTIN.
        remember(listParties(db).find((p) => p.id === party!.id)!);
        if (sales) result.sales++; else result.purchases++;

        const paid = toPaise(num(head.paid, sales ? 'Amount received' : 'Amount paid'));
        if (paid < 0) throw new AppError('The amount cannot be negative.');
        if (paid > 0) {
          const account = str(head.account);
          const accountId = account ? funds.get(account.toLowerCase()) : undefined;
          if (!accountId) throw new AppError(account ? `There is no cash or bank account called "${account}".` : `Fill in "${sales ? 'Received in' : 'Paid from'}" (the account name).`);
          const paidOn = head.paidOn === null || head.paidOn === undefined ? date : day(head.paidOn, sales ? 'Received on' : 'Paid on');
          const open = openBills(db, party.id, sales ? 'receivable' : 'payable').find((b) => b.id === v.id)?.balance ?? 0;
          saveVoucher(db, {
            type: sales ? 'receipt' : 'payment', date: paidOn, partyId: party.id, accountId, amount: paid,
            allocations: open ? [{ againstId: v.id, amount: Math.min(open, paid) }] : [], narration: 'Imported from Excel',
          });
          if (sales) result.receipts++; else result.payments++;
        }
      });
    }
  };
  importBills('Purchases');
  importBills('Sales');
}

function yearOf(date: ISODate): [string, string] {
  const y = Number(date.slice(0, 4)) - (Number(date.slice(5, 7)) < 4 ? 1 : 0);
  return [`${y}-04-01`, `${y + 1}-03-31`];
}
