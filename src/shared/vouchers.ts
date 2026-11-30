import type { PayStatus, VoucherType } from './types';

export interface VoucherMeta {
  label: string;
  plural: string;
  /** Title printed on the document. */
  title: string;
  /** Who the voucher is with. */
  side: 'sales' | 'purchase' | 'money' | 'other';
  /** Has item lines and is edited in the full-page editor. */
  hasLines: boolean;
  /** Posts debit and credit entries to the accounts. */
  posts: boolean;
  /** +1 brings stock in, -1 takes stock out, 0 leaves it alone. */
  stock: -1 | 0 | 1;
  /** Can be outstanding and settled by receipts or payments. */
  settles: boolean;
  /** The GST numbering rule (max 16 characters) applies. */
  gstNumber: boolean;
  format: string;
  /** Route name in the app. */
  path: string;
  shortcut?: string;
  tallyType?: string;
}

export const VOUCHERS: Record<VoucherType, VoucherMeta> = {
  invoice: { label: 'Invoice', plural: 'Invoices', title: 'Tax Invoice', side: 'sales', hasLines: true, posts: true, stock: -1, settles: true, gstNumber: true, format: '{P}/{FY}/{N}', path: 'invoices', shortcut: 'F8', tallyType: 'Sales' },
  quotation: { label: 'Quotation', plural: 'Quotations', title: 'Quotation', side: 'sales', hasLines: true, posts: false, stock: 0, settles: false, gstNumber: false, format: 'QTN/{FY}/{N}', path: 'quotations' },
  proforma: { label: 'Proforma invoice', plural: 'Proforma invoices', title: 'Proforma Invoice', side: 'sales', hasLines: true, posts: false, stock: 0, settles: false, gstNumber: false, format: 'PI/{FY}/{N}', path: 'proformas' },
  challan: { label: 'Delivery challan', plural: 'Delivery challans', title: 'Delivery Challan', side: 'sales', hasLines: true, posts: false, stock: 0, settles: false, gstNumber: true, format: 'DC/{FY}/{N}', path: 'challans' },
  credit_note: { label: 'Credit note', plural: 'Credit notes', title: 'Credit Note', side: 'sales', hasLines: true, posts: true, stock: 1, settles: false, gstNumber: true, format: 'CN/{FY}/{N}', path: 'credit-notes', tallyType: 'Credit Note' },
  purchase: { label: 'Purchase bill', plural: 'Purchase bills', title: 'Purchase Bill', side: 'purchase', hasLines: true, posts: true, stock: 1, settles: true, gstNumber: false, format: 'PUR/{FY}/{N}', path: 'purchases', shortcut: 'F9', tallyType: 'Purchase' },
  purchase_order: { label: 'Purchase order', plural: 'Purchase orders', title: 'Purchase Order', side: 'purchase', hasLines: true, posts: false, stock: 0, settles: false, gstNumber: false, format: 'PO/{FY}/{N}', path: 'purchase-orders' },
  debit_note: { label: 'Debit note', plural: 'Debit notes', title: 'Debit Note', side: 'purchase', hasLines: true, posts: true, stock: -1, settles: false, gstNumber: true, format: 'DN/{FY}/{N}', path: 'debit-notes', tallyType: 'Debit Note' },
  expense: { label: 'Expense', plural: 'Expenses', title: 'Expense Voucher', side: 'money', hasLines: true, posts: true, stock: 0, settles: true, gstNumber: false, format: 'EXP/{FY}/{N}', path: 'expenses', tallyType: 'Journal' },
  receipt: { label: 'Receipt', plural: 'Receipts', title: 'Receipt', side: 'money', hasLines: false, posts: true, stock: 0, settles: false, gstNumber: false, format: 'REC/{FY}/{N}', path: 'receipts', shortcut: 'F6', tallyType: 'Receipt' },
  payment: { label: 'Payment', plural: 'Payments', title: 'Payment Voucher', side: 'money', hasLines: false, posts: true, stock: 0, settles: false, gstNumber: false, format: 'PAY/{FY}/{N}', path: 'payments', shortcut: 'F5', tallyType: 'Payment' },
  contra: { label: 'Transfer', plural: 'Transfers', title: 'Contra Voucher', side: 'money', hasLines: false, posts: true, stock: 0, settles: false, gstNumber: false, format: 'CON/{FY}/{N}', path: 'transfers', shortcut: 'F4', tallyType: 'Contra' },
  journal: { label: 'Journal entry', plural: 'Journal entries', title: 'Journal Voucher', side: 'other', hasLines: false, posts: true, stock: 0, settles: false, gstNumber: false, format: 'JV/{FY}/{N}', path: 'journals', shortcut: 'F7', tallyType: 'Journal' },
  stock_adjustment: { label: 'Stock adjustment', plural: 'Stock adjustments', title: 'Stock Adjustment', side: 'other', hasLines: true, posts: false, stock: 1, settles: false, gstNumber: false, format: 'STK/{FY}/{N}', path: 'stock-adjustments' },
};
export const VOUCHER_TYPES = Object.keys(VOUCHERS) as VoucherType[];

/** Documents edited with the full invoice-style editor and printed with the invoice templates. */
export const DOC_TYPES: VoucherType[] = ['invoice', 'quotation', 'proforma', 'challan', 'credit_note', 'purchase', 'purchase_order', 'debit_note'];
export const PRINTABLE_DOCS: VoucherType[] = ['invoice', 'quotation', 'proforma', 'challan', 'credit_note', 'purchase_order', 'debit_note'];

/** What each document can be turned into with one click. */
export const CONVERSIONS: Partial<Record<VoucherType, VoucherType[]>> = {
  quotation: ['invoice', 'proforma', 'challan'],
  proforma: ['invoice', 'challan'],
  challan: ['invoice'],
  invoice: ['credit_note', 'challan'],
  purchase_order: ['purchase'],
  purchase: ['debit_note'],
};

export const PAYMENT_MODES = ['Bank transfer (NEFT/RTGS/IMPS)', 'UPI', 'Cheque', 'Cash', 'Card', 'Demand draft', 'Other'];

export const PAY_STATUS_LABELS: Record<PayStatus, string> = {
  paid: 'Paid', partial: 'Part paid', unpaid: 'Unpaid', overdue: 'Overdue', none: '',
};

/** First letters of the company name, used as the invoice prefix: "Static Power Systems" → SPS */
export function companyPrefix(name: string): string {
  const letters = name.replace(/[^A-Za-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean).map((w) => w[0].toUpperCase()).join('');
  return (letters.length >= 2 ? letters : (name.replace(/[^A-Za-z0-9]/g, '').toUpperCase() || 'INV')).slice(0, 4);
}
