/** The list of reports. The app's Reports page, search box and auditor pack are all built from it. */
export interface ReportInfo {
  id: string;
  title: string;
  group: 'Accounts' | 'Sales and purchases' | 'Money due' | 'GST and TDS' | 'Stock' | 'Audit checks';
  about: string;
  /** What has to be chosen before the report can run. */
  needs?: 'ledger' | 'party';
  /** An optional filter. */
  filter?: 'item' | 'ledger';
  /** Shows the position on one date, so only the end date matters. */
  asOf?: boolean;
  /** Always covers the whole financial year. */
  yearly?: boolean;
}

export const REPORTS: ReportInfo[] = [
  { id: 'profit-loss', title: 'Profit & Loss', group: 'Accounts', about: 'Turnover, gross profit and net profit' },
  { id: 'balance-sheet', title: 'Balance Sheet', group: 'Accounts', about: 'What the business owns and owes', asOf: true },
  { id: 'trial-balance', title: 'Trial Balance', group: 'Accounts', about: 'Opening, movement and closing for every ledger' },
  { id: 'day-book', title: 'Day Book', group: 'Accounts', about: 'Every entry, date by date' },
  { id: 'ledger', title: 'Ledger Statement', group: 'Accounts', about: 'All entries in one account, with a running balance', needs: 'ledger' },
  { id: 'cash-bank-book', title: 'Cash & Bank Book', group: 'Accounts', about: 'Money in and out of each cash and bank account' },
  { id: 'money-flow', title: 'Fund Flow', group: 'Accounts', about: 'Where money came from and where it went' },
  { id: 'entries', title: 'All Accounting Entries', group: 'Accounts', about: 'Every debit and credit, ready to filter in Excel' },

  { id: 'monthly-summary', title: 'Monthly Summary', group: 'Sales and purchases', about: 'Billing, turnover, gross and net profit for each month', yearly: true },
  { id: 'sales-register', title: 'Sales Register', group: 'Sales and purchases', about: 'Every invoice and credit note, with GST' },
  { id: 'purchase-register', title: 'Purchase Register', group: 'Sales and purchases', about: 'Every purchase bill and debit note, with GST' },
  { id: 'expense-register', title: 'Expenses', group: 'Sales and purchases', about: 'Spending by head and month, with every expense' },
  { id: 'customer-sales', title: 'Sales by Customer', group: 'Sales and purchases', about: 'Who buys the most' },
  { id: 'item-sales', title: 'Sales & Profit by Item', group: 'Sales and purchases', about: 'Quantity, sales, cost and margin for each item' },

  { id: 'receivables', title: 'Receivables', group: 'Money due', about: 'Who owes you, and how late they are', asOf: true },
  { id: 'payables', title: 'Payables', group: 'Money due', about: 'Who you need to pay, and when', asOf: true },
  { id: 'statement', title: 'Statement of Account', group: 'Money due', about: 'A statement to send to a customer or supplier', needs: 'party' },

  { id: 'gstr1', title: 'GSTR-1 (Sales)', group: 'GST and TDS', about: 'B2B, B2C, credit notes, HSN and document tables' },
  { id: 'gstr3b', title: 'GSTR-3B (Summary)', group: 'GST and TDS', about: 'Output tax, input credit and the tax to pay' },
  { id: 'itc-register', title: 'Input Tax Credit', group: 'GST and TDS', about: 'Supplier bills to match with GSTR-2B' },
  { id: 'eway-bills', title: 'e-Way Bills', group: 'GST and TDS', about: 'Which invoices and challans need one, and their numbers' },
  { id: 'tds-register', title: 'TDS', group: 'GST and TDS', about: 'TDS customers deducted, to match with Form 26AS' },

  { id: 'stock-summary', title: 'Stock Summary', group: 'Stock', about: 'Quantity and value of each item' },
  { id: 'stock-movement', title: 'Stock Movement', group: 'Stock', about: 'Every movement in and out, with running stock', filter: 'item' },

  { id: 'document-numbers', title: 'Document Numbers', group: 'Audit checks', about: 'Number ranges used, cancelled and missing', yearly: true },
  { id: 'missing-bills', title: 'Missing Bill Copies', group: 'Audit checks', about: 'Purchases and expenses with no bill attached' },
  { id: 'edit-log', title: 'Edit Log', group: 'Audit checks', about: 'Every change, with the date and time. It cannot be altered.' },
];
export const REPORT_BY_ID = new Map(REPORTS.map((r) => [r.id, r]));
export const REPORT_GROUPS = [...new Set(REPORTS.map((r) => r.group))];
