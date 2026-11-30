import qrcode from 'qrcode-generator';
import { computeDoc, type DocTotals } from '../calc';
import { formatDate, type ISODate } from '../dates';
import { ewayNumberText } from '../eway';
import { isZeroRated, posLabel, stateName, stateTaxLabel, SUPPLY_TYPES, taxModeFor, type SupplyType, type TaxMode } from '../gst';
import { money, qtyText, rateText } from '../money';
import type { AddressBlock, Company, DocLine, Ledger, Preferences, RefValue, Template, TemplateConfig, VoucherType } from '../types';
import { VOUCHERS } from '../vouchers';
import { amountInWords } from '../words';
import { completeConfig } from './defaults';

export type CopyKind = 'none' | 'original' | 'duplicate' | 'triplicate';

/** The parts of a document needed to print it. Works for saved and unsaved documents alike. */
export interface PrintableDoc {
  type: VoucherType;
  number: string;
  date: ISODate;
  dueDate: ISODate | null;
  billTo: AddressBlock | null;
  shipTo: AddressBlock | null;
  refs: RefValue[];
  pos: string;
  supplyType: SupplyType;
  /** Saved documents keep the tax type they were issued with. */
  taxMode?: TaxMode;
  reverseCharge: boolean;
  lines: DocLine[];
  docDiscount: number;
  roundOffOn: boolean;
  terms: string;
  notes: string;
  cancelled: boolean;
  refNo: string;
  refDate: ISODate | null;
  against: { number: string; date: ISODate } | null;
  /** Printed once the portal has given the number. */
  eway?: { number: string; vehicleNo: string } | null;
}

export interface PrintSource {
  company: Company;
  prefs: Pick<Preferences, 'declaration'>;
  template: Pick<Template, 'layout' | 'config'>;
  bank: Pick<Ledger, 'accountName' | 'bankName' | 'accountNo' | 'ifsc' | 'branch' | 'upiId'> | null;
  doc: PrintableDoc;
  copy?: CopyKind;
  /** Set only while a PDF is being signed with a digital certificate. */
  digital?: DigitalMark | null;
}
export interface DigitalMark { name: string; at: string }

export interface PrintParty { name: string; lines: string[]; gstin: string; state: string; phone: string }
export interface PrintLine {
  no: string; name: string; details: string; hsn: string; qty: string; unit: string; rate: string; discount: string; gst: string;
  amount: string; taxable: string; cgst: string; sgst: string; igst: string; half: string; total: string;
}
export interface PrintTaxRow { hsn: string; taxable: string; cgstRate: string; cgst: string; sgstRate: string; sgst: string; igstRate: string; igst: string; total: string }

/** Every value is ready-to-print text. Layouts and the Excel export only decide where it goes. */
export interface PrintModel {
  type: VoucherType;
  config: TemplateConfig;
  title: string;
  copyLabel: string;
  cancelled: boolean;
  seller: { name: string; tagline: string; lines: string[]; contact: string[]; phone: string; gstin: string; pan: string; state: string; udyam: string; logo: string };
  numberLabel: string;
  number: string;
  date: string;
  refs: { label: string; value: string }[];
  billToLabel: string;
  shipToLabel: string;
  billTo: PrintParty;
  shipTo: PrintParty | null;
  mode: TaxMode;
  sgstLabel: string;
  lines: PrintLine[];
  showHsn: boolean;
  showDiscount: boolean;
  showGst: boolean;
  totalQty: string;
  subtotal: string;
  /** Discount, taxes and round-off, between the subtotal and the total. */
  sums: { label: string; value: string }[];
  taxableTotal: string;
  taxTotals: { cgst: string; sgst: string; igst: string; tax: string };
  total: string;
  words: string;
  taxWords: string;
  taxRows: PrintTaxRow[];
  bank: { label: string; value: string }[];
  upi: { id: string; svg: string } | null;
  declaration: string;
  notes: string[];
  terms: string[];
  statutory: string[];
  signature: string;
  stamp: string;
  signatory: string;
  digital: DigitalMark | null;
  footer: string;
  jurisdiction: string;
  totals: DocTotals;
}

const NUMBER_LABEL: Partial<Record<VoucherType, string>> = {
  invoice: 'Invoice No.', quotation: 'Quotation No.', proforma: 'Proforma No.', challan: 'Challan No.', credit_note: 'Credit Note No.',
  purchase_order: 'Order No.', debit_note: 'Debit Note No.', purchase: 'Entry No.',
};

export function copyLabel(type: VoucherType, copy: CopyKind): string {
  if (copy === 'none') return '';
  if (type === 'invoice') return { original: '(ORIGINAL FOR RECIPIENT)', duplicate: '(DUPLICATE FOR TRANSPORTER)', triplicate: '(TRIPLICATE FOR SUPPLIER)' }[copy];
  if (type === 'challan') return { original: '(ORIGINAL FOR CONSIGNEE)', duplicate: '(DUPLICATE FOR TRANSPORTER)', triplicate: '(TRIPLICATE FOR CONSIGNER)' }[copy];
  return '';
}

const splitLines = (s: string): string[] => s.split('\n').map((l) => l.trim()).filter(Boolean);
const pct = (n: number): string => `${Number(n.toFixed(3))}%`;

function cityLine(city: string, pincode: string, address: string): string[] {
  // People often type the city and PIN inside the address too; do not print them twice.
  if (pincode && address.includes(pincode)) return [];
  const line = [city, pincode].filter(Boolean).join(' - ');
  return line ? [line] : [];
}
export function printParty(a: AddressBlock): PrintParty {
  return {
    name: a.name,
    lines: [...splitLines(a.address), ...cityLine(a.city, a.pincode, a.address)],
    gstin: a.gstin,
    state: a.stateCode ? `${stateName(a.stateCode)}, Code: ${a.stateCode}` : '',
    phone: a.phone,
  };
}

export function upiLink(upiId: string, name: string, amount: number, note: string): string {
  const q = [`pa=${encodeURIComponent(upiId).replace('%40', '@')}`, `pn=${encodeURIComponent(name)}`, `am=${(amount / 100).toFixed(2)}`, 'cu=INR', `tn=${encodeURIComponent(note)}`];
  return `upi://pay?${q.join('&')}`;
}
export function qrSvg(text: string): string {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  return qr.createSvgTag({ cellSize: 2, margin: 0, scalable: true });
}

export function buildPrintModel(src: PrintSource): PrintModel {
  const { company, doc, bank } = src;
  const config = completeConfig(src.template.layout, src.template.config);
  const show = config.show;
  const meta = VOUCHERS[doc.type];
  const isSales = meta.side === 'sales';

  const pos = doc.pos || doc.billTo?.stateCode || company.stateCode;
  const mode = doc.taxMode ?? (isSales
    ? taxModeFor(company.stateCode, pos, doc.supplyType, !!company.gstin)
    : taxModeFor(doc.billTo?.stateCode || company.stateCode, company.stateCode, 'regular'));
  const lines = doc.lines.filter((l) => l.name.trim() || l.rate);
  const t = computeDoc(lines, { mode, docDiscount: doc.docDiscount, roundOff: doc.roundOffOn, reverseCharge: doc.reverseCharge });
  const sgstLabel = isSales ? stateTaxLabel(company.stateCode) : 'SGST';

  let title = meta.title;
  if (doc.type === 'invoice') {
    const exempt = lines.length > 0 && lines.every((l) => l.gstRate === 0) && !isZeroRated(doc.supplyType);
    title = !company.gstin ? config.invoiceTitle || 'Invoice' : exempt ? 'Bill of Supply' : config.invoiceTitle || 'Tax Invoice';
  }

  const refs: { label: string; value: string }[] = [];
  const addRef = (label: string, value: string) => { if (value) refs.push({ label, value }); };
  if (doc.type === 'credit_note') addRef('Against Invoice', doc.against ? `${doc.against.number} dated ${formatDate(doc.against.date)}` : doc.refNo);
  if (doc.type === 'debit_note') {
    const ref = doc.refNo ? `${doc.refNo}${doc.refDate ? ` dated ${formatDate(doc.refDate)}` : ''}` : doc.against ? `${doc.against.number} dated ${formatDate(doc.against.date)}` : '';
    addRef('Against Bill', ref);
  }
  if (doc.type === 'purchase') addRef('Supplier Bill No.', doc.refNo ? `${doc.refNo}${doc.refDate ? ` dated ${formatDate(doc.refDate)}` : ''}` : '');
  if ((doc.type === 'quotation' || doc.type === 'proforma') && doc.dueDate) addRef('Valid Until', formatDate(doc.dueDate));
  if (doc.type === 'invoice' && show.dueDate && doc.dueDate) addRef('Due Date', formatDate(doc.dueDate));
  // The e-Way bill fills in its own boxes, or adds one if there is none.
  const known: Record<string, string> = doc.eway?.number ? { ewayBill: ewayNumberText(doc.eway.number), vehicleNo: doc.eway.vehicleNo } : {};
  for (const r of doc.refs) {
    const value = r.value || known[r.id] || '';
    if (value || show.emptyRefs) refs.push({ label: r.label, value });
  }
  if (known.ewayBill && !doc.refs.some((r) => r.id === 'ewayBill')) refs.push({ label: 'e-Way Bill No.', value: known.ewayBill });
  // Interstate tax invoices must state the place of supply (rule 46), whatever the template says.
  if (isSales && (show.placeOfSupply || mode === 'inter')) addRef('Place of Supply', posLabel(pos));
  if (doc.reverseCharge) addRef('Reverse Charge', 'Yes');

  const companyAddress: AddressBlock = {
    name: config.companyName || company.name, address: company.address, city: company.city, pincode: company.pincode,
    stateCode: company.stateCode, gstin: company.gstin, phone: company.phone,
  };
  const billTo = printParty(doc.billTo ?? { name: '', address: '', city: '', pincode: '', stateCode: '', gstin: '', phone: '' });
  const isOrder = doc.type === 'purchase_order';
  const shipTo = !show.shipTo || doc.type === 'purchase' || doc.type === 'debit_note' ? null
    : isOrder ? printParty(doc.shipTo ?? companyAddress) : doc.shipTo ? printParty(doc.shipTo) : billTo;

  const sums: { label: string; value: string }[] = [];
  if (t.docDiscount) sums.push({ label: 'Less: Discount', value: `-${money(t.docDiscount)}` });
  if (!doc.reverseCharge) {
    for (const r of t.byRate.filter((x) => x.rate > 0)) {
      if (mode === 'intra') {
        sums.push({ label: `${sgstLabel} ${pct(r.rate / 2)}`, value: money(r.sgst) }, { label: `CGST ${pct(r.rate / 2)}`, value: money(r.cgst) });
      } else if (mode === 'inter') sums.push({ label: `IGST ${pct(r.rate)}`, value: money(r.igst) });
    }
  }
  if (doc.roundOffOn) sums.push({ label: 'Rounded Off', value: money(t.roundOff) });

  const units = new Set(lines.map((l) => l.unit.trim().toLowerCase()));
  const totalQty = lines.length && units.size === 1 ? `${qtyText(lines.reduce((n, l) => n + l.qty, 0))} ${lines[0].unit}`.trim() : '';

  const bankRows: { label: string; value: string }[] = [];
  if (show.bank && bank && isSales && doc.type !== 'challan' && doc.type !== 'credit_note') {
    const add = (label: string, value: string) => { if (value) bankRows.push({ label, value }); };
    add('A/c Name', bank.accountName);
    add('A/c No.', bank.accountNo);
    add('IFSC Code', bank.ifsc);
    add('Bank', bank.bankName);
    add('Branch', bank.branch);
    if (!bank.accountNo) bankRows.length = 0;
  }
  const takesMoney = (doc.type === 'invoice' || doc.type === 'proforma') && !doc.cancelled && t.total > 0;
  const upi = show.upiQr && bank?.upiId && takesMoney
    ? { id: bank.upiId, svg: qrSvg(upiLink(bank.upiId, companyAddress.name, t.total, doc.number)) } : null;

  const statutory: string[] = [];
  if (isSales && SUPPLY_TYPES[doc.supplyType].note) statutory.push(SUPPLY_TYPES[doc.supplyType].note);
  if (doc.type === 'challan') statutory.push('This is not a tax invoice.');

  return {
    type: doc.type, config, title, copyLabel: copyLabel(doc.type, src.copy ?? 'original'), cancelled: doc.cancelled,
    seller: {
      name: companyAddress.name,
      tagline: show.tagline ? config.tagline || company.tagline : '',
      lines: printParty(companyAddress).lines,
      contact: [company.email, company.website].filter(Boolean),
      phone: company.phone, gstin: company.gstin, pan: company.pan, udyam: company.udyam,
      state: company.stateCode ? `${stateName(company.stateCode)}, Code: ${company.stateCode}` : '',
      logo: show.logo ? config.logo || company.logo : '',
    },
    numberLabel: NUMBER_LABEL[doc.type] ?? 'No.', number: doc.number, date: formatDate(doc.date), refs,
    billToLabel: isSales ? config.billToLabel : 'Supplier', shipToLabel: isOrder ? 'Deliver to' : config.shipToLabel,
    billTo, shipTo, mode, sgstLabel,
    lines: lines.map((l, i) => {
      const x = t.lines[i];
      return {
        no: String(i + 1), name: l.name, details: l.details, hsn: l.hsn, qty: qtyText(l.qty), unit: l.unit, rate: rateText(l.rate),
        discount: l.discountPct ? pct(l.discountPct) : '', gst: pct(l.gstRate), half: pct(l.gstRate / 2),
        amount: money(x.amount), taxable: money(x.taxable), cgst: money(x.cgst), sgst: money(x.sgst), igst: money(x.igst),
        total: money(x.taxable + x.cgst + x.sgst + x.igst),
      };
    }),
    showHsn: show.hsnColumn, showDiscount: show.discountColumn && lines.some((l) => l.discountPct > 0), showGst: show.gstColumn && mode !== 'none',
    totalQty, subtotal: money(t.subtotal), sums, taxableTotal: money(t.taxable),
    taxTotals: { cgst: money(t.cgst), sgst: money(t.sgst), igst: money(t.igst), tax: money(t.tax) },
    total: money(t.total), words: amountInWords(t.total), taxWords: amountInWords(t.tax),
    taxRows: show.hsnSummary && mode !== 'none' ? t.byHsn.map((r) => ({
      hsn: r.hsn || '-', taxable: money(r.taxable), cgstRate: pct(r.rate / 2), cgst: money(r.cgst), sgstRate: pct(r.rate / 2), sgst: money(r.sgst),
      igstRate: pct(r.rate), igst: money(r.igst), total: money(r.cgst + r.sgst + r.igst),
    })) : [],
    bank: bankRows, upi,
    declaration: show.declaration && (doc.type === 'invoice' || doc.type === 'proforma') ? src.prefs.declaration : '',
    notes: splitLines(doc.notes), terms: show.terms ? splitLines(doc.terms) : [], statutory,
    signature: show.signature ? company.signature : '', stamp: show.stamp ? company.stamp : '', signatory: company.signatory || 'Authorised Signatory', digital: src.digital ?? null,
    footer: doc.type === 'invoice' ? config.footer : config.footer.replace(/invoice/i, meta.title),
    jurisdiction: show.jurisdiction && company.city ? `Subject to ${company.city} jurisdiction` : '',
    totals: t,
  };
}
