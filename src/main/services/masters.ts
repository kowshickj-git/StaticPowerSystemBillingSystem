import { GROUPS, type SystemCode } from '@shared/accounts';
import { cleanGstin, gstinProblem, hsnProblem, panFromGstin, posLabel, stateFromGstin } from '@shared/gst';
import { money, type Paise } from '@shared/money';
import type { AddressBlock, Item, Ledger, Party, PartyKind } from '@shared/types';
import { AppError, type Db, type Row } from '../db';
import { audit, diff } from './audit';
import { stockPositions } from './stock';

const clean = (s: unknown): string => String(s ?? '').replace(/\s+/g, ' ').trim();
const cleanLines = (s: unknown): string => String(s ?? '').split(/\r?\n/).map((l) => l.trim()).join('\n').trim();

/* ------------------------------ Ledgers ------------------------------ */

const LEDGER_SQL = `
  SELECT l.*, p.id AS partyId, l.opening + COALESCE(b.moved, 0) AS balance
  FROM ledgers l
  LEFT JOIN parties p ON p.ledgerId = l.id
  LEFT JOIN (SELECT ledgerId, SUM(amount) AS moved FROM posted GROUP BY ledgerId) b ON b.ledgerId = l.id`;

const toLedger = (r: Row): Ledger => ({ ...r, active: !!r.active, partyId: r.partyId ?? null } as Ledger);

export function listLedgers(db: Db): Ledger[] {
  return db.all(`${LEDGER_SQL} ORDER BY l.name`).map(toLedger);
}
export function getLedger(db: Db, id: number): Ledger {
  const r = db.get(`${LEDGER_SQL} WHERE l.id = ?`, id);
  if (!r) throw new AppError('This ledger no longer exists.');
  return toLedger(r);
}
export function systemLedger(db: Db, code: SystemCode): number {
  const id = db.value<number | null>('SELECT id FROM ledgers WHERE code = ?', code);
  if (!id) throw new Error(`System ledger ${code} is missing`);
  return id;
}

function ledgerNameTaken(db: Db, name: string, exceptId = 0): Row | undefined {
  return db.get(`SELECT l.*, p.id AS partyId FROM ledgers l LEFT JOIN parties p ON p.ledgerId = l.id WHERE l.name = ? AND l.id <> ?`, name, exceptId);
}

export type LedgerInput = Partial<Omit<Ledger, 'balance' | 'partyId' | 'code'>> & { name: string; grp: Ledger['grp'] };

const describeLedger = (l: Row) => ({
  Name: l.name, Group: GROUPS[l.grp as Ledger['grp']]?.name ?? l.grp, 'Opening balance': `${money(Math.abs(l.opening))} ${l.opening < 0 ? 'Cr' : 'Dr'}`,
  Active: !!l.active, Bank: l.bankName, 'Account no.': l.accountNo, IFSC: l.ifsc, UPI: l.upiId, Notes: l.notes,
});

export function saveLedger(db: Db, input: LedgerInput): Ledger {
  return db.tx(() => {
    const before = input.id ? db.get('SELECT * FROM ledgers WHERE id = ?', input.id) : undefined;
    if (input.id && !before) throw new AppError('This ledger no longer exists.');
    if (input.id && db.get('SELECT 1 FROM parties WHERE ledgerId = ?', input.id)) {
      throw new AppError('This is a customer or supplier. Edit it on the Customers or Suppliers page.');
    }
    const name = clean(input.name);
    if (!name) throw new AppError('Enter a name for this ledger.', 'name');
    const group = GROUPS[input.grp];
    if (!group || (!group.selectable && !before?.code)) throw new AppError('Choose a group for this ledger.', 'grp');
    if (before?.code && before.grp !== input.grp) throw new AppError('The software uses this ledger itself, so its group cannot be changed. You can still rename it.', 'grp');
    if (ledgerNameTaken(db, name, input.id)) throw new AppError(`There is already a ledger or party called "${name}".`, 'name');
    const opening = Math.round(input.opening ?? before?.opening ?? 0);
    const upiId = clean(input.upiId ?? before?.upiId);
    if (upiId && !/^[\w.\-]{2,256}@[A-Za-z][\w.\-]{1,64}$/.test(upiId)) throw new AppError('A UPI ID looks like name@bank.', 'upiId');
    const values = {
      name, grp: input.grp, opening,
      active: before?.code ? true : input.active ?? true,
      notes: cleanLines(input.notes ?? before?.notes),
      accountName: clean(input.accountName ?? before?.accountName),
      bankName: clean(input.bankName ?? before?.bankName),
      accountNo: clean(input.accountNo ?? before?.accountNo),
      ifsc: clean(input.ifsc ?? before?.ifsc).toUpperCase(),
      branch: clean(input.branch ?? before?.branch),
      upiId,
    };
    let id = input.id ?? 0;
    if (id) db.update('ledgers', id, values);
    else id = db.insert('ledgers', values);
    const after = db.get('SELECT * FROM ledgers WHERE id = ?', id)!;
    const changes = before ? diff(describeLedger(before), describeLedger(after)) : [];
    if (!before || changes.length) audit(db, before ? 'edited' : 'created', 'ledger', id, name, changes);
    return getLedger(db, id);
  });
}

export function saveOpenings(db: Db, rows: { id: number; opening: Paise }[]): void {
  db.tx(() => {
    for (const r of rows) {
      const before = db.get('SELECT * FROM ledgers WHERE id = ?', r.id);
      if (!before || before.opening === r.opening) continue;
      db.update('ledgers', r.id, { opening: Math.round(r.opening) });
      audit(db, 'edited', 'ledger', r.id, before.name, diff(describeLedger(before), describeLedger({ ...before, opening: r.opening })));
    }
  });
}

export function removeLedger(db: Db, id: number): void {
  db.tx(() => {
    const l = db.get('SELECT * FROM ledgers WHERE id = ?', id);
    if (!l) return;
    if (l.code) throw new AppError('The software uses this ledger itself, so it cannot be deleted.');
    if (db.get('SELECT 1 FROM parties WHERE ledgerId = ?', id)) throw new AppError('Delete this on the Customers or Suppliers page.');
    const used = db.value(`SELECT (SELECT COUNT(*) FROM entries WHERE ledgerId = :id) + (SELECT COUNT(*) FROM voucherItems WHERE ledgerId = :id)
      + (SELECT COUNT(*) FROM vouchers WHERE accountId = :id OR ledgerId = :id)`, { id });
    if (used) throw new AppError(`"${l.name}" has entries, so deleting it would break your accounts. You can hide it instead.`);
    db.run('DELETE FROM ledgers WHERE id = ?', id);
    audit(db, 'deleted', 'ledger', id, l.name, diff(describeLedger(l), {}));
  });
}

/* ------------------------------ Customers and suppliers ------------------------------ */

const PARTY_SQL = `
  SELECT p.*, l.name, l.opening, l.active, l.opening + COALESCE(b.moved, 0) AS balance
  FROM parties p JOIN ledgers l ON l.id = p.ledgerId
  LEFT JOIN (SELECT ledgerId, SUM(amount) AS moved FROM posted GROUP BY ledgerId) b ON b.ledgerId = l.id`;

const toParty = (r: Row): Party => ({ ...r, active: !!r.active, shipping: JSON.parse(r.shipping) } as Party);

export function listParties(db: Db): Party[] {
  return db.all(`${PARTY_SQL} ORDER BY l.name`).map(toParty);
}
export function getParty(db: Db, id: number): Party {
  const r = db.get(`${PARTY_SQL} WHERE p.id = ?`, id);
  if (!r) throw new AppError('This customer or supplier no longer exists.');
  return toParty(r);
}

export type PartyInput = Partial<Omit<Party, 'balance' | 'ledgerId'>> & { name: string; kind: PartyKind };

export function cleanAddress(a: Partial<AddressBlock> | null | undefined, what = 'address'): AddressBlock {
  const gstin = cleanGstin(a?.gstin ?? '');
  const problem = gstinProblem(gstin);
  if (problem) throw new AppError(`${what}: ${problem}`, 'gstin');
  return {
    name: clean(a?.name), address: cleanLines(a?.address), city: clean(a?.city), pincode: clean(a?.pincode),
    stateCode: (gstin && stateFromGstin(gstin)) || clean(a?.stateCode), gstin, phone: clean(a?.phone),
  };
}

const describeParty = (p: Row) => ({
  Name: p.name, Type: p.kind, GSTIN: p.gstin, State: posLabel(p.stateCode), Address: p.address, City: p.city, PIN: p.pincode, Contact: p.contact,
  Phone: p.phone, Email: p.email, 'Credit days': p.creditDays, 'Credit limit': money(p.creditLimit ?? 0),
  'Opening balance': `${money(Math.abs(p.opening))} ${p.opening < 0 ? 'Cr' : 'Dr'}`, Active: !!p.active, Notes: p.notes,
});

export function saveParty(db: Db, input: PartyInput): Party {
  return db.tx(() => {
    const before = input.id ? db.get(`${PARTY_SQL} WHERE p.id = ?`, input.id) : undefined;
    if (input.id && !before) throw new AppError('This customer or supplier no longer exists.');
    const merged = { ...(before ? toParty(before) : {}), ...input } as Partial<Party> & PartyInput;
    const name = clean(merged.name);
    if (!name) throw new AppError('Enter a name.', 'name');
    const taken = ledgerNameTaken(db, name, before?.ledgerId);
    if (taken) {
      throw new AppError(taken.partyId
        ? `"${name}" already exists. Open it and choose "Both" if you buy from them and sell to them.`
        : `"${name}" is already used as an account name. Please make this name a little different.`, 'name');
    }
    const gstin = cleanGstin(merged.gstin ?? '');
    const problem = gstinProblem(gstin);
    if (problem) throw new AppError(problem, 'gstin');
    const days = merged.creditDays ?? null;
    if (days !== null && (!Number.isInteger(days) || days < 0 || days > 3650)) throw new AppError('Credit days must be a whole number.', 'creditDays');
    let regType = merged.regType ?? (gstin ? 'regular' : 'unregistered');
    if (gstin && (regType === 'unregistered' || regType === 'overseas')) regType = 'regular';
    if (!gstin && (regType === 'regular' || regType === 'composition')) regType = 'unregistered';

    const grp = merged.kind === 'supplier' ? 'creditors' : 'debtors';
    const opening = Math.round(merged.opening ?? 0);
    let ledgerId = before?.ledgerId as number | undefined;
    if (ledgerId) db.update('ledgers', ledgerId, { name, grp, opening, active: merged.active ?? true });
    else ledgerId = db.insert('ledgers', { name, grp, opening, active: merged.active ?? true });

    const values = {
      ledgerId, kind: merged.kind,
      contact: clean(merged.contact), phone: clean(merged.phone), email: clean(merged.email),
      regType, gstin,
      pan: (gstin && panFromGstin(gstin)) || clean(merged.pan).toUpperCase(),
      address: cleanLines(merged.address), city: clean(merged.city), pincode: clean(merged.pincode),
      stateCode: (gstin && stateFromGstin(gstin)) || (regType === 'overseas' ? '96' : clean(merged.stateCode)),
      creditDays: days, creditLimit: Math.max(0, Math.round(merged.creditLimit ?? 0)), notes: cleanLines(merged.notes),
      shipping: JSON.stringify((merged.shipping ?? []).map((s) => cleanAddress(s, 'Delivery address')).filter((s) => s.name || s.address)),
    };
    let id = input.id ?? 0;
    if (id) db.update('parties', id, values);
    else id = db.insert('parties', values);

    const after = db.get(`${PARTY_SQL} WHERE p.id = ?`, id)!;
    const changes = before ? diff(describeParty(before), describeParty(after)) : [];
    if (!before || changes.length) audit(db, before ? 'edited' : 'created', 'party', id, name, changes);
    return toParty(after);
  });
}

export function removeParty(db: Db, id: number): void {
  db.tx(() => {
    const p = db.get(`${PARTY_SQL} WHERE p.id = ?`, id);
    if (!p) return;
    const used = db.value('SELECT (SELECT COUNT(*) FROM vouchers WHERE partyId = ?) + (SELECT COUNT(*) FROM entries WHERE ledgerId = ?)', id, p.ledgerId);
    if (used) throw new AppError(`"${p.name}" has entries, so deleting it would break your accounts. You can hide it instead.`);
    db.run('DELETE FROM parties WHERE id = ?', id);
    db.run('DELETE FROM ledgers WHERE id = ?', p.ledgerId);
    audit(db, 'deleted', 'party', id, p.name, diff(describeParty(p), {}));
  });
}

/* ------------------------------ Items ------------------------------ */

export function listItems(db: Db): Item[] {
  const stock = stockPositions(db);
  return db.all('SELECT * FROM items ORDER BY name').map((r) => ({
    ...r, trackStock: !!r.trackStock, active: !!r.active,
    qty: stock.get(r.id)?.qty ?? 0, value: stock.get(r.id)?.value ?? 0,
  }) as Item);
}
export function getItem(db: Db, id: number): Item {
  const item = listItems(db).find((i) => i.id === id);
  if (!item) throw new AppError('This item no longer exists.');
  return item;
}

export type ItemInput = Partial<Omit<Item, 'qty' | 'value'>> & { name: string };

const describeItem = (i: Row) => ({
  Name: i.name, Type: i.kind, HSN: i.hsn, Unit: i.unit, 'Selling price': i.saleRate, 'Purchase price': i.purchaseRate, 'GST %': i.gstRate,
  'Track stock': !!i.trackStock, 'Opening quantity': i.openingQty, 'Opening rate': i.openingRate, 'Reorder level': i.reorderLevel,
  Category: i.category, Code: i.sku, Details: i.details, Active: !!i.active,
});

export function saveItem(db: Db, input: ItemInput): Item {
  return db.tx(() => {
    const before = input.id ? db.get('SELECT * FROM items WHERE id = ?', input.id) : undefined;
    if (input.id && !before) throw new AppError('This item no longer exists.');
    const m = { ...before, ...input } as Row;
    const name = clean(m.name);
    if (!name) throw new AppError('Enter the item name.', 'name');
    if (db.get('SELECT 1 FROM items WHERE name = ? AND id <> ?', name, input.id ?? 0)) throw new AppError(`There is already an item called "${name}".`, 'name');
    const hsn = String(m.hsn ?? '').replace(/\s/g, '');
    const problem = hsnProblem(hsn);
    if (problem) throw new AppError(problem, 'hsn');
    const num = (v: unknown, label: string, field: string, max = 1e9): number => {
      const n = Number(v ?? 0);
      if (!Number.isFinite(n) || n < 0 || n > max) throw new AppError(`${label} is not a valid number.`, field);
      return n;
    };
    const kind = m.kind === 'service' ? 'service' : 'goods';
    const trackStock = kind === 'goods' && (m.trackStock ?? true) ? true : false;
    const values = {
      name, kind, hsn, sku: clean(m.sku), category: clean(m.category), unit: clean(m.unit) || 'nos',
      saleRate: num(m.saleRate, 'The selling price', 'saleRate'),
      purchaseRate: num(m.purchaseRate, 'The purchase price', 'purchaseRate'),
      gstRate: num(m.gstRate ?? 18, 'The GST rate', 'gstRate', 100),
      details: cleanLines(m.details), trackStock,
      openingQty: trackStock ? num(m.openingQty, 'The opening quantity', 'openingQty') : 0,
      openingRate: trackStock ? num(m.openingRate, 'The opening rate', 'openingRate') : 0,
      reorderLevel: num(m.reorderLevel, 'The reorder level', 'reorderLevel'),
      active: m.active ?? true,
    };
    let id = input.id ?? 0;
    if (id) db.update('items', id, values);
    else id = db.insert('items', values);
    const after = db.get('SELECT * FROM items WHERE id = ?', id)!;
    const changes = before ? diff(describeItem(before), describeItem(after)) : [];
    if (!before || changes.length) audit(db, before ? 'edited' : 'created', 'item', id, name, changes);
    return getItem(db, id);
  });
}

export function removeItem(db: Db, id: number): void {
  db.tx(() => {
    const i = db.get('SELECT * FROM items WHERE id = ?', id);
    if (!i) return;
    if (db.value('SELECT COUNT(*) FROM voucherItems WHERE itemId = ?', id)) {
      throw new AppError(`"${i.name}" is used in your bills, so it cannot be deleted. You can hide it instead.`);
    }
    db.run('DELETE FROM items WHERE id = ?', id);
    audit(db, 'deleted', 'item', id, i.name, diff(describeItem(i), {}));
  });
}
