import { GROUPS, type GroupCode, type SystemCode } from '@shared/accounts';
import { computeDoc, type DocTotals } from '@shared/calc';
import { addDays, formatDate, fyOf, isISODate, today, type ISODate } from '@shared/dates';
import { hsnProblem, isExport, SUPPLY_TYPES, taxModeFor, type TaxMode } from '@shared/gst';
import { money, qtyText, rateText, type Paise } from '@shared/money';
import { gstNumberProblem } from '@shared/numbering';
import type {
  AddressBlock, Allocation, AllocationRow, Attachment, DocLine, LinkedDoc, OpenBill, OpenCredit, Party, PayStatus, Preferences,
  SavedLine, Voucher, VoucherFilter, VoucherInput, VoucherSummary, VoucherType,
} from '@shared/types';
import { VOUCHERS } from '@shared/vouchers';
import { AppError, type Db, type Row } from '../db';
import { aboutSql } from '../schema';
import { audit, diff } from './audit';
import { cleanAddress, getParty, systemLedger } from './masters';
import { readEway } from './ewayRecords';
import { getCompany, getPrefs, nextNumber, seqOf } from './settings';

const FUND_GROUPS: GroupCode[] = ['cash', 'bank', 'bank_od'];
/** Accounts a purchase or expense line can be booked under. */
export const SPEND_GROUPS: GroupCode[] = ['purchases', 'direct_expenses', 'indirect_expenses', 'fixed_assets', 'deposits', 'loans_advances', 'current_assets'];
/** Vouchers that can settle bills. */
const SETTLERS: VoucherType[] = ['receipt', 'payment', 'credit_note', 'debit_note'];

const text = (s: unknown, max = 500): string => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const block = (s: unknown, max = 4000): string => String(s ?? '').split(/\r?\n/).map((l) => l.trimEnd()).join('\n').trim().slice(0, max);

export function assertUnlocked(prefs: Preferences, date: ISODate): void {
  if (prefs.lockDate && date <= prefs.lockDate) {
    throw new AppError(`The books are locked up to ${formatDate(prefs.lockDate)}, so entries dated ${formatDate(date)} cannot be changed. You can move the lock date in Settings > Accounting.`, 'date');
  }
}

function paise(value: number | undefined, label: string, field: string): Paise {
  const n = value ?? 0;
  if (!Number.isInteger(n) || n < 0 || n > 1e14) throw new AppError(`${label} is not a valid amount.`, field);
  return n;
}

function fundLedger(db: Db, id: number | null | undefined, field: string, message: string): Row {
  const l = id ? db.get('SELECT * FROM ledgers WHERE id = ?', id) : undefined;
  if (!l || !FUND_GROUPS.includes(l.grp)) throw new AppError(message, field);
  return l;
}

/* ------------------------------ Building a voucher ------------------------------ */

interface Draft {
  values: Record<string, string | number | null | boolean>;
  lines: DocLine[];
  totals: DocTotals | null;
  entries: { ledgerId: number; amount: Paise; note: string }[];
  allocations: Allocation[];
}

/** Adds debits (+) and credits (-) per ledger, dropping anything that nets to zero. */
class Posting {
  private readonly sums = new Map<number, Paise>();
  constructor(private readonly db: Db) {}
  add(ledger: number | SystemCode, amount: Paise): void {
    if (!amount) return;
    const id = typeof ledger === 'number' ? ledger : systemLedger(this.db, ledger);
    this.sums.set(id, (this.sums.get(id) ?? 0) + amount);
  }
  rows(): Draft['entries'] {
    return [...this.sums].filter(([, a]) => a !== 0).map(([ledgerId, amount]) => ({ ledgerId, amount, note: '' }));
  }
}

function readLines(db: Db, input: VoucherInput): DocLine[] {
  const isAdjustment = input.type === 'stock_adjustment';
  const isExpense = input.type === 'expense';
  const books = input.type === 'purchase' || input.type === 'debit_note' || isExpense;
  const out: DocLine[] = [];
  (input.lines ?? []).forEach((l, i) => {
    const blank = !text(l.name) && !l.itemId && !l.ledgerId && !l.rate;
    const untouchedExpense = isExpense && !l.rate && !text(l.name);
    if (blank || untouchedExpense) return;
    const where = `Line ${i + 1}`;
    const field = `lines.${i}`;
    const item = l.itemId ? db.get('SELECT * FROM items WHERE id = ?', l.itemId) : undefined;
    if (l.itemId && !item) throw new AppError(`${where}: this item no longer exists. Please choose it again.`, field);
    let ledgerId: number | null = null;
    let ledgerName = '';
    if (books) {
      const id = l.ledgerId ?? (isExpense ? null : systemLedger(db, 'PURCHASE'));
      const ledger = id ? db.get('SELECT * FROM ledgers WHERE id = ?', id) : undefined;
      if (!ledger) throw new AppError(`${where}: choose what this expense is for.`, field);
      if (!SPEND_GROUPS.includes(ledger.grp)) throw new AppError(`${where}: "${ledger.name}" cannot be used for purchases or expenses.`, field);
      ledgerId = ledger.id;
      ledgerName = ledger.name;
    }
    const name = text(l.name) || (item?.name ?? '') || ledgerName;
    if (!name) throw new AppError(`${where}: enter a description.`, field);
    const { qty, rate } = l;
    if (!Number.isFinite(qty) || Math.abs(qty) > 1e7 || (isAdjustment ? qty === 0 : qty <= 0)) throw new AppError(`${where}: enter the quantity.`, field);
    if (!Number.isFinite(rate) || Math.abs(rate) > 1e9) throw new AppError(`${where}: enter the rate.`, field);
    if (isExpense && rate <= 0) throw new AppError(`${where}: enter the amount.`, field);
    if (isAdjustment) {
      if (!item) throw new AppError(`${where}: choose an item from your list.`, field);
      if (!item.trackStock) throw new AppError(`${where}: "${item.name}" is not stock-tracked.`, field);
      if (rate < 0) throw new AppError(`${where}: the cost cannot be negative.`, field);
    }
    if (!(l.discountPct >= 0 && l.discountPct <= 100)) throw new AppError(`${where}: the discount must be between 0 and 100%.`, field);
    if (!(l.gstRate >= 0 && l.gstRate <= 100)) throw new AppError(`${where}: the GST rate is not valid.`, field);
    const hsn = String(l.hsn ?? '').replace(/\s/g, '');
    const problem = hsnProblem(hsn);
    if (problem) throw new AppError(`${where}: ${problem}`, field);
    out.push({
      itemId: item?.id ?? null, ledgerId, name, details: block(l.details, 2000),
      kind: item ? item.kind : hsn.startsWith('99') ? 'service' : l.kind === 'service' ? 'service' : 'goods',
      hsn, qty, unit: text(l.unit, 20), rate, discountPct: isAdjustment ? 0 : l.discountPct, gstRate: isAdjustment ? 0 : l.gstRate,
    });
  });
  if (!out.length) throw new AppError(isExpense ? 'Enter at least one expense.' : 'Add at least one item.', 'lines');
  return out;
}

export function partyAddress(p: Party): AddressBlock {
  return { name: p.name, address: p.address, city: p.city, pincode: p.pincode, stateCode: p.stateCode, gstin: p.gstin, phone: p.phone };
}

/** Dealing with a customer as a supplier (or the reverse) makes them "both". */
function widenParty(db: Db, party: Party, side: 'sales' | 'purchase'): void {
  if ((side === 'sales' && party.kind === 'supplier') || (side === 'purchase' && party.kind === 'customer')) {
    db.update('parties', party.id, { kind: 'both' });
    db.update('ledgers', party.ledgerId, { grp: 'debtors' });
  }
}

function documentDraft(db: Db, input: VoucherInput, prefs: Preferences): Draft {
  const { type, date } = input;
  const meta = VOUCHERS[type];
  const company = getCompany(db);
  const isSales = meta.side === 'sales';
  const isExpense = type === 'expense';
  const isAdjustment = type === 'stock_adjustment';
  const isSpend = type === 'purchase' || type === 'debit_note' || isExpense;

  // Checked in the order the form is filled in, so the first message is about the first box.
  const party = input.partyId ? getParty(db, input.partyId) : null;
  const account = isExpense && input.accountId ? fundLedger(db, input.accountId, 'accountId', 'Choose the cash or bank account you paid from.') : null;
  if (!party && !isAdjustment && !(isExpense && account)) {
    throw new AppError(isSales ? 'Choose a customer.' : isExpense ? 'Choose which account you paid from, or pick the supplier you still have to pay.' : 'Choose a supplier.', isExpense ? 'accountId' : 'partyId');
  }
  const lines = readLines(db, input);
  if (party && !isAdjustment) widenParty(db, party, isSales ? 'sales' : 'purchase');

  const billTo = party ? cleanAddress(input.billTo ?? partyAddress(party), 'Billing details') : null;
  if (billTo && !billTo.name) billTo.name = party!.name;
  const shipTo = input.shipTo && (text(input.shipTo.name) || text(input.shipTo.address)) ? cleanAddress(input.shipTo, 'Delivery address') : null;

  const supplyType = isSales && input.supplyType && SUPPLY_TYPES[input.supplyType] ? input.supplyType : 'regular';
  const home = company.stateCode;
  let pos = '';
  let mode: TaxMode = 'none';
  if (isSales) {
    pos = isExport(supplyType) ? '96' : text(input.pos) || billTo?.stateCode || home;
    mode = taxModeFor(home, pos, supplyType, !!company.gstin);
  } else if (!isAdjustment) {
    pos = home;
    mode = taxModeFor(billTo?.stateCode || home, home, 'regular');
  }
  const reverseCharge = (type === 'purchase' || type === 'debit_note' || isExpense) && !!input.reverseCharge;
  const roundOffOn = isAdjustment || isExpense ? false : input.roundOff ?? prefs.roundOff;
  const totals = computeDoc(lines, {
    mode, docDiscount: isAdjustment || isExpense ? 0 : paise(input.docDiscount, 'The discount', 'docDiscount'), roundOff: roundOffOn, reverseCharge,
  });
  if (!isAdjustment && totals.total < 0) throw new AppError('The total cannot be less than zero.', 'lines');
  if ((input.docDiscount ?? 0) > Math.max(0, totals.subtotal)) throw new AppError('The discount is more than the bill itself.', 'docDiscount');

  const refNo = text(input.refNo, 60);
  const refDate = input.refDate || null;
  if (refDate && !isISODate(refDate)) throw new AppError("The supplier's bill date is not a valid date.", 'refDate');
  // Without GST on the bill there is no credit to claim.
  const itc = isSpend && totals.tax > 0 ? input.itc ?? true : false;
  if (type === 'purchase' && !refNo) throw new AppError("Enter the supplier's bill number.", 'refNo');
  if (itc && !reverseCharge && type !== 'debit_note') {
    if (!billTo?.gstin) {
      throw new AppError(party
        ? `To claim GST credit, ${party.name} needs a GSTIN. Add it, or turn off "Claim GST credit".`
        : 'To claim GST credit, choose the supplier (with their GSTIN), or turn off "Claim GST credit".', 'itc');
    }
    if (!refNo) throw new AppError("Enter the supplier's bill number to claim GST credit.", 'refNo');
  }
  if (party && refNo && (type === 'purchase' || isExpense)) {
    const twin = db.get(`SELECT * FROM vouchers WHERE type IN ('purchase', 'expense') AND status = 'active' AND partyId = ? AND refNo = ? COLLATE NOCASE AND id <> ?
      AND COALESCE(refDate, date) BETWEEN ? AND ?`, party.id, refNo, input.id ?? 0, ...fyBounds(refDate ?? date));
    if (twin) throw new AppError(`${party.name}'s bill "${refNo}" is already entered as ${twin.number} on ${formatDate(twin.date)}.`, 'refNo');
  }

  let dueDate: ISODate | null = null;
  const credit = party?.creditDays ?? prefs.creditDays;
  if (meta.settles && !account) dueDate = input.dueDate || addDays(date, credit);
  else if (type === 'quotation' || type === 'proforma') dueDate = input.dueDate || addDays(date, prefs.quoteDays);
  if (dueDate && !isISODate(dueDate)) throw new AppError('The due date is not a valid date.', 'dueDate');
  if (dueDate && dueDate < date) throw new AppError('The due date cannot be before the date of the document.', 'dueDate');

  let againstId: number | null = null;
  const allocations: Allocation[] = [];
  if ((type === 'credit_note' || type === 'debit_note') && input.againstId) {
    const kind: VoucherType = type === 'credit_note' ? 'invoice' : 'purchase';
    const bill = db.get('SELECT * FROM vouchers WHERE id = ? AND type = ?', input.againstId, kind);
    if (!bill || bill.status !== 'active') throw new AppError(`The original ${VOUCHERS[kind].label.toLowerCase()} is missing or cancelled. Please choose it again.`, 'againstId');
    if (bill.partyId !== party!.id) throw new AppError(`${bill.number} belongs to a different ${isSales ? 'customer' : 'supplier'}.`, 'againstId');
    if (date < bill.date) throw new AppError(`This note cannot be dated before ${bill.number} (${formatDate(bill.date)}).`, 'date');
    const earlier = db.value<number | null>("SELECT SUM(total) FROM vouchers WHERE againstId = ? AND status = 'active' AND id <> ?", bill.id, input.id ?? 0) ?? 0;
    if (earlier + totals.total > bill.total) {
      throw new AppError(`Notes against ${bill.number} would come to ${money(earlier + totals.total)}, more than its total of ${money(bill.total)}.`, 'lines');
    }
    againstId = bill.id;
    const open = billBalance(db, bill.id, input.id ?? 0);
    const use = Math.min(open, totals.total);
    if (use > 0) allocations.push({ againstId: bill.id, amount: use });
  }

  const spendGroups = isSpend
    ? new Set(lines.map((l) => db.value<string>('SELECT grp FROM ledgers WHERE id = ?', l.ledgerId)))
    : new Set<string>();
  const affectsStock = type === 'invoice' || isAdjustment ? true
    : type === 'purchase' ? spendGroups.size === 1 && spendGroups.has('purchases')
    : type === 'credit_note' || type === 'debit_note' ? input.affectsStock ?? true
    : false;

  const post = new Posting(db);
  if (type === 'invoice' || type === 'credit_note') {
    const s = type === 'invoice' ? 1 : -1;
    post.add(party!.ledgerId, s * totals.total);
    lines.forEach((l, i) => post.add(type === 'credit_note' ? 'SALES_RETURN' : l.kind === 'service' ? 'SERVICE' : 'SALES', -s * totals.lines[i].taxable));
    post.add('OUT_CGST', -s * totals.cgst);
    post.add('OUT_SGST', -s * totals.sgst);
    post.add('OUT_IGST', -s * totals.igst);
    post.add('ROUND', -s * totals.roundOff);
  } else if (isSpend) {
    const s = type === 'debit_note' ? -1 : 1;
    post.add(account ? account.id : party!.ledgerId, -s * totals.total);
    const purchaseLedger = systemLedger(db, 'PURCHASE');
    lines.forEach((l, i) => {
      const t = totals.lines[i];
      const cost = t.taxable + (itc ? 0 : t.cgst + t.sgst + t.igst);
      post.add(type === 'debit_note' && l.ledgerId === purchaseLedger ? 'PURCHASE_RETURN' : l.ledgerId!, s * cost);
    });
    if (itc) {
      post.add('IN_CGST', s * totals.cgst);
      post.add('IN_SGST', s * totals.sgst);
      post.add('IN_IGST', s * totals.igst);
    }
    if (reverseCharge) {
      post.add('RCM_CGST', -s * totals.cgst);
      post.add('RCM_SGST', -s * totals.sgst);
      post.add('RCM_IGST', -s * totals.igst);
    }
    post.add('ROUND', s * totals.roundOff);
  }

  return {
    lines, totals, allocations, entries: post.rows(),
    values: {
      dueDate, partyId: party?.id ?? null, partyName: billTo?.name ?? text(input.billTo?.name) ?? '', gstin: billTo?.gstin ?? '', pos, supplyType,
      taxMode: mode, reverseCharge, itc, affectsStock, refNo, refDate, againstId, sourceId: input.sourceId ?? null,
      accountId: account?.id ?? null, ledgerId: null, mode: account ? text(input.mode, 60) : '',
      amount: account ? totals.total : 0, tds: 0, discount: 0,
      subtotal: totals.subtotal, docDiscount: totals.docDiscount, taxable: totals.taxable,
      cgst: totals.cgst, sgst: totals.sgst, igst: totals.igst, roundOff: totals.roundOff, roundOffOn, total: totals.total,
      billTo: billTo ? JSON.stringify(billTo) : null, shipTo: shipTo ? JSON.stringify(shipTo) : null,
      refs: JSON.stringify((input.refs ?? []).map((r) => ({ id: text(r.id, 60), label: text(r.label, 60), value: text(r.value, 200) })).filter((r) => r.label)),
    },
  };
}

function fyBounds(date: ISODate): [string, string] {
  const start = Number(fyOf(date).slice(0, 4));
  return [`${start}-04-01`, `${start + 1}-03-31`];
}

const emptyMoney = {
  dueDate: null, partyId: null, partyName: '', gstin: '', pos: '', supplyType: 'regular', taxMode: 'none', reverseCharge: false, itc: false,
  affectsStock: false, refNo: '', refDate: null, againstId: null, sourceId: null, accountId: null, ledgerId: null, mode: '',
  amount: 0, tds: 0, discount: 0, subtotal: 0, docDiscount: 0, taxable: 0, cgst: 0, sgst: 0, igst: 0, roundOff: 0, roundOffOn: false, total: 0,
  billTo: null, shipTo: null, refs: '[]',
};

function moneyDraft(db: Db, input: VoucherInput): Draft {
  const incoming = input.type === 'receipt';
  const account = fundLedger(db, input.accountId, 'accountId', incoming ? 'Choose the account the money came into.' : 'Choose the account the money went out of.');
  const party = input.partyId ? getParty(db, input.partyId) : null;
  const other = !party && input.ledgerId ? db.get('SELECT * FROM ledgers WHERE id = ?', input.ledgerId) : undefined;
  if (!party && !other) throw new AppError(incoming ? 'Choose who the money came from.' : 'Choose who or what the money was paid for.', 'partyId');
  if (other && FUND_GROUPS.includes(other.grp)) throw new AppError('To move money between your own accounts, use Transfer instead.', 'partyId');
  if (other && db.get('SELECT 1 FROM parties WHERE ledgerId = ?', other.id)) throw new AppError('Choose this customer or supplier by name.', 'partyId');

  const amount = paise(input.amount, 'The amount', 'amount');
  const tds = party ? paise(input.tds, 'TDS', 'tds') : 0;
  const discount = party ? paise(input.discount, 'The discount', 'discount') : 0;
  const total = amount + tds + discount;
  if (total <= 0) throw new AppError('Enter the amount.', 'amount');

  const allocations: Allocation[] = [];
  if (party) {
    const bills = openBills(db, party.id, incoming ? 'receivable' : 'payable', input.id);
    for (const a of input.allocations ?? []) {
      const use = paise(a.amount, 'An adjusted amount', 'allocations');
      if (!use) continue;
      const bill = bills.find((b) => b.id === a.againstId);
      if (!bill) throw new AppError('One of the selected bills is already settled or no longer exists. Please refresh the list.', 'allocations');
      if (allocations.some((x) => x.againstId === a.againstId)) throw new AppError(`${bill.number} is listed twice.`, 'allocations');
      if (use > bill.balance) throw new AppError(`${bill.number} only has ${money(bill.balance)} left to pay.`, 'allocations');
      allocations.push({ againstId: a.againstId, amount: use });
    }
    const used = allocations.reduce((n, a) => n + a.amount, 0);
    if (used > total) throw new AppError(`You adjusted ${money(used)} against bills, but this entry is only ${money(total)}.`, 'allocations');
  }

  const s = incoming ? 1 : -1;
  const post = new Posting(db);
  post.add(account.id, s * amount);
  post.add(incoming ? 'TDS_REC' : 'TDS_PAY', s * tds);
  post.add(incoming ? 'DISC_ALLOWED' : 'DISC_RECEIVED', s * discount);
  post.add(party ? party.ledgerId : other!.id, -s * total);

  return {
    lines: [], totals: null, allocations, entries: post.rows(),
    values: {
      ...emptyMoney, partyId: party?.id ?? null, partyName: party?.name ?? other!.name, accountId: account.id, ledgerId: other?.id ?? null,
      mode: text(input.mode, 60), refNo: text(input.refNo, 60), refDate: input.refDate || null, amount, tds, discount, total,
    },
  };
}

function contraDraft(db: Db, input: VoucherInput): Draft {
  const from = fundLedger(db, input.accountId, 'accountId', 'Choose the account the money leaves.');
  const to = fundLedger(db, input.ledgerId, 'ledgerId', 'Choose the account the money goes to.');
  if (from.id === to.id) throw new AppError('Choose two different accounts.', 'ledgerId');
  const amount = paise(input.amount, 'The amount', 'amount');
  if (!amount) throw new AppError('Enter the amount.', 'amount');
  const post = new Posting(db);
  post.add(to.id, amount);
  post.add(from.id, -amount);
  return {
    lines: [], totals: null, allocations: [], entries: post.rows(),
    values: {
      ...emptyMoney, partyName: `${from.name} to ${to.name}`, accountId: from.id, ledgerId: to.id, mode: text(input.mode, 60),
      refNo: text(input.refNo, 60), refDate: input.refDate || null, amount, total: amount,
    },
  };
}

function journalDraft(db: Db, input: VoucherInput): Draft {
  const entries: Draft['entries'] = [];
  let debit = 0;
  let credit = 0;
  (input.entries ?? []).forEach((e, i) => {
    if (!e.ledgerId && !e.debit && !e.credit) return;
    const field = `entries.${i}`;
    const d = paise(e.debit, 'The debit', field);
    const c = paise(e.credit, 'The credit', field);
    if (!e.ledgerId || !db.get('SELECT 1 FROM ledgers WHERE id = ?', e.ledgerId)) throw new AppError(`Line ${i + 1}: choose an account.`, field);
    if (!d === !c) throw new AppError(`Line ${i + 1}: enter either a debit or a credit.`, field);
    entries.push({ ledgerId: e.ledgerId, amount: d - c, note: text(e.note, 200) });
    debit += d;
    credit += c;
  });
  if (entries.length < 2) throw new AppError('A journal entry needs at least one debit and one credit.', 'entries');
  if (debit !== credit) throw new AppError(`Debits (${money(debit)}) and credits (${money(credit)}) must be equal.`, 'entries');
  const first = db.value<string>('SELECT name FROM ledgers WHERE id = ?', entries.find((e) => e.amount > 0)!.ledgerId);
  return {
    lines: [], totals: null, allocations: [], entries,
    values: { ...emptyMoney, partyName: first, refNo: text(input.refNo, 60), refDate: input.refDate || null, amount: debit, total: debit },
  };
}

/* ------------------------------ Saving ------------------------------ */

export function saveVoucher(db: Db, input: VoucherInput): Voucher {
  return db.tx(() => {
    const meta = VOUCHERS[input.type];
    if (!meta) throw new AppError('Unknown kind of entry.');
    const what = meta.label.toLowerCase();
    const prefs = getPrefs(db);
    const prev = input.id ? db.get('SELECT * FROM vouchers WHERE id = ?', input.id) : undefined;
    if (input.id && !prev) throw new AppError(`This ${what} no longer exists. It may have been deleted.`);
    if (prev && prev.type !== input.type) throw new AppError('The kind of entry cannot be changed.');
    if (prev?.status === 'cancelled') throw new AppError(`This ${what} is cancelled. Restore it before making changes.`);
    if (!isISODate(input.date)) throw new AppError('Enter a valid date.', 'date');
    assertUnlocked(prefs, input.date);
    if (prev) assertUnlocked(prefs, prev.date);
    const before = prev ? describe(getVoucher(db, prev.id)) : null;

    const draft = input.type === 'receipt' || input.type === 'payment' ? moneyDraft(db, input)
      : input.type === 'contra' ? contraDraft(db, input)
      : input.type === 'journal' ? journalDraft(db, input)
      : documentDraft(db, input, prefs);

    if (prev && meta.settles) {
      const settled = settledAgainst(db, prev.id);
      if (settled > 0 && draft.values.partyId !== prev.partyId) {
        throw new AppError(`Payments of ${money(settled)} are adjusted against ${prev.number}. Remove them before changing the name.`, 'partyId');
      }
      if (settled > (draft.values.total as number)) {
        throw new AppError(`${money(settled)} is already adjusted against ${prev.number}, so its total cannot go below that.`, 'lines');
      }
      if (settled > 0 && draft.values.accountId) throw new AppError(`Payments are already adjusted against ${prev.number}. Remove them first.`, 'accountId');
    }
    if (prev && (prev.type === 'invoice' || prev.type === 'purchase')) {
      const notes = db.get("SELECT COUNT(*) AS n, SUM(total) AS total, MIN(date) AS first FROM vouchers WHERE againstId = ? AND status = 'active'", prev.id)!;
      if (notes.n && notes.total > (draft.values.total as number)) throw new AppError(`Notes of ${money(notes.total)} exist against ${prev.number}, so its total cannot go below that.`, 'lines');
      if (notes.n && draft.values.partyId !== prev.partyId) throw new AppError(`There are notes against ${prev.number}. Delete them before changing the name.`, 'partyId');
      if (notes.n && input.date > notes.first) throw new AppError(`A note against ${prev.number} is dated ${formatDate(notes.first)}, so this date cannot be later.`, 'date');
    }

    // Number: blank takes the next one. Moving an entry to another financial year renumbers it.
    const fy = fyOf(input.date);
    let number = text(input.number, 40);
    if (prev && prev.fy !== fy && number === prev.number) number = '';
    if (!number) number = prev && prev.fy === fy ? prev.number : nextNumber(db, input.type, input.date).number;
    if (meta.gstNumber && number !== prev?.number) {
      const problem = gstNumberProblem(number);
      if (problem) throw new AppError(problem, 'number');
    }
    const clash = db.get('SELECT * FROM vouchers WHERE type = ? AND fy = ? AND number = ? AND id <> ?', input.type, fy, number, input.id ?? 0);
    if (clash) {
      throw new AppError(`${meta.label} number ${number} is already used${clash.partyName ? ` for ${clash.partyName}` : ''} on ${formatDate(clash.date)}. Please use a different number.`, 'number');
    }

    const now = new Date().toISOString();
    const row = {
      ...draft.values, number, seq: seqOf(db, input.type, input.date, number), fy, date: input.date,
      narration: block(input.narration, 1000), notes: block(input.notes), terms: block(input.terms),
      templateId: input.templateId ?? null, updatedAt: now,
    };

    let id: number;
    const cleared = new Map<number, { amount: number; clearedOn: string }>();
    if (prev) {
      id = prev.id;
      for (const e of db.all('SELECT ledgerId, amount, clearedOn FROM entries WHERE voucherId = ? AND clearedOn IS NOT NULL', id)) {
        cleared.set(e.ledgerId, { amount: e.amount, clearedOn: e.clearedOn });
      }
      db.update('vouchers', id, row);
      db.run('DELETE FROM voucherItems WHERE voucherId = ?', id);
      db.run('DELETE FROM entries WHERE voucherId = ?', id);
      db.run('DELETE FROM allocations WHERE voucherId = ?', id);
    } else {
      id = db.insert('vouchers', { ...row, type: input.type, createdAt: now });
    }

    draft.lines.forEach((l, position) => {
      const t = draft.totals!.lines[position];
      db.insert('voucherItems', { voucherId: id, position, ...l, amount: t.amount, taxable: t.taxable, cgst: t.cgst, sgst: t.sgst, igst: t.igst });
    });

    if (draft.entries.reduce((n, e) => n + e.amount, 0) !== 0) throw new Error('Internal error: debits and credits do not match. Nothing was saved.');
    for (const e of draft.entries) {
      const old = cleared.get(e.ledgerId);
      // Keep the bank-reconciled mark when the bank amount did not change.
      db.insert('entries', { voucherId: id, ...e, clearedOn: old && old.amount === e.amount ? old.clearedOn : null });
    }
    for (const a of draft.allocations) db.insert('allocations', { voucherId: id, againstId: a.againstId, amount: a.amount });

    const saved = getVoucher(db, id);
    const changes = before ? diff(before, describe(saved)) : [];
    if (!before || changes.length) audit(db, before ? 'edited' : 'created', 'voucher', id, `${meta.label} ${saved.number}`, changes);
    return saved;
  });
}

const addressText = (a: AddressBlock | null): string =>
  a ? [a.name, a.address.replace(/\n/g, ', '), [a.city, a.pincode].filter(Boolean).join(' '), a.gstin].filter(Boolean).join(', ') : '';

/** The details recorded in the edit log. */
function describe(v: Voucher): Record<string, string> {
  const out: Record<string, string> = {
    Number: v.number, Date: formatDate(v.date), Name: v.partyName, Total: money(v.total), Narration: v.narration, Notes: v.notes, Terms: v.terms,
  };
  if (v.dueDate) out['Due date'] = formatDate(v.dueDate);
  if (v.refNo) out['Reference no.'] = v.refNo;
  if (v.refDate) out['Reference date'] = formatDate(v.refDate);
  if (v.lines.length) {
    out.Items = v.lines.map((l) => `${l.name} x ${qtyText(l.qty)} ${l.unit} @ ${rateText(l.rate)}${l.discountPct ? ` less ${l.discountPct}%` : ''}, GST ${l.gstRate}%`).join('; ');
    out.Taxable = money(v.taxable);
    out.GST = money(v.cgst + v.sgst + v.igst);
    if (v.docDiscount) out.Discount = money(v.docDiscount);
    out['Bill to'] = addressText(v.billTo);
    out['Ship to'] = addressText(v.shipTo);
    out['Place of supply'] = v.pos;
    out['Claim GST credit'] = v.itc ? 'Yes' : 'No';
  }
  for (const r of v.refs) if (r.value) out[r.label] = r.value;
  if (v.accountName) out.Account = v.accountName;
  if (v.mode) out.Mode = v.mode;
  if (v.tds) out.TDS = money(v.tds);
  if (v.discount) out['Settlement discount'] = money(v.discount);
  if (v.type === 'journal') out.Entries = v.entries.map((e) => `${e.ledgerName} ${e.debit ? `Dr ${money(e.debit)}` : `Cr ${money(e.credit)}`}`).join('; ');
  if (v.eway?.number) out['e-Way bill no.'] = v.eway.number;
  if (v.allocations.length) out['Adjusted against'] = v.allocations.map((a) => `${a.againstNumber} ${money(a.amount)}`).join('; ');
  return out;
}

/* ------------------------------ Cancel, restore, delete ------------------------------ */

function mustGet(db: Db, id: number): Row {
  const v = db.get('SELECT * FROM vouchers WHERE id = ?', id);
  if (!v) throw new AppError('This entry no longer exists. It may have been deleted.');
  return v;
}

function assertNoNotes(db: Db, v: Row): void {
  const note = db.get("SELECT number, type FROM vouchers WHERE againstId = ? AND status = 'active'", v.id);
  if (note) throw new AppError(`${VOUCHERS[note.type as VoucherType].label} ${note.number} was made against ${v.number}. Cancel or delete that first.`);
}

export function cancelVoucher(db: Db, id: number, reason: string): Voucher {
  return db.tx(() => {
    const v = mustGet(db, id);
    if (v.status === 'cancelled') return getVoucher(db, id);
    assertUnlocked(getPrefs(db), v.date);
    assertNoNotes(db, v);
    // Money already received stays in the accounts as an advance from the customer.
    db.run('DELETE FROM allocations WHERE againstId = ?', id);
    const why = text(reason, 200);
    db.update('vouchers', id, { status: 'cancelled', cancelReason: why, updatedAt: new Date().toISOString() });
    audit(db, 'cancelled', 'voucher', id, `${VOUCHERS[v.type as VoucherType].label} ${v.number}`, why ? [{ field: 'Reason', before: '', after: why }] : []);
    return getVoucher(db, id);
  });
}

export function restoreVoucher(db: Db, id: number): Voucher {
  return db.tx(() => {
    const v = mustGet(db, id);
    if (v.status === 'active') return getVoucher(db, id);
    assertUnlocked(getPrefs(db), v.date);
    if (v.againstId) {
      const bill = mustGet(db, v.againstId);
      if (bill.status !== 'active') throw new AppError(`${bill.number} is cancelled. Restore it first.`);
      const others = db.value<number | null>("SELECT SUM(total) FROM vouchers WHERE againstId = ? AND status = 'active'", bill.id) ?? 0;
      if (others + v.total > bill.total) throw new AppError(`Notes against ${bill.number} would be more than its total of ${money(bill.total)}.`);
    }
    if (v.refNo && v.partyId && (v.type === 'purchase' || v.type === 'expense')) {
      const twin = db.get(`SELECT number FROM vouchers WHERE type IN ('purchase', 'expense') AND status = 'active' AND partyId = ? AND refNo = ? COLLATE NOCASE
        AND COALESCE(refDate, date) BETWEEN ? AND ?`, v.partyId, v.refNo, ...fyBounds(v.refDate ?? v.date));
      if (twin) throw new AppError(`The same supplier bill is already entered as ${twin.number}.`);
    }
    db.update('vouchers', id, { status: 'active', cancelReason: '', updatedAt: new Date().toISOString() });
    // Bills may have been settled another way meanwhile, so never adjust more than is still open.
    for (const a of db.all('SELECT * FROM allocations WHERE voucherId = ?', id)) {
      const open = a.againstId ? billBalance(db, a.againstId, id) : openingBalanceLeft(db, v.partyId, v.type, id);
      if (open <= 0) db.run('DELETE FROM allocations WHERE id = ?', a.id);
      else if (open < a.amount) db.update('allocations', a.id, { amount: open });
    }
    audit(db, 'restored', 'voucher', id, `${VOUCHERS[v.type as VoucherType].label} ${v.number}`);
    return getVoucher(db, id);
  });
}

/** Deletes a voucher for good. Returns the stored attachment files that can now be removed. */
export function removeVoucher(db: Db, id: number): string[] {
  return db.tx(() => {
    const v = mustGet(db, id);
    assertUnlocked(getPrefs(db), v.date);
    assertNoNotes(db, v);
    const files = db.all<{ stored: string }>('SELECT stored FROM attachments WHERE voucherId = ?', id).map((f) => f.stored);
    audit(db, 'deleted', 'voucher', id, `${VOUCHERS[v.type as VoucherType].label} ${v.number}`, diff(describe(getVoucher(db, id)), {}));
    db.run('DELETE FROM vouchers WHERE id = ?', id);
    return files;
  });
}

/* ------------------------------ Outstanding bills ------------------------------ */

function settledAgainst(db: Db, billId: number, exceptVoucher = 0): Paise {
  return db.value<number | null>('SELECT SUM(amount) FROM activeAllocations WHERE againstId = ? AND voucherId <> ?', billId, exceptVoucher) ?? 0;
}
function billBalance(db: Db, billId: number, exceptVoucher = 0): Paise {
  const total = db.value<number | null>("SELECT total FROM vouchers WHERE id = ? AND status = 'active' AND NOT (type = 'expense' AND accountId IS NOT NULL)", billId) ?? 0;
  return total - settledAgainst(db, billId, exceptVoucher);
}

/** What is still unpaid of a party's opening balance, for receipts (they owe us) or payments (we owe them). */
function openingBalanceLeft(db: Db, partyId: number, voucherType: VoucherType, exceptVoucher = 0): Paise {
  const receivable = voucherType === 'receipt' || voucherType === 'credit_note';
  const opening = db.value<number>('SELECT l.opening FROM parties p JOIN ledgers l ON l.id = p.ledgerId WHERE p.id = ?', partyId);
  const size = receivable ? opening : -opening;
  if (size <= 0) return 0;
  const types = receivable ? "('receipt', 'credit_note')" : "('payment', 'debit_note')";
  const used = db.value<number | null>(
    `SELECT SUM(amount) FROM activeAllocations WHERE againstId IS NULL AND partyId = ? AND type IN ${types} AND voucherId <> ?`, partyId, exceptVoucher) ?? 0;
  return size - used;
}

/** Unpaid bills of one customer (receivable) or supplier (payable), oldest first. */
export function openBills(db: Db, partyId: number, side: 'receivable' | 'payable', exceptVoucher = 0): OpenBill[] {
  const out: OpenBill[] = [];
  const opening = openingBalanceLeft(db, partyId, side === 'receivable' ? 'receipt' : 'payment', exceptVoucher);
  if (opening > 0) out.push({ id: null, number: 'Opening balance', date: null, dueDate: null, total: opening, balance: opening });
  const types = side === 'receivable' ? "v.type = 'invoice'" : "(v.type = 'purchase' OR (v.type = 'expense' AND v.accountId IS NULL))";
  const rows = db.all(`
    SELECT v.id, v.number, v.refNo, v.type, v.date, v.dueDate, v.total, v.total - COALESCE(
      (SELECT SUM(a.amount) FROM activeAllocations a WHERE a.againstId = v.id AND a.voucherId <> :except), 0) AS balance
    FROM vouchers v WHERE v.partyId = :partyId AND v.status = 'active' AND ${types} ORDER BY v.date, v.id`, { partyId, except: exceptVoucher });
  for (const r of rows) {
    if (r.balance > 0) out.push({ id: r.id, number: r.type !== 'invoice' && r.refNo ? `${r.refNo} (${r.number})` : r.number, date: r.date, dueDate: r.dueDate, total: r.total, balance: r.balance });
  }
  return out;
}

/** Advances and notes that are not yet adjusted against any bill. */
export function openCredits(db: Db, partyId: number, side: 'receivable' | 'payable'): OpenCredit[] {
  const types = side === 'receivable' ? "('receipt', 'credit_note')" : "('payment', 'debit_note')";
  return db.all(`
    SELECT v.id, v.type, v.number, v.date, v.total - COALESCE((SELECT SUM(a.amount) FROM allocations a WHERE a.voucherId = v.id), 0) AS available
    FROM vouchers v WHERE v.partyId = ? AND v.status = 'active' AND v.type IN ${types} ORDER BY v.date, v.id`, partyId)
    .filter((r) => r.available > 0) as unknown as OpenCredit[];
}

/** Uses an advance or note to settle a bill. */
export function applyCredit(db: Db, creditId: number, billId: number, amount: Paise): void {
  db.tx(() => {
    const credit = mustGet(db, creditId);
    const bill = mustGet(db, billId);
    const prefs = getPrefs(db);
    assertUnlocked(prefs, credit.date);
    if (!SETTLERS.includes(credit.type) || credit.status !== 'active' || bill.status !== 'active' || !bill.partyId || credit.partyId !== bill.partyId) {
      throw new AppError('This credit cannot be used for this bill.');
    }
    const receivable = bill.type === 'invoice';
    if (receivable !== (credit.type === 'receipt' || credit.type === 'credit_note')) throw new AppError('This credit cannot be used for this bill.');
    const available = credit.total - (db.value<number | null>('SELECT SUM(amount) FROM allocations WHERE voucherId = ?', creditId) ?? 0);
    const open = billBalance(db, billId);
    if (!Number.isInteger(amount) || amount <= 0 || amount > available || amount > open) {
      throw new AppError(`You can adjust up to ${money(Math.max(0, Math.min(available, open)))}.`, 'amount');
    }
    const existing = db.get('SELECT * FROM allocations WHERE voucherId = ? AND againstId = ?', creditId, billId);
    if (existing) db.update('allocations', existing.id, { amount: existing.amount + amount });
    else db.insert('allocations', { voucherId: creditId, againstId: billId, amount });
    audit(db, 'edited', 'voucher', creditId, `${VOUCHERS[credit.type as VoucherType].label} ${credit.number}`, [{ field: 'Adjusted against', before: '', after: `${bill.number} ${money(amount)}` }]);
  });
}

export function removeAllocation(db: Db, creditId: number, billId: number | null): void {
  db.tx(() => {
    const credit = mustGet(db, creditId);
    assertUnlocked(getPrefs(db), credit.date);
    const row = db.get('SELECT * FROM allocations WHERE voucherId = ? AND againstId IS ?', creditId, billId);
    if (!row) return;
    db.run('DELETE FROM allocations WHERE id = ?', row.id);
    const billNo = billId ? mustGet(db, billId).number : 'Opening balance';
    audit(db, 'edited', 'voucher', creditId, `${VOUCHERS[credit.type as VoucherType].label} ${credit.number}`, [{ field: 'Adjusted against', before: `${billNo} ${money(row.amount)}`, after: '' }]);
  });
}

/* ------------------------------ Reading ------------------------------ */

const SUMMARY_SQL = `
  SELECT v.*, ${aboutSql('v')} AS about, COALESCE(acc.name, '') AS accountName, COALESCE(led.name, '') AS ledgerName,
    COALESCE((SELECT SUM(a.amount) FROM activeAllocations a WHERE a.againstId = v.id), 0) AS settledAmt,
    COALESCE((SELECT SUM(a.amount) FROM allocations a WHERE a.voucherId = v.id), 0) AS usedAmt,
    (SELECT COUNT(*) FROM attachments t WHERE t.voucherId = v.id) AS attachments,
    EXISTS (SELECT 1 FROM vouchers c WHERE c.sourceId = v.id AND c.status = 'active') AS converted
  FROM vouchers v
  LEFT JOIN ledgers acc ON acc.id = v.accountId
  LEFT JOIN ledgers led ON led.id = v.ledgerId`;

function toSummary(r: Row, on: ISODate): VoucherSummary {
  const type = r.type as VoucherType;
  const active = r.status === 'active';
  const paidNow = type === 'expense' && !!r.accountId;
  let settled = 0;
  let balance = 0;
  let payStatus: PayStatus = 'none';
  if (active && VOUCHERS[type].settles) {
    settled = paidNow ? r.total : r.settledAmt;
    balance = r.total - settled;
    payStatus = balance <= 0 ? 'paid' : r.dueDate && r.dueDate < on ? 'overdue' : settled > 0 ? 'partial' : 'unpaid';
  } else if (active && SETTLERS.includes(type) && r.partyId) {
    settled = r.usedAmt;
    balance = r.total - settled;
  }
  return {
    id: r.id, type, number: r.number, fy: r.fy, date: r.date, dueDate: r.dueDate, partyId: r.partyId, partyName: r.partyName, about: r.about,
    refNo: r.refNo, refDate: r.refDate, mode: r.mode, accountId: r.accountId, accountName: r.accountName, ledgerId: r.ledgerId, ledgerName: r.ledgerName,
    taxable: r.taxable, cgst: r.cgst, sgst: r.sgst, igst: r.igst, roundOff: r.roundOff, total: r.total, amount: r.amount, tds: r.tds, discount: r.discount,
    settled, balance, status: r.status, payStatus, converted: !!r.converted, narration: r.narration, attachments: r.attachments, updatedAt: r.updatedAt,
  };
}

export function listVouchers(db: Db, f: VoucherFilter): VoucherSummary[] {
  if (!f.types.length) return [];
  const where = [`v.type IN (${f.types.map((t) => `'${VOUCHERS[t] ? t : ''}'`).join(', ')})`];
  const params: Record<string, string | number> = {};
  if (f.from) { where.push('v.date >= :from'); params.from = f.from; }
  if (f.to) { where.push('v.date <= :to'); params.to = f.to; }
  if (f.partyId) { where.push('v.partyId = :partyId'); params.partyId = f.partyId; }
  if (f.status === 'active' || f.status === 'cancelled') { where.push('v.status = :status'); params.status = f.status; }
  const search = f.search?.trim();
  if (search) {
    where.push(`(v.number LIKE :search OR v.partyName LIKE :search OR v.refNo LIKE :search OR v.narration LIKE :search OR v.gstin LIKE :search
      OR EXISTS (SELECT 1 FROM voucherItems vi WHERE vi.voucherId = v.id AND (vi.name LIKE :search OR vi.details LIKE :search)))`);
    params.search = `%${search}%`;
  }
  const sql = `${SUMMARY_SQL} WHERE ${where.join(' AND ')} ORDER BY v.date DESC, v.seq DESC, v.id DESC`;
  const rows = Object.keys(params).length ? db.all(sql, params) : db.all(sql);
  const on = today();
  let out = rows.map((r) => toSummary(r, on));
  if (f.pay === 'open') out = out.filter((v) => v.balance > 0);
  else if (f.pay === 'overdue') out = out.filter((v) => v.payStatus === 'overdue');
  else if (f.pay === 'paid') out = out.filter((v) => v.payStatus === 'paid');
  return f.limit ? out.slice(0, f.limit) : out;
}

const ALLOC_SQL = `
  SELECT a.voucherId, v.type AS voucherType, v.number AS voucherNumber, v.date AS voucherDate, v.mode,
         a.againstId, COALESCE(b.number, 'Opening balance') AS againstNumber, b.date AS againstDate, a.amount
  FROM allocations a JOIN vouchers v ON v.id = a.voucherId LEFT JOIN vouchers b ON b.id = a.againstId`;

export function getVoucher(db: Db, id: number): Voucher {
  const r = db.get(`${SUMMARY_SQL} WHERE v.id = ?`, id);
  if (!r) throw new AppError('This entry no longer exists. It may have been deleted.');
  const links: LinkedDoc[] = [];
  const link = (rows: Row[], relation: LinkedDoc['relation']) => {
    for (const x of rows) if (!links.some((l) => l.id === x.id)) links.push({ id: x.id, type: x.type, number: x.number, date: x.date, relation });
  };
  link(db.all('SELECT * FROM vouchers WHERE id IN (?, ?)', r.sourceId, r.againstId), 'from');
  link(db.all('SELECT * FROM vouchers WHERE sourceId = ? OR againstId = ? ORDER BY date, id', id, id), 'to');
  return {
    ...toSummary(r, today()),
    billTo: r.billTo ? JSON.parse(r.billTo) : null,
    shipTo: r.shipTo ? JSON.parse(r.shipTo) : null,
    refs: JSON.parse(r.refs),
    gstin: r.gstin, pos: r.pos, supplyType: r.supplyType, taxMode: r.taxMode,
    reverseCharge: !!r.reverseCharge, itc: !!r.itc, affectsStock: !!r.affectsStock, againstId: r.againstId, sourceId: r.sourceId,
    lines: db.all('SELECT * FROM voucherItems WHERE voucherId = ? ORDER BY position', id) as unknown as SavedLine[],
    subtotal: r.subtotal, docDiscount: r.docDiscount, roundOffOn: !!r.roundOffOn, terms: r.terms, notes: r.notes, templateId: r.templateId,
    entries: db.all('SELECT e.*, l.name AS ledgerName FROM entries e JOIN ledgers l ON l.id = e.ledgerId WHERE e.voucherId = ? ORDER BY e.amount < 0, e.id', id)
      .map((e) => ({ ledgerId: e.ledgerId, ledgerName: e.ledgerName, debit: Math.max(0, e.amount), credit: Math.max(0, -e.amount), note: e.note })),
    allocations: db.all(`${ALLOC_SQL} WHERE a.voucherId = ? ORDER BY b.date, a.id`, id) as unknown as AllocationRow[],
    settledBy: db.all(`${ALLOC_SQL} WHERE a.againstId = ? AND v.status = 'active' ORDER BY v.date, a.id`, id) as unknown as AllocationRow[],
    links,
    files: db.all('SELECT id, voucherId, name, mime, size, addedAt FROM attachments WHERE voucherId = ? ORDER BY id', id) as unknown as Attachment[],
    eway: readEway(db, id),
    createdAt: r.createdAt, cancelReason: r.cancelReason,
  };
}

/** Numbers missing from a series, such as an invoice that was deleted: "4 to 9, 12". Empty when there are none. */
export function numberGaps(db: Db, type: VoucherType, fy: string, show = 20): string {
  const rows = db.all<{ seq: number }>('SELECT DISTINCT seq FROM vouchers WHERE type = ? AND fy = ? AND seq IS NOT NULL ORDER BY seq', type, fy);
  const gaps: string[] = [];
  for (let i = 1; i < rows.length; i++) {
    const from = rows[i - 1].seq + 1;
    const to = rows[i].seq - 1;
    if (from <= to) gaps.push(from === to ? String(from) : `${from} to ${to}`);
  }
  return gaps.length > show ? `${gaps.slice(0, show).join(', ')} and more` : gaps.join(', ');
}

export const isFundGroup = (grp: GroupCode): boolean => FUND_GROUPS.includes(grp) && !!GROUPS[grp];
