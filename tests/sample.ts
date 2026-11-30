import { Companies } from '../src/main/companies';
import type { Db } from '../src/main/db';
import { saveItem, saveLedger, saveParty } from '../src/main/services/masters';
import { initBooks } from '../src/main/services/seed';
import { savePrefs } from '../src/main/services/settings';
import { saveVoucher } from '../src/main/services/vouchers';

// Everything in here is made up. Real business details never belong in this folder.
/** Made-up GSTINs. They pass the checksum, but their PANs are never issued. */
export const SELLER = '33AAAPA0000A1ZE';
export const BUYER = '33BBBPB1111B1Z1';
/** The example GSTIN used throughout GST documentation. */
export const OUTSIDER = '27AAPFU0939F1ZV';

export const SAMPLE = {
  name: 'SAMPLE POWER SYSTEMS', address: '1, Example Street\nGuindy', city: 'Chennai', pincode: '600032', stateCode: '33', phone: '98000 00000', gstin: SELLER,
};

/** One customer, one item, one bank account and invoice SPS/26-27/75, delivered to another state. */
export function sampleBooks(db: Db): Db {
  initBooks(db, SAMPLE);
  if (db.value('SELECT COUNT(*) FROM vouchers') > 0) return db;
  db.tx(() => {
    savePrefs(db, { booksFrom: '2026-04-01' });
    const bank = saveLedger(db, { name: 'Example Bank', grp: 'bank', accountName: SAMPLE.name, bankName: 'EXAMPLE BANK', accountNo: '000000000000', ifsc: 'EXMP0000001', branch: 'GUINDY' });
    const prefs = savePrefs(db, { invoiceBankId: bank.id });
    const shipTo = { name: 'Example Hospital', address: 'Stores Department\n2, Example Road', city: 'Puducherry', pincode: '605001', stateCode: '34', gstin: '', phone: '' };
    const buyer = saveParty(db, { name: 'EXAMPLE BUYERS', kind: 'customer', gstin: BUYER, address: '3, Example Nagar', city: 'Salem', pincode: '636001', shipping: [shipTo] });
    const item = saveItem(db, { name: '6kVA/192V Online UPS', hsn: '8504', unit: 'nos', saleRate: 45000, gstRate: 18, trackStock: false });
    saveVoucher(db, {
      type: 'invoice', number: 'SPS/26-27/75', date: '2026-10-06', partyId: buyer.id, shipTo,
      refs: prefs.refFields.filter((f) => f.enabled).map((f) => ({ id: f.id, label: f.label, value: f.id === 'buyerRef' ? 'PHONE' : '' })),
      lines: [{ itemId: item.id, ledgerId: null, name: item.name, details: '', kind: 'goods', hsn: '8504', qty: 2, unit: 'nos', rate: 45000, discountPct: 0, gstRate: 18 }],
    });
  });
  return db;
}

/** A set of companies with the sample books open. */
export function sampleCompanies(root: string, docs: string): Companies {
  const companies = new Companies(root, docs);
  if (!companies.start()) sampleBooks(companies.create(SAMPLE).db);
  return companies;
}
