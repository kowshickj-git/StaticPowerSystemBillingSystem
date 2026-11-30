import { formatDate, fyOf, type ISODate } from '@shared/dates';
import { B2CL_LIMIT_PAISE, isExport, isZeroRated, posLabel, stateTaxLabel, SUPPLY_TYPES, uqcFor, type SupplyType } from '@shared/gst';
import { scaled, type Paise } from '@shared/money';
import type { ReportColumn, ReportRow, ReportSection, VoucherType } from '@shared/types';
import type { Db, Row } from '../db';
import { getCompany } from './settings';

const text = (key: string, label: string, width = 14): ReportColumn => ({ key, label, width });
const money = (key: string, label: string, width = 14): ReportColumn => ({ key, label, type: 'money', width });

export function totals(label: string, rows: ReportRow[], keys: string[], labelKey: string): ReportRow {
  const cells: ReportRow['cells'] = { [labelKey]: label };
  for (const k of keys) cells[k] = rows.reduce((n, r) => n + (typeof r.cells[k] === 'number' ? (r.cells[k] as number) : 0), 0);
  return { cells, kind: 'total' };
}

type Category = 'b2b' | 'b2cl' | 'b2cs' | 'exp';
function categoryOf(v: { gstin: string; supplyType: SupplyType; taxMode: string; total: Paise }): Category {
  if (isExport(v.supplyType)) return 'exp';
  if (v.gstin) return 'b2b';
  return v.taxMode === 'inter' && v.total > B2CL_LIMIT_PAISE ? 'b2cl' : 'b2cs';
}

interface RateRow {
  id: number; type: 'invoice' | 'credit_note'; number: string; date: ISODate; name: string; gstin: string; pos: string; supplyType: SupplyType;
  taxMode: string; total: Paise; category: Category; rate: number; taxable: Paise; cgst: Paise; sgst: Paise; igst: Paise; sign: 1 | -1;
}

/** Sales and credit notes, one row per document and tax rate. */
function outward(db: Db, from: ISODate, to: ISODate): RateRow[] {
  return db.all(`
    SELECT v.id, v.type, v.number, v.date, v.partyName AS name, v.gstin, v.pos, v.supplyType, v.taxMode, v.total,
      CASE WHEN v.taxMode = 'none' THEN 0 ELSE vi.gstRate END AS rate,
      SUM(vi.taxable) AS taxable, SUM(vi.cgst) AS cgst, SUM(vi.sgst) AS sgst, SUM(vi.igst) AS igst,
      o.gstin AS oGstin, o.supplyType AS oSupply, o.taxMode AS oMode, o.total AS oTotal
    FROM vouchers v JOIN voucherItems vi ON vi.voucherId = v.id LEFT JOIN vouchers o ON o.id = v.againstId
    WHERE v.status = 'active' AND v.type IN ('invoice', 'credit_note') AND v.date BETWEEN ? AND ?
    GROUP BY v.id, 11 ORDER BY v.date, v.id, 11`, from, to).map((r: Row) => ({
    ...r,
    // A note for an unregistered buyer follows its original invoice.
    category: r.type === 'credit_note' && !r.gstin && r.oMode
      ? categoryOf({ gstin: r.oGstin, supplyType: r.oSupply, taxMode: r.oMode, total: r.oTotal }) : categoryOf(r as never),
    sign: r.type === 'invoice' ? 1 : -1,
  }) as RateRow);
}
const isExempt = (r: RateRow): boolean => r.rate === 0 && !isZeroRated(r.supplyType);

/* ------------------------------ GSTR-1 ------------------------------ */

export function gstr1(db: Db, from: ISODate, to: ISODate): ReportSection[] {
  const rows = outward(db, from, to);
  const taxed = rows.filter((r) => !isExempt(r));
  const invoices = taxed.filter((r) => r.type === 'invoice');
  const notes = taxed.filter((r) => r.type === 'credit_note');
  const link = (r: RateRow) => ({ voucherId: r.id });

  const b2b: ReportRow[] = invoices.filter((r) => r.category === 'b2b').map((r) => ({
    link: link(r),
    cells: {
      gstin: r.gstin, name: r.name, number: r.number, date: r.date, value: r.total, pos: posLabel(r.pos), rcm: 'N', applicable: '',
      type: SUPPLY_TYPES[r.supplyType].gstr1, ecom: '', rate: r.rate, taxable: r.taxable, cess: 0,
    },
  }));
  const b2cl: ReportRow[] = invoices.filter((r) => r.category === 'b2cl').map((r) => ({
    link: link(r), cells: { number: r.number, date: r.date, value: r.total, pos: posLabel(r.pos), applicable: '', rate: r.rate, taxable: r.taxable, cess: 0, ecom: '' },
  }));
  const small = new Map<string, ReportRow>();
  for (const r of taxed.filter((x) => x.category === 'b2cs')) {
    const key = `${r.pos}|${r.rate}`;
    const row = small.get(key) ?? { cells: { type: 'OE', pos: posLabel(r.pos), applicable: '', rate: r.rate, taxable: 0, cess: 0, ecom: '' } };
    row.cells.taxable = (row.cells.taxable as number) + r.sign * r.taxable;
    small.set(key, row);
  }
  const b2cs = [...small.values()].sort((a, b) => String(a.cells.pos).localeCompare(String(b.cells.pos)) || Number(a.cells.rate) - Number(b.cells.rate));
  const cdnr: ReportRow[] = notes.filter((r) => r.category === 'b2b').map((r) => ({
    link: link(r),
    cells: {
      gstin: r.gstin, name: r.name, number: r.number, date: r.date, noteType: 'C', pos: posLabel(r.pos), rcm: 'N',
      type: SUPPLY_TYPES[r.supplyType].gstr1, value: r.total, applicable: '', rate: r.rate, taxable: r.taxable, cess: 0,
    },
  }));
  const cdnur: ReportRow[] = notes.filter((r) => r.category === 'b2cl' || r.category === 'exp').map((r) => ({
    link: link(r),
    cells: {
      urType: r.category === 'b2cl' ? 'B2CL' : r.supplyType === 'exp_wop' ? 'EXPWOP' : 'EXPWP', number: r.number, date: r.date, noteType: 'C',
      pos: r.category === 'exp' ? '' : posLabel(r.pos), value: r.total, applicable: '', rate: r.rate, taxable: r.taxable, cess: 0,
    },
  }));
  const exp: ReportRow[] = invoices.filter((r) => r.category === 'exp').map((r) => ({
    link: link(r),
    cells: { type: SUPPLY_TYPES[r.supplyType].gstr1, number: r.number, date: r.date, value: r.total, port: '', sbNo: '', sbDate: '', rate: r.rate, taxable: r.taxable, cess: 0 },
  }));

  const exemptRows: [string, boolean, boolean][] = [
    ['Inter-State supplies to registered persons', true, true], ['Intra-State supplies to registered persons', false, true],
    ['Inter-State supplies to unregistered persons', true, false], ['Intra-State supplies to unregistered persons', false, false],
  ];
  const home = getCompany(db).stateCode;
  const exempt = rows.filter(isExempt);
  const exemp: ReportRow[] = exemptRows.map(([label, inter, registered]) => ({
    cells: {
      label, exempted: 0, nonGst: 0,
      nil: exempt.filter((r) => (r.pos !== home) === inter && !!r.gstin === registered).reduce((n, r) => n + r.sign * r.taxable, 0),
    },
  }));

  const hsn = (registered: boolean): ReportRow[] => {
    const map = new Map<string, ReportRow & { qtyScaled: number }>();
    for (const r of db.all(`
      SELECT vi.hsn, vi.unit, CASE WHEN v.taxMode = 'none' THEN 0 ELSE vi.gstRate END AS rate, vi.name, vi.qty, vi.taxable, vi.cgst, vi.sgst, vi.igst,
        CASE v.type WHEN 'invoice' THEN 1 ELSE -1 END AS sign
      FROM vouchers v JOIN voucherItems vi ON vi.voucherId = v.id
      WHERE v.status = 'active' AND v.type IN ('invoice', 'credit_note') AND v.date BETWEEN ? AND ?
        AND (v.gstin <> '' AND v.supplyType NOT IN ('exp_wp', 'exp_wop')) = ?
      ORDER BY vi.hsn, vi.gstRate, vi.id`, from, to, registered ? 1 : 0)) {
      const uqc = uqcFor(r.unit, r.hsn);
      const key = `${r.hsn}|${uqc}|${r.rate}`;
      const row: ReportRow & { qtyScaled: number } = map.get(key) ?? { qtyScaled: 0, cells: { hsn: r.hsn, name: r.name, uqc, qty: 0, value: 0, rate: r.rate, taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 } };
      const add = (k: string, v: number) => { row.cells[k] = (row.cells[k] as number) + r.sign * v; };
      row.qtyScaled += r.sign * scaled(r.qty, 3);
      row.cells.qty = uqc === 'NA' ? 0 : row.qtyScaled / 1000;
      add('value', r.taxable + r.cgst + r.sgst + r.igst);
      for (const k of ['taxable', 'igst', 'cgst', 'sgst']) add(k, r[k]);
      map.set(key, row);
    }
    return [...map.values()].map(({ cells }) => ({ cells }));
  };
  const hsnColumns = (): ReportColumn[] => [
    text('hsn', 'HSN', 12), text('name', 'Description', 30), text('uqc', 'UQC', 16), { key: 'qty', label: 'Total Quantity', type: 'qty', width: 12 },
    money('value', 'Total Value'), { key: 'rate', label: 'Rate', type: 'qty', width: 8 }, money('taxable', 'Taxable Value'),
    money('igst', 'Integrated Tax Amount'), money('cgst', 'Central Tax Amount'), money('sgst', 'State/UT Tax Amount'), money('cess', 'Cess Amount', 10),
  ];
  const hsnKeys = ['value', 'taxable', 'igst', 'cgst', 'sgst', 'cess'];
  const withTotal = (list: ReportRow[], keys: string[], labelKey: string): ReportRow[] => (list.length ? [...list, totals('Total', list, keys, labelKey)] : list);
  const rate: ReportColumn = { key: 'rate', label: 'Rate', type: 'qty', width: 8 };
  const date = (label: string): ReportColumn => ({ key: 'date', label, type: 'gstdate', width: 14 });
  const ecom = text('ecom', 'E-Commerce GSTIN', 12);
  const applicable = text('applicable', 'Applicable % of Tax Rate', 11);
  const sumTax = (k: 'taxable' | 'cgst' | 'sgst' | 'igst') => rows.reduce((n, r) => n + r.sign * r[k], 0);
  const noHsn = db.value<number>(`SELECT COUNT(DISTINCT v.id) FROM vouchers v JOIN voucherItems vi ON vi.voucherId = v.id
    WHERE v.status = 'active' AND v.type IN ('invoice', 'credit_note') AND vi.hsn = '' AND v.date BETWEEN ? AND ?`, from, to);

  return [
    {
      id: 'b2b,sez,de', title: 'B2B, SEZ, Deemed exports', landscape: true,
      figures: [
        { label: 'Taxable value (all sales)', value: sumTax('taxable') }, { label: 'IGST', value: sumTax('igst') },
        { label: 'CGST', value: sumTax('cgst') }, { label: stateTaxLabel(home), value: sumTax('sgst') },
      ],
      notes: [
        'The columns follow the GST offline tool, so each table can be copied straight into it.',
        ...(noHsn ? [`${noHsn} document(s) have items without an HSN/SAC code. Add the codes before filing.`] : []),
      ],
      columns: [
        text('gstin', 'GSTIN/UIN of Recipient', 18), text('name', 'Receiver Name', 26), text('number', 'Invoice Number', 15), date('Invoice date'),
        money('value', 'Invoice Value'), text('pos', 'Place Of Supply', 16), text('rcm', 'Reverse Charge', 9), applicable,
        text('type', 'Invoice Type', 16), ecom, rate, money('taxable', 'Taxable Value'), money('cess', 'Cess Amount', 10),
      ],
      rows: withTotal(b2b, ['taxable', 'cess'], 'gstin'),
    },
    {
      id: 'b2cl', title: 'B2C large (interstate above 1 lakh)', landscape: true,
      columns: [text('number', 'Invoice Number', 15), date('Invoice date'), money('value', 'Invoice Value'), text('pos', 'Place Of Supply', 18), applicable, rate, money('taxable', 'Taxable Value'), money('cess', 'Cess Amount', 10), ecom],
      rows: withTotal(b2cl, ['taxable', 'cess'], 'number'),
    },
    {
      id: 'b2cs', title: 'B2C small', notes: ['Credit notes to these buyers are already taken off.'],
      columns: [text('type', 'Type', 8), text('pos', 'Place Of Supply', 20), applicable, rate, money('taxable', 'Taxable Value'), money('cess', 'Cess Amount', 10), ecom],
      rows: withTotal(b2cs, ['taxable', 'cess'], 'type'),
    },
    {
      id: 'cdnr', title: 'Credit notes, registered', landscape: true,
      columns: [
        text('gstin', 'GSTIN/UIN of Recipient', 18), text('name', 'Receiver Name', 26), text('number', 'Note Number', 15), date('Note Date'), text('noteType', 'Note Type', 8),
        text('pos', 'Place Of Supply', 16), text('rcm', 'Reverse Charge', 9), text('type', 'Note Supply Type', 16), money('value', 'Note Value'), applicable, rate,
        money('taxable', 'Taxable Value'), money('cess', 'Cess Amount', 10),
      ],
      rows: withTotal(cdnr, ['taxable', 'cess'], 'gstin'),
    },
    {
      id: 'cdnur', title: 'Credit notes, unregistered', landscape: true,
      columns: [text('urType', 'UR Type', 10), text('number', 'Note Number', 15), date('Note Date'), text('noteType', 'Note Type', 8), text('pos', 'Place Of Supply', 18), money('value', 'Note Value'), applicable, rate, money('taxable', 'Taxable Value'), money('cess', 'Cess Amount', 10)],
      rows: withTotal(cdnur, ['taxable', 'cess'], 'urType'),
    },
    {
      id: 'exp', title: 'Exports', landscape: true,
      columns: [text('type', 'Export Type', 10), text('number', 'Invoice Number', 15), date('Invoice date'), money('value', 'Invoice Value'), text('port', 'Port Code', 10), text('sbNo', 'Shipping Bill Number', 14), text('sbDate', 'Shipping Bill Date', 14), rate, money('taxable', 'Taxable Value'), money('cess', 'Cess Amount', 10)],
      rows: withTotal(exp, ['taxable', 'cess'], 'type'),
    },
    {
      id: 'exemp', title: 'Nil rated and exempt', notes: ['Items at 0% are shown as nil rated. Your auditor may move some to the exempted column.'],
      columns: [text('label', 'Description', 46), money('nil', 'Nil Rated Supplies', 18), money('exempted', 'Exempted (other than nil rated/non GST supply)', 22), money('nonGst', 'Non-GST Supplies', 18)],
      rows: withTotal(exemp, ['nil', 'exempted', 'nonGst'], 'label'),
    },
    { id: 'hsn(b2b)', title: 'HSN summary, B2B', landscape: true, columns: hsnColumns(), rows: withTotal(hsn(true), hsnKeys, 'hsn') },
    { id: 'hsn(b2c)', title: 'HSN summary, B2C', landscape: true, columns: hsnColumns(), rows: withTotal(hsn(false), hsnKeys, 'hsn') },
    {
      id: 'docs', title: 'Documents issued',
      columns: [text('nature', 'Nature of Document', 40), text('from', 'Sr. No. From', 18), text('to', 'Sr. No. To', 18), { key: 'count', label: 'Total Number', type: 'int', width: 12 }, { key: 'cancelled', label: 'Cancelled', type: 'int', width: 10 }],
      rows: documentsIssued(db, from, to),
    },
  ];
}

/** Table 13. A gap in the numbers starts a new row, so every range listed is unbroken. */
function documentsIssued(db: Db, from: ISODate, to: ISODate): ReportRow[] {
  const kinds: [VoucherType, string][] = [
    ['invoice', 'Invoices for outward supply'], ['credit_note', 'Credit Note'],
    ['challan', 'Delivery Challan in cases other than by way of supply (excluding at S no. 9 to 11)'],
  ];
  const out: ReportRow[] = [];
  for (const [type, nature] of kinds) {
    let run: { fy: string; last: number; row: ReportRow } | null = null;
    for (const v of db.all('SELECT * FROM vouchers WHERE type = ? AND date BETWEEN ? AND ? ORDER BY fy, seq IS NULL, seq, number', type, from, to)) {
      const cancelled = v.status === 'cancelled' ? 1 : 0;
      if (run && v.seq !== null && v.fy === run.fy && v.seq === run.last + 1) {
        run.last = v.seq;
        run.row.cells.to = v.number;
        run.row.cells.count = (run.row.cells.count as number) + 1;
        run.row.cells.cancelled = (run.row.cells.cancelled as number) + cancelled;
        continue;
      }
      const row: ReportRow = { cells: { nature, from: v.number, to: v.number, count: 1, cancelled } };
      out.push(row);
      run = v.seq === null ? null : { fy: v.fy, last: v.seq, row };
    }
  }
  return out.length ? [...out, totals('Total', out, ['count', 'cancelled'], 'nature')] : out;
}

/* ------------------------------ Purchases ------------------------------ */

export interface InwardRow {
  id: number; type: VoucherType; number: string; date: ISODate; name: string; gstin: string; refNo: string; refDate: ISODate | null;
  itc: boolean; reverseCharge: boolean; taxable: Paise; cgst: Paise; sgst: Paise; igst: Paise; total: Paise; sign: 1 | -1; taxMode: string; regType: string;
}
export function inward(db: Db, from: ISODate, to: ISODate): InwardRow[] {
  return db.all(`
    SELECT v.*, v.partyName AS name, COALESCE(p.regType, 'unregistered') AS regType FROM vouchers v LEFT JOIN parties p ON p.id = v.partyId
    WHERE v.status = 'active' AND v.type IN ('purchase', 'expense', 'debit_note') AND v.date BETWEEN ? AND ? ORDER BY v.date, v.id`, from, to)
    .map((r) => ({ ...r, itc: !!r.itc, reverseCharge: !!r.reverseCharge, sign: r.type === 'debit_note' ? -1 : 1 }) as InwardRow);
}

export function itcRegister(db: Db, from: ISODate, to: ISODate): ReportSection[] {
  const rows = inward(db, from, to).filter((r) => r.cgst + r.sgst + r.igst > 0);
  const make = (list: InwardRow[]): ReportRow[] => {
    const out: ReportRow[] = list.map((r) => ({
      link: { voucherId: r.id },
      cells: {
        gstin: r.gstin, name: r.name, refNo: r.type === 'debit_note' ? r.number : r.refNo, refDate: r.refDate ?? r.date, number: r.number, date: r.date,
        kind: r.type === 'debit_note' ? 'Debit note' : r.reverseCharge ? 'Reverse charge' : 'Bill',
        taxable: r.sign * r.taxable, igst: r.sign * r.igst, cgst: r.sign * r.cgst, sgst: r.sign * r.sgst, tax: r.sign * (r.cgst + r.sgst + r.igst),
      },
    }));
    return out.length ? [...out, totals('Total', out, ['taxable', 'igst', 'cgst', 'sgst', 'tax'], 'gstin')] : out;
  };
  const columns: ReportColumn[] = [
    text('gstin', 'Supplier GSTIN', 18), text('name', 'Supplier', 26), text('refNo', 'Bill no.', 16), { key: 'refDate', label: 'Bill date', type: 'date', width: 12 },
    text('number', 'Entry no.', 14), { key: 'date', label: 'Entered on', type: 'date', width: 12 }, text('kind', 'Kind', 14),
    money('taxable', 'Taxable'), money('igst', 'IGST', 12), money('cgst', 'CGST', 12), money('sgst', 'SGST', 12), money('tax', 'Total GST', 13),
  ];
  const claimed = rows.filter((r) => r.itc);
  return [
    {
      id: 'claimed', title: 'Credit claimed', columns, rows: make(claimed), landscape: true,
      figures: [{ label: 'Credit claimed', value: claimed.reduce((n, r) => n + r.sign * (r.cgst + r.sgst + r.igst), 0) }],
      notes: ['Match each bill with GSTR-2B on the GST portal. Credit can only be claimed when the bill appears there.'],
    },
    { id: 'not-claimed', title: 'Credit not claimed', columns, rows: make(rows.filter((r) => !r.itc)), landscape: true },
  ];
}

/* ------------------------------ GSTR-3B ------------------------------ */

interface Tax { taxable: Paise; igst: Paise; cgst: Paise; sgst: Paise }
const addUp = (rows: (Tax & { sign: number })[]): Tax => {
  const t = { taxable: 0, igst: 0, cgst: 0, sgst: 0 };
  for (const r of rows) for (const k of ['taxable', 'igst', 'cgst', 'sgst'] as const) t[k] += r.sign * r[k];
  return t;
};

/** IGST credit is used first (rule 88A). CGST and SGST credit can never pay each other. */
export function setOff(liability: Omit<Tax, 'taxable'>, credit: Omit<Tax, 'taxable'>) {
  const due = { igst: Math.max(0, liability.igst), cgst: Math.max(0, liability.cgst), sgst: Math.max(0, liability.sgst) };
  const have = { igst: Math.max(0, credit.igst), cgst: Math.max(0, credit.cgst), sgst: Math.max(0, credit.sgst) };
  const used = { igst: 0, cgst: 0, sgst: 0 };
  const pay = (from: keyof typeof have, to: keyof typeof due, limit = Infinity) => {
    const x = Math.min(have[from], due[to], limit);
    have[from] -= x;
    due[to] -= x;
    used[to] += x;
  };
  pay('igst', 'igst');
  pay('igst', 'cgst', Math.max(0, due.cgst - have.cgst));
  pay('igst', 'sgst', Math.max(0, due.sgst - have.sgst));
  pay('igst', 'cgst');
  pay('igst', 'sgst');
  pay('cgst', 'cgst');
  pay('cgst', 'igst');
  pay('sgst', 'sgst');
  pay('sgst', 'igst');
  return { cash: due, used, left: have };
}

export function gstr3b(db: Db, from: ISODate, to: ISODate): ReportSection[] {
  const out = outward(db, from, to);
  const inn = inward(db, from, to);
  const taxable = addUp(out.filter((r) => !isExempt(r) && !isZeroRated(r.supplyType)));
  const zero = addUp(out.filter((r) => isZeroRated(r.supplyType)));
  const nil = addUp(out.filter(isExempt));
  const rcm = addUp(inn.filter((r) => r.reverseCharge));
  const itcRcm = addUp(inn.filter((r) => r.reverseCharge && r.itc));
  const itcOther = addUp(inn.filter((r) => !r.reverseCharge && r.itc));
  const notClaimed = addUp(inn.filter((r) => !r.itc && r.cgst + r.sgst + r.igst > 0));
  const taxCols: ReportColumn[] = [money('igst', 'Integrated Tax'), money('cgst', 'Central Tax'), money('sgst', 'State/UT Tax'), money('cess', 'Cess', 10)];
  const row = (label: string, t: Tax, extra: Partial<ReportRow> = {}): ReportRow => ({ cells: { label, taxable: t.taxable, igst: t.igst, cgst: t.cgst, sgst: t.sgst, cess: 0 }, ...extra });
  const creditRow = (label: string, t: Omit<Tax, 'taxable'>, extra: Partial<ReportRow> = {}): ReportRow => ({ cells: { label, igst: t.igst, cgst: t.cgst, sgst: t.sgst, cess: 0 }, ...extra });
  const none: Tax = { taxable: 0, igst: 0, cgst: 0, sgst: 0 };

  const byPos = new Map<string, Tax>();
  for (const r of out.filter((x) => !x.gstin && x.taxMode === 'inter' && !isExport(x.supplyType) && !isExempt(x))) {
    const t = byPos.get(r.pos) ?? { ...none };
    t.taxable += r.sign * r.taxable;
    t.igst += r.sign * r.igst;
    byPos.set(r.pos, t);
  }

  // Purchases with no GST on them (nil rated, exempt, composition or unregistered suppliers).
  const noTax = inn.filter((r) => r.cgst + r.sgst + r.igst === 0 && r.type !== 'expense');
  const sumOf = (inter: boolean) => noTax.filter((r) => (r.taxMode === 'inter') === inter).reduce((n, r) => n + r.sign * r.taxable, 0);

  const liability = { igst: taxable.igst + zero.igst, cgst: taxable.cgst, sgst: taxable.sgst };
  const credit = { igst: itcRcm.igst + itcOther.igst, cgst: itcRcm.cgst + itcOther.cgst, sgst: itcRcm.sgst + itcOther.sgst };
  const s = setOff(liability, credit);
  const heads = [['Integrated Tax (IGST)', 'igst'], ['Central Tax (CGST)', 'cgst'], ['State/UT Tax (SGST)', 'sgst']] as const;
  const payRows: ReportRow[] = heads.map(([label, k]) => ({
    cells: { label, liability: liability[k], credit: Math.max(0, credit[k]), used: s.used[k], rcm: rcm[k], cash: s.cash[k] + rcm[k], left: s.left[k] },
  }));
  const cash = s.cash.igst + s.cash.cgst + s.cash.sgst + rcm.igst + rcm.cgst + rcm.sgst;
  const left = s.left.igst + s.left.cgst + s.left.sgst;

  return [
    {
      id: '3.1', title: '3.1 Outward supplies and reverse charge',
      figures: [
        { label: 'Output tax', value: liability.igst + liability.cgst + liability.sgst }, { label: 'Input credit', value: credit.igst + credit.cgst + credit.sgst },
        { label: 'To pay in cash', value: cash }, { label: 'Credit carried forward', value: left },
      ],
      notes: [`A working paper for ${fyOf(from) === fyOf(to) ? `FY ${fyOf(from)}` : `${formatDate(from)} to ${formatDate(to)}`}. Please check it against GSTR-2B before filing.`],
      columns: [text('label', 'Nature of supplies', 54), money('taxable', 'Taxable value', 16), ...taxCols],
      rows: [
        row('(a) Outward taxable supplies (other than zero rated, nil rated and exempted)', taxable),
        row('(b) Outward taxable supplies (zero rated)', zero),
        row('(c) Other outward supplies (nil rated, exempted)', { ...none, taxable: nil.taxable }),
        row('(d) Inward supplies (liable to reverse charge)', rcm),
        row('(e) Non-GST outward supplies', none),
      ],
    },
    {
      id: '3.2', title: '3.2 Interstate sales to unregistered buyers',
      columns: [text('pos', 'Place of supply', 30), money('taxable', 'Taxable value', 18), money('igst', 'Integrated Tax', 16)],
      rows: [...byPos].sort((a, b) => a[0].localeCompare(b[0])).map(([pos, t]) => ({ cells: { pos: posLabel(pos), taxable: t.taxable, igst: t.igst } })),
    },
    {
      id: '4', title: '4 Input tax credit',
      notes: ['Credit for debit notes (purchase returns) is already taken off line (5).'],
      columns: [text('label', 'Details', 54), ...taxCols],
      rows: [
        { cells: { label: '(A) Credit available' }, kind: 'heading' },
        creditRow('(3) Inward supplies liable to reverse charge', itcRcm, { indent: 1 }),
        creditRow('(5) All other credit', itcOther, { indent: 1 }),
        creditRow('(B) Credit reversed', none),
        creditRow('(C) Net credit available (A - B)', credit, { kind: 'total' }),
        creditRow('For information: GST on bills where credit was not claimed (your auditor decides if it goes in 4B)', notClaimed, { kind: 'muted' }),
      ],
    },
    {
      id: '5', title: '5 Exempt, nil rated and non-GST purchases',
      columns: [text('label', 'Nature of supplies', 54), money('inter', 'Interstate', 18), money('intra', 'Within the state', 18)],
      rows: [
        { cells: { label: 'From composition suppliers, exempt and nil rated', inter: sumOf(true), intra: sumOf(false) } },
        { cells: { label: 'Non-GST supply', inter: 0, intra: 0 } },
      ],
    },
    {
      id: '6.1', title: '6.1 Payment of tax', landscape: true,
      notes: [
        'Uses only the credit from this period. Add any credit brought forward from the GST portal.',
        'Reverse charge tax must be paid in cash.',
      ],
      columns: [
        text('label', 'Tax', 26), money('liability', 'Output tax'), money('credit', 'Credit available'), money('used', 'Paid using credit'),
        money('rcm', 'Reverse charge'), money('cash', 'To pay in cash'), money('left', 'Credit left over'),
      ],
      rows: [...payRows, totals('Total', payRows, ['liability', 'credit', 'used', 'rcm', 'cash', 'left'], 'label')],
    },
  ];
}
