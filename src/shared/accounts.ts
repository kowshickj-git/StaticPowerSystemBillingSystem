/** Chart of accounts. Group names match Tally, so an auditor can map them one to one. */
export type Nature = 'asset' | 'liability' | 'income' | 'expense';
export type Statement = 'bs' | 'trading' | 'pl';

export interface GroupInfo {
  name: string;
  nature: Nature;
  statement: Statement;
  parent?: GroupCode;
  /** People can create ledgers directly under this group. */
  selectable: boolean;
  hint?: string;
}

export type GroupCode =
  | 'capital' | 'reserves' | 'loans' | 'bank_od' | 'secured_loans' | 'unsecured_loans'
  | 'current_liabilities' | 'duties_taxes' | 'provisions' | 'creditors' | 'profit_loss' | 'suspense'
  | 'fixed_assets' | 'investments' | 'current_assets' | 'bank' | 'cash' | 'deposits' | 'loans_advances' | 'debtors'
  | 'sales' | 'direct_income' | 'indirect_income'
  | 'purchases' | 'direct_expenses' | 'indirect_expenses';

export const GROUPS: Record<GroupCode, GroupInfo> = {
  capital: { name: 'Capital Account', nature: 'liability', statement: 'bs', selectable: true, hint: "Owner's money in and out (capital, drawings)" },
  reserves: { name: 'Reserves & Surplus', nature: 'liability', statement: 'bs', parent: 'capital', selectable: true },
  loans: { name: 'Loans (Liability)', nature: 'liability', statement: 'bs', selectable: false },
  bank_od: { name: 'Bank OD A/c', nature: 'liability', statement: 'bs', parent: 'loans', selectable: true, hint: 'Overdraft or cash-credit accounts' },
  secured_loans: { name: 'Secured Loans', nature: 'liability', statement: 'bs', parent: 'loans', selectable: true, hint: 'Vehicle or machinery loans' },
  unsecured_loans: { name: 'Unsecured Loans', nature: 'liability', statement: 'bs', parent: 'loans', selectable: true, hint: 'Money borrowed from friends, family or lenders' },
  current_liabilities: { name: 'Current Liabilities', nature: 'liability', statement: 'bs', selectable: true },
  duties_taxes: { name: 'Duties & Taxes', nature: 'liability', statement: 'bs', parent: 'current_liabilities', selectable: true, hint: 'GST and TDS' },
  provisions: { name: 'Provisions', nature: 'liability', statement: 'bs', parent: 'current_liabilities', selectable: true },
  creditors: { name: 'Sundry Creditors', nature: 'liability', statement: 'bs', parent: 'current_liabilities', selectable: false, hint: 'Suppliers' },
  profit_loss: { name: 'Profit & Loss A/c', nature: 'liability', statement: 'bs', selectable: false },
  suspense: { name: 'Suspense A/c', nature: 'liability', statement: 'bs', selectable: true, hint: 'Park an amount here until you know what it is' },
  fixed_assets: { name: 'Fixed Assets', nature: 'asset', statement: 'bs', selectable: true, hint: 'Computers, furniture, vehicles, tools' },
  investments: { name: 'Investments', nature: 'asset', statement: 'bs', selectable: true },
  current_assets: { name: 'Current Assets', nature: 'asset', statement: 'bs', selectable: true },
  bank: { name: 'Bank Accounts', nature: 'asset', statement: 'bs', parent: 'current_assets', selectable: true },
  cash: { name: 'Cash-in-Hand', nature: 'asset', statement: 'bs', parent: 'current_assets', selectable: true },
  deposits: { name: 'Deposits (Asset)', nature: 'asset', statement: 'bs', parent: 'current_assets', selectable: true, hint: 'Rent advance, EB deposit, EMD' },
  loans_advances: { name: 'Loans & Advances (Asset)', nature: 'asset', statement: 'bs', parent: 'current_assets', selectable: true, hint: 'Staff advances, TDS receivable' },
  debtors: { name: 'Sundry Debtors', nature: 'asset', statement: 'bs', parent: 'current_assets', selectable: false, hint: 'Customers' },
  sales: { name: 'Sales Accounts', nature: 'income', statement: 'trading', selectable: true },
  direct_income: { name: 'Direct Incomes', nature: 'income', statement: 'trading', selectable: true },
  indirect_income: { name: 'Indirect Incomes', nature: 'income', statement: 'pl', selectable: true, hint: 'Interest, commission, scrap sales' },
  purchases: { name: 'Purchase Accounts', nature: 'expense', statement: 'trading', selectable: true },
  direct_expenses: { name: 'Direct Expenses', nature: 'expense', statement: 'trading', selectable: true, hint: 'Costs of making a sale, such as freight inward and installation labour. These reduce gross profit.' },
  indirect_expenses: { name: 'Indirect Expenses', nature: 'expense', statement: 'pl', selectable: true, hint: 'Running costs: rent, salaries, phone. These reduce net profit.' },
};
export const GROUP_CODES = Object.keys(GROUPS) as GroupCode[];

/** The main heading a group rolls up to (bank → current_assets). */
export function rootGroup(code: GroupCode): GroupCode {
  let g = code;
  while (GROUPS[g].parent) g = GROUPS[g].parent!;
  return g;
}

export type SystemCode =
  | 'CASH' | 'SALES' | 'SERVICE' | 'SALES_RETURN' | 'PURCHASE' | 'PURCHASE_RETURN'
  | 'OUT_CGST' | 'OUT_SGST' | 'OUT_IGST' | 'IN_CGST' | 'IN_SGST' | 'IN_IGST'
  | 'RCM_CGST' | 'RCM_SGST' | 'RCM_IGST' | 'GST_PAYABLE'
  | 'ROUND' | 'DISC_ALLOWED' | 'DISC_RECEIVED' | 'TDS_REC' | 'TDS_PAY' | 'PL' | 'SUSPENSE';

/** Ledgers the software posts to by itself. They can be renamed but not deleted. */
export const SYSTEM_LEDGERS: { code: SystemCode; name: string; grp: GroupCode }[] = [
  { code: 'CASH', name: 'Cash', grp: 'cash' },
  { code: 'SALES', name: 'Sales Account', grp: 'sales' },
  { code: 'SERVICE', name: 'Service Income', grp: 'sales' },
  { code: 'SALES_RETURN', name: 'Sales Returns', grp: 'sales' },
  { code: 'PURCHASE', name: 'Purchase Account', grp: 'purchases' },
  { code: 'PURCHASE_RETURN', name: 'Purchase Returns', grp: 'purchases' },
  { code: 'OUT_CGST', name: 'Output CGST', grp: 'duties_taxes' },
  { code: 'OUT_SGST', name: 'Output SGST', grp: 'duties_taxes' },
  { code: 'OUT_IGST', name: 'Output IGST', grp: 'duties_taxes' },
  { code: 'IN_CGST', name: 'Input CGST', grp: 'duties_taxes' },
  { code: 'IN_SGST', name: 'Input SGST', grp: 'duties_taxes' },
  { code: 'IN_IGST', name: 'Input IGST', grp: 'duties_taxes' },
  { code: 'RCM_CGST', name: 'RCM CGST Payable', grp: 'duties_taxes' },
  { code: 'RCM_SGST', name: 'RCM SGST Payable', grp: 'duties_taxes' },
  { code: 'RCM_IGST', name: 'RCM IGST Payable', grp: 'duties_taxes' },
  { code: 'GST_PAYABLE', name: 'GST Payable (net)', grp: 'duties_taxes' },
  { code: 'TDS_PAY', name: 'TDS Payable', grp: 'duties_taxes' },
  { code: 'TDS_REC', name: 'TDS Receivable', grp: 'loans_advances' },
  { code: 'ROUND', name: 'Round Off', grp: 'indirect_expenses' },
  { code: 'DISC_ALLOWED', name: 'Discount Allowed', grp: 'indirect_expenses' },
  { code: 'DISC_RECEIVED', name: 'Discount Received', grp: 'indirect_income' },
  { code: 'PL', name: 'Profit & Loss A/c', grp: 'profit_loss' },
  { code: 'SUSPENSE', name: 'Suspense', grp: 'suspense' },
];

/** Everyday ledgers a new company starts with. All of these can be edited or deleted. */
export const STARTER_LEDGERS: { name: string; grp: GroupCode }[] = [
  { name: 'Capital Account', grp: 'capital' },
  { name: 'Drawings', grp: 'capital' },
  { name: 'Freight Inward', grp: 'direct_expenses' },
  { name: 'Installation & Labour Charges', grp: 'direct_expenses' },
  { name: 'Salaries & Wages', grp: 'indirect_expenses' },
  { name: 'Rent', grp: 'indirect_expenses' },
  { name: 'Electricity', grp: 'indirect_expenses' },
  { name: 'Telephone & Internet', grp: 'indirect_expenses' },
  { name: 'Travelling & Conveyance', grp: 'indirect_expenses' },
  { name: 'Vehicle Fuel & Maintenance', grp: 'indirect_expenses' },
  { name: 'Freight Outward', grp: 'indirect_expenses' },
  { name: 'Office Expenses', grp: 'indirect_expenses' },
  { name: 'Printing & Stationery', grp: 'indirect_expenses' },
  { name: 'Repairs & Maintenance', grp: 'indirect_expenses' },
  { name: 'Staff Welfare', grp: 'indirect_expenses' },
  { name: 'Advertisement', grp: 'indirect_expenses' },
  { name: 'Bank Charges', grp: 'indirect_expenses' },
  { name: 'Audit & Professional Fees', grp: 'indirect_expenses' },
  { name: 'Depreciation', grp: 'indirect_expenses' },
  { name: 'Miscellaneous Expenses', grp: 'indirect_expenses' },
  { name: 'Interest Received', grp: 'indirect_income' },
  { name: 'Other Income', grp: 'indirect_income' },
  { name: 'Computers', grp: 'fixed_assets' },
  { name: 'Furniture & Fittings', grp: 'fixed_assets' },
  { name: 'Tools & Equipment', grp: 'fixed_assets' },
  { name: 'Rent Advance', grp: 'deposits' },
];

/** Signed paise (debit +, credit -) written the way accountants read it: "92,040.00 Dr" */
export const drCr = (signed: number): 'Dr' | 'Cr' | '' => (signed > 0 ? 'Dr' : signed < 0 ? 'Cr' : '');
