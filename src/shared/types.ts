import type { GroupCode, SystemCode } from './accounts';
import type { ISODate, FY } from './dates';
import type { EwayRecord } from './eway';
import type { SupplyType, TaxMode } from './gst';
import type { Paise } from './money';

export type VoucherType =
  | 'invoice' | 'quotation' | 'proforma' | 'challan' | 'credit_note'
  | 'purchase' | 'purchase_order' | 'debit_note'
  | 'expense' | 'receipt' | 'payment' | 'contra' | 'journal' | 'stock_adjustment';

export type VoucherStatus = 'active' | 'cancelled';

export interface AddressBlock {
  name: string;
  /** Free text; each line prints on its own line. */
  address: string;
  city: string;
  pincode: string;
  stateCode: string;
  gstin: string;
  phone: string;
}
export const emptyAddress = (): AddressBlock => ({ name: '', address: '', city: '', pincode: '', stateCode: '', gstin: '', phone: '' });

export interface Company {
  name: string;
  tagline: string;
  address: string;
  city: string;
  pincode: string;
  stateCode: string;
  phone: string;
  email: string;
  website: string;
  gstin: string;
  pan: string;
  udyam: string;
  /** Images are stored as data URLs, so they travel with the backup. */
  logo: string;
  signature: string;
  stamp: string;
  signatory: string;
}

/** A reference box printed in the invoice header (Buyer's Ref., Delivery Note, ...). Fully editable. */
export interface RefField {
  id: string;
  label: string;
  enabled: boolean;
  defaultValue: string;
}
export interface RefValue { id: string; label: string; value: string }

export interface Preferences {
  theme: 'light' | 'dark' | 'system';
  booksFrom: ISODate;
  lockDate: ISODate | '';
  creditDays: number;
  quoteDays: number;
  roundOff: boolean;
  declaration: string;
  invoiceTerms: string;
  quotationTerms: string;
  refFields: RefField[];
  invoiceBankId: number | null;
  filePattern: string;
  exportFolder: string;
  openAfterExport: boolean;
  stockMode: 'auto' | 'manual';
  backupFolder: string;
  backupFolder2: string;
  backupKeep: number;
  auditorName: string;
  auditorEmail: string;
  auditorPhone: string;
  hideGettingStarted: boolean;
  signCert: string;
  signAlways: boolean;
  /** Reminds on the dashboard when goods are about to leave without an e-Way bill. */
  ewayRemind: boolean;
  /** e-Way bill limits. 0 = the usual limit. */
  ewayInside: Paise;
  ewayOutside: Paise;
}

export interface Ledger {
  id: number;
  name: string;
  grp: GroupCode;
  code: SystemCode | null;
  /** Debit positive, credit negative. */
  opening: Paise;
  active: boolean;
  notes: string;
  accountName: string;
  bankName: string;
  accountNo: string;
  ifsc: string;
  branch: string;
  upiId: string;
  /** Set when this ledger belongs to a customer or supplier. */
  partyId: number | null;
  balance: Paise;
}

export type PartyKind = 'customer' | 'supplier' | 'both';
export type RegType = 'regular' | 'composition' | 'unregistered' | 'sez' | 'overseas';
export const REG_TYPES: Record<RegType, string> = {
  regular: 'Registered (regular)', composition: 'Registered (composition)', unregistered: 'Unregistered / consumer',
  sez: 'SEZ unit or developer', overseas: 'Outside India',
};

export interface Party {
  id: number;
  ledgerId: number;
  kind: PartyKind;
  name: string;
  contact: string;
  phone: string;
  email: string;
  regType: RegType;
  gstin: string;
  pan: string;
  address: string;
  city: string;
  pincode: string;
  stateCode: string;
  /** null = use the general setting */
  creditDays: number | null;
  creditLimit: Paise;
  notes: string;
  active: boolean;
  opening: Paise;
  balance: Paise;
  shipping: AddressBlock[];
}

export interface Item {
  id: number;
  name: string;
  sku: string;
  category: string;
  kind: 'goods' | 'service';
  hsn: string;
  unit: string;
  saleRate: number;
  purchaseRate: number;
  gstRate: number;
  details: string;
  trackStock: boolean;
  openingQty: number;
  openingRate: number;
  reorderLevel: number;
  active: boolean;
  qty: number;
  value: Paise;
}

export interface DocLine {
  itemId: number | null;
  ledgerId: number | null;
  name: string;
  details: string;
  kind: 'goods' | 'service';
  hsn: string;
  qty: number;
  unit: string;
  rate: number;
  discountPct: number;
  gstRate: number;
}
export interface SavedLine extends DocLine {
  id: number;
  amount: Paise;
  taxable: Paise;
  cgst: Paise;
  sgst: Paise;
  igst: Paise;
}

export interface Allocation { againstId: number | null; amount: Paise }
export interface JournalLine { ledgerId: number; debit: Paise; credit: Paise; note: string }

/** Everything the screens send to create or change a voucher. Unused parts are simply left out. */
export interface VoucherInput {
  id?: number;
  type: VoucherType;
  /** Leave blank to take the next number automatically. */
  number?: string;
  date: ISODate;
  dueDate?: ISODate | null;
  partyId?: number | null;
  billTo?: AddressBlock | null;
  shipTo?: AddressBlock | null;
  refs?: RefValue[];
  pos?: string;
  supplyType?: SupplyType;
  reverseCharge?: boolean;
  /** Purchases and expenses: claim the GST as input credit. */
  itc?: boolean;
  affectsStock?: boolean;
  refNo?: string;
  refDate?: ISODate | null;
  againstId?: number | null;
  sourceId?: number | null;
  lines?: DocLine[];
  docDiscount?: Paise;
  roundOff?: boolean;
  terms?: string;
  notes?: string;
  narration?: string;
  templateId?: number | null;
  /** Money vouchers */
  accountId?: number | null;
  ledgerId?: number | null;
  mode?: string;
  amount?: Paise;
  tds?: Paise;
  discount?: Paise;
  allocations?: Allocation[];
  /** Journal */
  entries?: JournalLine[];
}

export type PayStatus = 'paid' | 'partial' | 'unpaid' | 'overdue' | 'none';

export interface VoucherSummary {
  id: number;
  type: VoucherType;
  number: string;
  fy: FY;
  date: ISODate;
  dueDate: ISODate | null;
  partyId: number | null;
  partyName: string;
  /** What to show in a list: the name, or the expense heads, or the narration. */
  about: string;
  refNo: string;
  refDate: ISODate | null;
  mode: string;
  accountId: number | null;
  accountName: string;
  ledgerId: number | null;
  ledgerName: string;
  taxable: Paise;
  cgst: Paise;
  sgst: Paise;
  igst: Paise;
  roundOff: Paise;
  total: Paise;
  /** Receipts and payments: the money that actually moved (total also includes TDS and discount). */
  amount: Paise;
  tds: Paise;
  discount: Paise;
  settled: Paise;
  balance: Paise;
  status: VoucherStatus;
  payStatus: PayStatus;
  converted: boolean;
  narration: string;
  attachments: number;
  updatedAt: string;
}

export interface Attachment { id: number; voucherId: number; name: string; mime: string; size: number; addedAt: string }

export interface EntryRow { ledgerId: number; ledgerName: string; debit: Paise; credit: Paise; note: string }
export interface AllocationRow {
  /** The receipt, payment or note that settles the bill. */
  voucherId: number;
  voucherType: VoucherType;
  voucherNumber: string;
  voucherDate: ISODate;
  mode: string;
  /** The bill being settled (null = opening balance). */
  againstId: number | null;
  againstNumber: string;
  againstDate: ISODate | null;
  amount: Paise;
}
export interface LinkedDoc { id: number; type: VoucherType; number: string; date: ISODate; relation: 'from' | 'to' }

export interface Voucher extends VoucherSummary {
  billTo: AddressBlock | null;
  shipTo: AddressBlock | null;
  refs: RefValue[];
  gstin: string;
  pos: string;
  supplyType: SupplyType;
  taxMode: TaxMode;
  reverseCharge: boolean;
  itc: boolean;
  affectsStock: boolean;
  againstId: number | null;
  sourceId: number | null;
  lines: SavedLine[];
  subtotal: Paise;
  docDiscount: Paise;
  roundOffOn: boolean;
  terms: string;
  notes: string;
  templateId: number | null;
  entries: EntryRow[];
  /** Bills this voucher settles. */
  allocations: AllocationRow[];
  /** Receipts, payments and notes that settle this bill. */
  settledBy: AllocationRow[];
  links: LinkedDoc[];
  files: Attachment[];
  /** Invoices and challans: the e-Way bill that goes with them. */
  eway: EwayRecord | null;
  createdAt: string;
  cancelReason: string;
}

export interface VoucherFilter {
  types: VoucherType[];
  from?: ISODate;
  to?: ISODate;
  partyId?: number;
  search?: string;
  status?: 'all' | 'active' | 'cancelled';
  pay?: 'all' | 'open' | 'overdue' | 'paid';
  limit?: number;
}

export interface OpenBill {
  id: number | null;
  number: string;
  date: ISODate | null;
  dueDate: ISODate | null;
  total: Paise;
  balance: Paise;
}
export interface OpenCredit { id: number; type: VoucherType; number: string; date: ISODate; available: Paise }

/* ------------------------------ Invoice templates ------------------------------ */

export type LayoutId = 'classic' | 'modern' | 'executive' | 'minimal' | 'detailed' | 'letterhead';
export type FontId = 'calibri' | 'segoe' | 'arial' | 'cambria' | 'georgia' | 'bahnschrift';

export interface TemplateShow {
  logo: boolean;
  tagline: boolean;
  shipTo: boolean;
  emptyRefs: boolean;
  hsnColumn: boolean;
  discountColumn: boolean;
  gstColumn: boolean;
  hsnSummary: boolean;
  dueDate: boolean;
  placeOfSupply: boolean;
  bank: boolean;
  upiQr: boolean;
  declaration: boolean;
  terms: boolean;
  signature: boolean;
  stamp: boolean;
  jurisdiction: boolean;
}
export interface TemplateConfig {
  accent: string;
  font: FontId;
  scale: number;
  /** Blank = use the company profile. */
  companyName: string;
  tagline: string;
  /** Blank = use the company logo. */
  logo: string;
  logoHeight: number;
  /** Blank = use the standard title, such as "Tax Invoice". */
  invoiceTitle: string;
  billToLabel: string;
  shipToLabel: string;
  itemLabel: string;
  footer: string;
  /** Blank space kept at the top of the letterhead layout, in mm. */
  letterheadSpace: number;
  show: TemplateShow;
}
export interface Template {
  id: number;
  name: string;
  layout: LayoutId;
  config: TemplateConfig;
  isDefault: boolean;
}

export interface SeriesSetting { type: VoucherType; format: string; next: number; preview: string }

/* ------------------------------ Reports ------------------------------ */

/** 'gstdate' is the 06-Oct-2026 style the GST offline tool expects. 'balance' prints Dr or Cr after the amount. */
export type ColType = 'text' | 'date' | 'gstdate' | 'money' | 'balance' | 'qty' | 'rate' | 'int' | 'pct';
export interface ReportColumn {
  key: string;
  label: string;
  type?: ColType;
  /** Relative width, also used for Excel column width. */
  width?: number;
}
export type Cell = string | number | null;
export interface RowLink { voucherId?: number; ledgerId?: number; itemId?: number; partyId?: number; report?: string }
export interface ReportRow {
  cells: Record<string, Cell>;
  kind?: 'row' | 'heading' | 'subtotal' | 'total' | 'muted';
  indent?: number;
  /** Opens when the row is clicked. */
  link?: RowLink;
  /** Separate links for single cells, used by two-sided statements. */
  links?: Record<string, RowLink>;
  /** Cells shown in bold. */
  strong?: string[];
}
export interface ReportSection {
  id: string;
  title: string;
  columns: ReportColumn[];
  rows: ReportRow[];
  notes?: string[];
  landscape?: boolean;
  /** Headline figures shown above the table (paise unless `plain` is set). */
  figures?: { label: string; value: Paise; plain?: string }[];
}
export interface Report {
  id: string;
  title: string;
  period: string;
  sections: ReportSection[];
}
export interface ReportParams {
  from: ISODate;
  to: ISODate;
  ledgerId?: number;
  partyId?: number;
  itemId?: number;
}

/* ------------------------------ Dashboard ------------------------------ */

export interface MonthRow {
  key: string;
  label: string;
  short: string;
  invoices: number;
  billed: Paise;
  turnover: Paise;
  purchases: Paise;
  expenses: Paise;
  grossProfit: Paise;
  netProfit: Paise;
  moneyIn: Paise;
  moneyOut: Paise;
  /** This month has not started yet. */
  future: boolean;
}
export interface Dashboard {
  fy: FY;
  asOf: ISODate;
  months: MonthRow[];
  totals: Omit<MonthRow, 'key' | 'label' | 'short' | 'future'>;
  /** Turnover for the same stretch of last year, or null when there is nothing to compare. */
  lastYearTurnover: Paise | null;
  month: { label: string; billed: Paise; turnover: Paise; invoices: number; lastMonthBilled: Paise; lastMonthLabel: string };
  receivable: Paise;
  overdue: Paise;
  overdueCount: number;
  payable: Paise;
  funds: { id: number; name: string; grp: GroupCode; balance: Paise }[];
  fundsTotal: Paise;
  stockValue: Paise;
  gstDue: Paise;
  topCustomers: { id: number | null; name: string; value: Paise }[];
  topItems: { name: string; qty: number; value: Paise }[];
  recent: VoucherSummary[];
  overdueBills: VoucherSummary[];
  lowStock: { id: number; name: string; qty: number; reorderLevel: number; unit: string }[];
  negativeStock: number;
  missingBills: number;
  /** Goods that may be about to leave without an e-Way bill. */
  ewayDue: { id: number; number: string; name: string; value: Paise; state: string }[];
  setup: { signature: boolean; logo: boolean; openingBalances: boolean; numberChecked: boolean; auditor: boolean; backupAt: string | null };
}

export interface FundsOverview {
  asOf: ISODate;
  accounts: { id: number; name: string; grp: GroupCode; balance: Paise; monthIn: Paise; monthOut: Paise; unreconciled: number }[];
  total: Paise;
  months: { key: string; short: string; label: string; moneyIn: Paise; moneyOut: Paise; closing: Paise; future: boolean }[];
  inflows: { name: string; value: Paise }[];
  outflows: { name: string; value: Paise }[];
  forecast: { label: string; date: ISODate; expectedIn: Paise; expectedOut: Paise; balance: Paise }[];
  dueIn: VoucherSummary[];
  dueOut: VoucherSummary[];
}

export interface AuditEntry { id: number; at: string; action: string; entity: string; entityId: number | null; label: string; changes: { field: string; before: string; after: string }[] }

export interface CompanyInfo { id: string; name: string; demo: boolean; current: boolean; createdAt: string }
export interface BackupInfo { file: string; name: string; size: number; at: string; kind: 'auto' | 'full' }
export interface CertInfo { thumbprint: string; subject: string; issuer: string; expires: string; expired: boolean }
