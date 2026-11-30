import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { addDays, today } from '@shared/dates';
import {
  cleanVehicle, defaultInsideLimit, ewayBill, ewayDraft, ewayFile, ewayLimits, ewayName, ewayNeed, ewayNumberProblem, ewayNumberText, ewayProblems, ewayReady, ewayText, ewayTransaction,
  ewayUnit, ewayValidTo, pinIn, pinProblem, transporterIdProblem, vehicleProblem, type EwayBill, type EwayDetails, type EwayDoc,
} from '@shared/eway';
import { buildPrintModel, documentHtml, LAYOUT_IDS, LAYOUTS, printableFromVoucher } from '@shared/print';
import type { DocLine, Voucher, VoucherInput } from '@shared/types';
import { AppError, Db } from '../src/main/db';
import { invoiceWorkbook } from '../src/main/export/xlsx';
import { migrate, SCHEMA_VERSION, schemaVersion } from '../src/main/schema';
import { listAudit } from '../src/main/services/audit';
import { dashboard } from '../src/main/services/dashboard';
import { clearEwayNumber, ewayDue, ewayFilePath, ewayView, makeEwayFile, saveEwayDetails, setEwayNumber, skipEway } from '../src/main/services/eway';
import { listParties, saveParty } from '../src/main/services/masters';
import { runReport } from '../src/main/services/reports';
import { getCompany, getPrefs, saveCompany, savePrefs } from '../src/main/services/settings';
import { cancelVoucher, getVoucher, listVouchers, removeVoucher, saveVoucher } from '../src/main/services/vouchers';
import schema from './eway-schema.json';
import { BUYER, OUTSIDER, SAMPLE, sampleBooks, SELLER } from './sample';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sps-eway-'));
after(() => fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
const ON = '2026-10-06';
const line = (p: Partial<DocLine> = {}): DocLine => ({
  itemId: null, ledgerId: null, name: '10 kVA Online UPS', details: '', kind: 'goods', hsn: '8504', qty: 1, unit: 'nos', rate: 86000, discountPct: 0, gstRate: 18, ...p,
});
const fails = (work: () => unknown, message: RegExp) => assert.throws(work, (e) => e instanceof AppError && message.test(e.message));
const books = () => sampleBooks(new Db(':memory:'));
const invoice75 = (db: Db) => getVoucher(db, listVouchers(db, { types: ['invoice'] }).find((v) => v.number === 'SPS/26-27/75')!.id);
const make = (db: Db, input: Partial<VoucherInput> = {}): Voucher => saveVoucher(db, { type: 'invoice', date: ON, partyId: listParties(db).find((p) => p.name === 'EXAMPLE BUYERS')!.id, lines: [line()], ...input });
const filled = (v: EwayDoc, db: Db, patch: Partial<EwayDetails> = {}): EwayDetails => ({ ...ewayDraft(v, getCompany(db)), vehicleNo: 'TN 10 AB 1234', ...patch });
const errors = (v: EwayDoc, db: Db, d: EwayDetails, on = ON) => ewayProblems(v, getCompany(db), d, on).filter((p) => p.level === 'error').map((p) => p.text);
const warnings = (v: EwayDoc, db: Db, d: EwayDetails, on = ON) => ewayProblems(v, getCompany(db), d, on).filter((p) => p.level === 'warn').map((p) => p.text);
const has = (list: string[], part: RegExp) => assert.ok(list.some((t) => part.test(t)), `${part} in\n${list.join('\n')}`);

/* ------------------------------ The government's schema ------------------------------ */

type Rule = { type?: string; maxLength?: number; minLength?: number; pattern?: string; enum?: unknown[]; minimum?: number; maximum?: number; multipleOf?: number; properties?: Record<string, Rule>; items?: Rule | Rule[]; required?: string[] };
/** Checks a value against the schema published on the portal. */
function check(value: unknown, rule: Rule, where: string): void {
  const t = rule.type;
  if (t === 'object' || rule.properties) {
    const o = value as Record<string, unknown>;
    for (const k of rule.required ?? []) assert.ok(k in o, `${where}.${k} is required`);
    for (const k of Object.keys(o)) assert.ok(rule.properties![k], `${where}.${k} is not in the schema`);
    for (const [k, r] of Object.entries(rule.properties!)) {
      assert.ok(k in o, `${where}.${k} is written, as the portal's own tool does`);
      check(o[k], r, `${where}.${k}`);
    }
    return;
  }
  if (t === 'array') {
    assert.ok(Array.isArray(value) && value.length > 0, where);
    const item = Array.isArray(rule.items) ? rule.items[0] : rule.items!;
    value.forEach((x, i) => check(x, item, `${where}[${i}]`));
    return;
  }
  if (t === 'string') {
    assert.equal(typeof value, 'string', where);
    const s = value as string;
    // "URP" stands for an unregistered person, although the schema's own pattern leaves it out.
    if (/\.toGstin$/.test(where) && s === 'URP') return;
    if (rule.maxLength !== undefined) assert.ok(s.length <= rule.maxLength, `${where} is too long: ${s}`);
    if (rule.minLength !== undefined) assert.ok(s.length >= rule.minLength, `${where} is too short: ${s}`);
    if (rule.pattern) assert.match(s, new RegExp(`^${rule.pattern}$`), where);
    if (rule.enum) assert.ok(rule.enum.includes(s), `${where}: ${s}`);
    // eslint-disable-next-line no-control-regex
    assert.match(s, /^[\x20-\x7e]*$/, `${where} has only plain characters`);
    return;
  }
  assert.equal(typeof value, 'number', where);
  const n = value as number;
  assert.ok(Number.isFinite(n), where);
  if (t === 'integer') assert.ok(Number.isInteger(n), where);
  // The schema lists these numbers in quotes.
  if (rule.enum) assert.ok(rule.enum.map(Number).includes(n), `${where}: ${n}`);
  if (rule.minimum !== undefined) assert.ok(n >= rule.minimum, where);
  if (rule.maximum !== undefined) assert.ok(n <= rule.maximum, where);
  if (rule.multipleOf !== undefined) assert.ok(Math.abs(n / rule.multipleOf - Math.round(n / rule.multipleOf)) < 1e-6, `${where}: ${n} has too many decimals`);
}
const conforms = (bill: EwayBill) => {
  check(JSON.parse(JSON.stringify(ewayFile([bill]))), schema as unknown as Rule, 'file');
  const b = bill as Record<string, number> & { itemList: Record<string, number>[] };
  const sum = b.totalValue + b.cgstValue + b.sgstValue + b.igstValue + b.cessValue + b.TotNonAdvolVal + b.OthValue;
  assert.ok(Math.abs(sum - b.totInvValue) < 0.005, `adds up: ${sum} and ${b.totInvValue}`);
  assert.ok(Math.abs(b.itemList.reduce((n, i) => n + i.taxableAmount, 0) - b.totalValue) < 0.005, 'items add up to the total');
};

/* ------------------------------ The file ------------------------------ */

test('the file for an invoice billed in Tamil Nadu and delivered in Puducherry, field by field', () => {
  const db = books();
  const v = invoice75(db);
  const d = filled(v, db, { distance: 160, transporterName: 'Example Roadways & Co.', transporterId: OUTSIDER, docNo: 'LR/12', docDate: '2026-10-06' });
  assert.deepEqual(errors(v, db, d), []);
  const bill = ewayBill(v, getCompany(db), d);
  assert.deepEqual(bill, {
    userGstin: SELLER, supplyType: 'O', subSupplyType: 1, subSupplyDesc: '', docType: 'INV', docNo: 'SPS/26-27/75', docDate: '06/10/2026', transType: 2,
    fromGstin: SELLER, fromTrdName: 'SAMPLE POWER SYSTEMS', fromAddr1: '1, Example Street, Guindy', fromAddr2: '', fromPlace: 'Chennai', fromPincode: 600032, fromStateCode: 33, actualFromStateCode: 33,
    // Who is billed decides the GSTIN, name, state and tax. Where the goods go decides the address.
    toGstin: BUYER, toTrdName: 'EXAMPLE BUYERS', toAddr1: 'Stores Department, 2, Example Road', toAddr2: '', toPlace: 'Puducherry', toPincode: 605001, toStateCode: 33, actualToStateCode: 34,
    totalValue: 90000, cgstValue: 8100, sgstValue: 8100, igstValue: 0, cessValue: 0, TotNonAdvolVal: 0, OthValue: 0, totInvValue: 106200,
    transMode: 1, transDistance: 160, transporterName: 'Example Roadways & Co.', transporterId: OUTSIDER, transDocNo: 'LR/12', transDocDate: '06/10/2026', vehicleNo: 'TN10AB1234', vehicleType: 'R',
    mainHsnCode: '8504',
    itemList: [{ itemNo: 1, productName: '6kVA/192V Online UPS', productDesc: '6kVA/192V Online UPS', hsnCode: '8504', quantity: 2, qtyUnit: 'NOS', taxableAmount: 90000, sgstRate: 9, cgstRate: 9, igstRate: 0, cessRate: 0, cessNonAdvol: 0 }],
  });
  conforms(bill);
  const file = ewayFile([bill]);
  assert.equal(file.version, '1.1.1026');
  // The same fields, in the same order, as the portal's own preparation tool writes them.
  assert.deepEqual(Object.keys(bill), ('userGstin supplyType subSupplyType subSupplyDesc docType docNo docDate transType fromGstin fromTrdName fromAddr1 fromAddr2 fromPlace fromPincode fromStateCode '
    + 'actualFromStateCode toGstin toTrdName toAddr1 toAddr2 toPlace toPincode toStateCode actualToStateCode totalValue cgstValue sgstValue igstValue cessValue TotNonAdvolVal OthValue totInvValue transMode '
    + 'transDistance transporterName transporterId transDocNo transDocDate vehicleNo vehicleType mainHsnCode itemList').split(' '));
});

test('other states, unregistered buyers, SEZ, export, bill of supply and round-off', () => {
  const db = books();
  const company = getCompany(db);
  const pune = saveParty(db, { name: 'Pune Firm', kind: 'customer', gstin: OUTSIDER, address: 'MG Road', city: 'Pune', pincode: '411001' });
  const inter = make(db, { partyId: pune.id, lines: [line({ rate: 86000.55 })] });
  const a = ewayBill(inter, company, filled(inter, db)) as Record<string, number | string>;
  conforms(a as unknown as EwayBill);
  // 86,000.55 + 18% = 1,01,480.65, rounded to 1,01,481.00.
  assert.deepEqual([a.transType, a.toStateCode, a.actualToStateCode, a.igstValue, a.cgstValue, a.OthValue, a.totInvValue], [1, 27, 27, 15480.1, 0, 0.35, 101481]);

  const walkin = saveParty(db, { name: 'Consumer', kind: 'customer', stateCode: '33', address: '5, Lake Road', city: 'Salem', pincode: '636001' });
  const b = make(db, { partyId: walkin.id });
  const bill = ewayBill(b, company, filled(b, db)) as Record<string, unknown>;
  conforms(bill as EwayBill);
  assert.deepEqual([bill.toGstin, bill.toStateCode, bill.transType], ['URP', 33, 1]);

  const sez = saveParty(db, { name: 'SEZ Unit', kind: 'customer', gstin: BUYER, regType: 'sez', address: 'Plot 4, MEPZ', city: 'Chennai', pincode: '600045' });
  const s = make(db, { partyId: sez.id, supplyType: 'sez_wp' });
  assert.deepEqual(errors(s, db, filled(s, db)), []);
  has(warnings(s, db, filled(s, db)), /supply to an SEZ/);
  const sb = ewayBill(s, company, filled(s, db)) as Record<string, unknown>;
  conforms(sb as EwayBill);
  // The portal wants "Other Country" as the billed state, and the real state as the delivery state.
  assert.deepEqual([sb.subSupplyType, sb.toGstin, sb.toStateCode, sb.actualToStateCode, sb.transType, sb.igstValue], [3, BUYER, 99, 33, 2, 15480]);

  const abroad = saveParty(db, { name: 'Colombo Buyer', kind: 'customer', regType: 'overseas', address: 'Colombo' });
  const e = make(db, { partyId: abroad.id, supplyType: 'exp_wop' });
  const port = filled(e, db, { to: { address: 'Chennai Port', place: 'Chennai', pincode: '600001', stateCode: '33' } });
  assert.deepEqual(errors(e, db, port), []);
  const eb = ewayBill(e, company, port) as Record<string, unknown>;
  conforms(eb as EwayBill);
  assert.deepEqual([eb.subSupplyType, eb.toGstin, eb.toStateCode, eb.actualToStateCode, eb.igstValue, eb.totInvValue], [3, 'URP', 99, 33, 0, 86000]);
  has(errors(e, db, filled(e, db)), /Port, airport or border post: (enter|choose)/);

  const exempt = make(db, { lines: [line({ gstRate: 0, rate: 70000 })] });
  const x = ewayBill(exempt, company, filled(exempt, db)) as Record<string, unknown>;
  conforms(x as EwayBill);
  assert.equal(x.docType, 'BIL');

  // A discount typed as its own line goes into "other value", because the portal takes no negative items.
  const less = make(db, { lines: [line(), line({ name: 'Festival discount', rate: -1000 })] });
  const lb = ewayBill(less, company, filled(less, db)) as Record<string, unknown>;
  conforms(lb as EwayBill);
  assert.deepEqual([(lb.itemList as unknown[]).length, lb.totalValue, lb.OthValue, lb.totInvValue], [1, 86000, -1000, 100300]);

  // Two identical lines are told apart, or the portal would count them once.
  const twins = make(db, { lines: [line(), line(), line({ details: 'Serial 12\nSerial 13' })] });
  const tb = ewayBill(twins, company, filled(twins, db)) as unknown as { itemList: { productDesc: string }[] };
  conforms(tb as unknown as EwayBill);
  assert.deepEqual(tb.itemList.map((i) => i.productDesc), ['10 kVA Online UPS', '10 kVA Online UPS - 2', 'Serial 12']);
});

test('delivery challans: the reason for moving, no tax, and your own GSTIN where the portal asks for it', () => {
  const db = books();
  const company = getCompany(db);
  const v = make(db, { type: 'challan' });
  has(errors(v, db, filled(v, db)), /Say why the goods are moving/);
  const d = filled(v, db, { reasonNote: 'Standby unit (repair)' });
  assert.deepEqual(errors(v, db, d), []);
  const b = ewayBill(v, company, d) as Record<string, unknown>;
  conforms(b as EwayBill);
  assert.deepEqual([b.docType, b.subSupplyType, b.subSupplyDesc, b.cgstValue, b.sgstValue, b.totalValue, b.totInvValue], ['CHL', 8, 'Standby unit repair', 0, 0, 86000, 86000]);
  assert.deepEqual((b.itemList as Record<string, number>[]).map((i) => [i.cgstRate, i.sgstRate, i.igstRate]), [[0, 0, 0]]);
  const own = ewayBill(v, company, filled(v, db, { reason: 12 })) as Record<string, unknown>;
  conforms(own as EwayBill);
  assert.deepEqual([own.subSupplyType, own.toGstin, own.toTrdName, own.toStateCode], [12, SELLER, 'SAMPLE POWER SYSTEMS', 33]);
  const q = saveVoucher(db, { type: 'quotation', date: ON, partyId: v.partyId, lines: [line()] });
  fails(() => ewayView(db, q.id), /invoices and delivery challans/);
});

test('goods that leave from somewhere else, and every way of sending them', () => {
  const db = books();
  const company = getCompany(db);
  const v = make(db);
  const shipped = invoice75(db);
  const from = { address: 'Godown 4, Ambattur Estate', place: 'Chennai', pincode: '600058', stateCode: '33' };
  assert.deepEqual([
    ewayTransaction(v, company, filled(v, db)), ewayTransaction(shipped, company, filled(shipped, db)),
    ewayTransaction(v, company, filled(v, db, { otherFrom: true, from })), ewayTransaction(shipped, company, filled(shipped, db, { otherFrom: true, from })),
  ], [1, 2, 3, 4]);
  const other = ewayBill(v, company, filled(v, db, { otherFrom: true, from: { ...from, place: 'Bengaluru', pincode: '560058', stateCode: '29' } })) as Record<string, unknown>;
  conforms(other as EwayBill);
  assert.deepEqual([other.fromStateCode, other.actualFromStateCode, other.fromPincode], [33, 29, 560058]);
  // Sent to another state although billed here, without a separate delivery address on the invoice.
  assert.equal(ewayTransaction(v, company, filled(v, db, { to: { address: 'Site office', place: 'Puducherry', pincode: '605001', stateCode: '34' } })), 2);

  const sent = (patch: Partial<EwayDetails>) => {
    const d = filled(v, db, patch);
    const b = ewayBill(v, company, d) as Record<string, unknown>;
    conforms(b as EwayBill);
    return [errors(v, db, d), b.transMode, b.vehicleNo, b.vehicleType, b.transDocNo, b.transDocDate];
  };
  const doc = { docNo: 'p sbc 1234', docDate: '2026-10-06' as const };
  assert.deepEqual(sent({}), [[], 1, 'TN10AB1234', 'R', '', '']);
  assert.deepEqual(sent({ vehicleType: 'O' }), [[], 1, 'TN10AB1234', 'O', '', '']);
  assert.deepEqual(sent({ mode: 2, ...doc }), [[], 2, '', 'R', 'PSBC1234', '06/10/2026']);
  assert.deepEqual(sent({ mode: 3, ...doc }), [[], 3, '', 'R', 'PSBC1234', '06/10/2026']);
  assert.deepEqual(sent({ mode: 4, vehicleNo: '', ...doc }), [[], 4, '', 'O', 'PSBC1234', '06/10/2026']);
  assert.deepEqual(sent({ mode: 6, ...doc }), [[], 6, '', 'R', 'PSBC1234', '06/10/2026']);
  // The transporter will enter the vehicle: the portal makes a Part-A slip.
  assert.deepEqual(sent({ vehicleNo: '', transporterId: OUTSIDER }), [[], 1, '', 'R', '', '']);
});

/* ------------------------------ Checks ------------------------------ */

test('every reason the portal would refuse it is explained first', () => {
  const db = books();
  const v = make(db);
  const ok = filled(v, db);
  assert.deepEqual(errors(v, db, ok), []);
  assert.ok(ewayReady(ewayProblems(v, getCompany(db), ok, ON)));
  const bad = (patch: Partial<EwayDetails>, part: RegExp) => has(errors(v, db, { ...ok, ...patch }), part);
  const badDoc = (patch: Partial<Voucher>, part: RegExp, on = ON) => has(errors({ ...v, ...patch }, db, ok, on), part);

  bad({ vehicleNo: '' }, /vehicle number, or the transporter's ID/);
  bad({ vehicleNo: 'TN 10 1' }, /not a vehicle number the portal accepts/);
  bad({ transporterId: '33AAAP' }, /15 characters. This one has 6/);
  bad({ transporterId: 'ABCDEFGHIJKLMNO' }, /not a transporter's GSTIN/);
  bad({ docNo: 'LR1' }, /Enter the LR date/);
  bad({ docNo: 'LR1', docDate: '2026-10-05' }, /cannot be before the invoice \(06-10-2026\)/);
  bad({ docNo: 'LR1234567890123456', docDate: ON }, /up to 15 characters/);
  bad({ distance: 4001 }, /up to 4000 km/);
  bad({ distance: -5 }, /up to 4000 km/);
  bad({ to: { ...ok.to, pincode: ok.from.pincode }, distance: 0 }, /Both PIN codes are the same/);
  bad({ to: { ...ok.to, pincode: ok.from.pincode }, distance: 120 }, /Both PIN codes are the same/);
  assert.deepEqual(errors(v, db, { ...ok, to: { ...ok.to, pincode: ok.from.pincode }, distance: 12 }), []);
  bad({ to: { ...ok.to, pincode: '' } }, /Goods go to: enter the PIN code/);
  bad({ to: { ...ok.to, pincode: '6360' } }, /"6360" is not a PIN code/);
  bad({ to: { ...ok.to, place: '' } }, /Goods go to: enter the city/);
  bad({ to: { ...ok.to, address: ' \n ' } }, /Goods go to: enter the address/);
  bad({ to: { ...ok.to, stateCode: '' } }, /Goods go to: choose the state/);
  bad({ from: { ...ok.from, pincode: '' } }, /Your address: enter the PIN code/);
  bad({ otherFrom: true, from: { address: '', place: '', pincode: '', stateCode: '' } }, /Goods leave from: enter the address/);
  bad({ mode: 2 }, /Enter the RR number/);
  bad({ mode: 3 }, /Enter the airway bill number/);
  bad({ mode: 2, docNo: '12345', docDate: ON }, /must start with P \(parcel\)/);
  bad({ mode: 4, vehicleNo: '' }, /vehicle number or the bill of lading number/);
  bad({ mode: 9 as never }, /Choose how the goods travel/);
  has(warnings(v, db, { ...ok, to: { ...ok.to, pincode: '411001' } }), /does not look like one in Tamil Nadu/);

  badDoc({ status: 'cancelled' }, /is cancelled/);
  badDoc({ type: 'quotation' }, /cannot be made from a quotation/);
  badDoc({ number: 'SPS/26-27/INV/000075' }, /does not accept the number/);
  badDoc({}, /is dated 06-10-2026. The portal accepts it from that day on/, '2026-10-05');
  badDoc({}, /181 days old/, addDays(ON, 181));
  assert.deepEqual(errors(v, db, ok, addDays(ON, 180)), []);
  const l = v.lines[0];
  badDoc({ lines: [{ ...l, hsn: '' }] }, /Item 1 \(10 kVA Online UPS\): add its HSN code/);
  badDoc({ lines: [{ ...l, hsn: '85044' }] }, /4, 6 or 8 digits/);
  badDoc({ lines: [{ ...l, hsn: '998719', kind: 'service' }] }, /no goods on it/);
  badDoc({ lines: [l, { ...l, hsn: '', kind: 'service', name: 'Installation' }] }, /Item 2 \(Installation\): add its SAC code/);
  badDoc({ lines: [{ ...l, gstRate: 7.5 }] }, /does not accept a GST rate of 7.5%/);
  badDoc({ lines: Array.from({ length: 251 }, () => l) }, /up to 250 items/);
  badDoc({ lines: [{ ...l, name: 'யூபிஎஸ்' }] }, /needs a name in English letters/);
  has(warnings({ ...v, lines: [{ ...l, gstRate: 40 }] }, db, ok), /40% is not in the portal's published list/);
  badDoc({ billTo: { ...v.billTo!, name: '' } }, /customer's name is missing/);
  badDoc({ billTo: { ...v.billTo!, gstin: SELLER } }, /same GSTIN as your own company/);
  badDoc({ billTo: { ...v.billTo!, gstin: BUYER.replace(/.$/, '9') } }, /GSTIN has a typing mistake/);
  badDoc({ billTo: { ...v.billTo!, gstin: '', stateCode: '' } }, /customer's state is missing/);
  badDoc({ taxMode: 'inter' }, /charges IGST, but the customer is billed in your own state/);
  badDoc({ billTo: { ...v.billTo!, gstin: OUTSIDER } }, /charges CGST and SGST, but the customer is billed in Maharashtra/);

  saveCompany(db, { gstin: '' });
  has(errors(v, db, ok), /Your GSTIN is missing/);
});

test('when one is needed', () => {
  const limits = { inside: 1_00_000_00, outside: 50_000_00 };
  const need = (p: Partial<Parameters<typeof ewayNeed>[0]>) => ewayNeed({ goods: 92_040_00, exempt: 0, fromState: '33', toState: '34', supplyType: 'regular', limits, ...p });
  assert.equal(need({}).text, 'Goods worth ₹92,040 are going to Puducherry. Above ₹50,000, they need an e-Way bill before they leave.');
  assert.equal(need({ toState: '33' }).text, 'Goods worth ₹92,040 are moving inside Tamil Nadu. Up to ₹1,00,000, an e-Way bill is usually not needed.');
  // Exactly at the limit is not above it.
  assert.deepEqual([need({ goods: 50_000_00 }).needed, need({ goods: 50_000_01 }).needed], [false, true]);
  assert.deepEqual([need({ toState: '33', goods: 1_00_000_00 }).needed, need({ toState: '33', goods: 1_00_000_01 }).needed], [false, true]);
  // A supply to an SEZ in the same state counts as going to another state.
  assert.deepEqual([need({ toState: '33', supplyType: 'sez_wop' }).needed, /going to an SEZ/.test(need({ toState: '33', supplyType: 'sez_wop' }).text)], [true, true]);
  assert.match(need({ supplyType: 'exp_wp', toState: '33' }).text, /leaving India/);
  assert.match(need({ goods: 0 }).text, /only services/);
  assert.match(need({ goods: 0, exempt: 100 }).text, /0% GST/);
  assert.deepEqual([defaultInsideLimit('33'), defaultInsideLimit('29')], [1_00_000_00, 50_000_00]);
  assert.deepEqual(ewayLimits({ ewayInside: 0, ewayOutside: 0 }, '33'), limits);
  assert.deepEqual(ewayLimits({ ewayInside: 75_000_00, ewayOutside: 40_000_00 }, '33'), { inside: 75_000_00, outside: 40_000_00 });
});

test('PIN codes, places, names, units, vehicles and numbers are read the way people type them', () => {
  const cases: [string, string, string][] = [
    ['12, Main Road\nOLD TOWN,SALEM-636001', '636001', 'SALEM'], ['Some Hospital\nKaraikal - 609602', '609602', 'Karaikal'], ['Chennai 600 032', '600032', 'Chennai'],
    ['Plot 2\nPIN: 600119', '600119', ''], ['Guindy, Chennai, Tamil Nadu - 600032.', '600032', 'Tamil Nadu'], ['KARAIKAL\nPin Code 609602\nPh 98000 00000', '609602', ''],
  ];
  for (const [text, pin, place] of cases) assert.deepEqual(pinIn(text), { pincode: pin, place }, text);
  for (const none of ['', 'Ph: 98000 00000', 'GST 33AAAPA0000A1ZE', 'Door 12345', '044-24681012']) assert.equal(pinIn(none), null, none);
  assert.equal(pinProblem('605001', '33'), null); // both Tamil Nadu and Puducherry use 605
  assert.equal(pinProblem('605001', '34'), null);
  assert.equal(pinProblem('560001', '33')?.level, 'warn');
  for (const bad of ['', '0605001', '60500', '005001']) assert.equal(pinProblem(bad, '33')?.level, 'error', bad);

  assert.equal(ewayName('A & B Traders (P) Ltd., "Salem"'), 'A and B Traders P Ltd. Salem');
  assert.equal(ewayText('Flat #4, 2nd floor;\n“Sri Niwas”, M.G. Road – Café'), 'Flat #4, 2nd floor, Sri Niwas, M.G. Road - Cafe');
  assert.equal(ewayText('12 V 42 Ah Battery (SMF) + Cable ₹'), '12 V 42 Ah Battery SMF Cable');
  assert.equal(ewayText('x'.repeat(300)).length, 100);
  assert.deepEqual(['nos', 'Nos.', 'pcs', 'set', 'pair', 'kg', 'mtr', 'ltr', 'lot', 'job', 'SQF', 'month'].map((u) => ewayUnit(u, '8504')), ['NOS', 'NOS', 'PCS', 'SET', 'PRS', 'KGS', 'MTR', 'LTR', 'OTH', 'OTH', 'SQF', 'OTH']);
  assert.equal(ewayUnit('visit', '998719'), 'OTH');
  for (const good of ['TN 10 AB 1234', 'tn-10-ab-1234', 'KA12A1234', 'KA121234', 'KAR1234', 'KA123A1234', 'DL01ABC1234', 'DF12ABC', 'TM1234567', 'BP12345678', '']) assert.equal(vehicleProblem(good), null, good);
  for (const bad of ['TN', '1234', 'TN10AB12345', '22BH1234AA', 'TM12']) assert.match(vehicleProblem(bad)!, /not a vehicle number/, bad);
  assert.equal(cleanVehicle('tn 10-ab.1234'), 'TN10AB1234');
  for (const good of [OUTSIDER, '88AAAPA0000A1ZE', '33AAAP00000A1ZE']) assert.equal(transporterIdProblem(good), null, good);

  assert.equal(ewayNumberText('123456789012'), '1234 5678 9012');
  assert.equal(ewayNumberText('12345678901234'), '1234 5678 9012 34');
  assert.deepEqual(['1234 5678 9012', '12345678901234'].map(ewayNumberProblem), [null, null]);
  for (const bad of ['', '12345', '1234567890123', '123456789012345']) assert.match(ewayNumberProblem(bad)!, /12 digits \(14 from 1 January 2027\)/, bad);
  const km = (distance: number, vehicleType: 'R' | 'O' = 'R') => ewayValidTo('2026-11-30', { distance, vehicleType, mode: 1 });
  assert.deepEqual([km(1), km(200), km(201), km(310), km(0), km(45, 'O')], ['2026-12-01', '2026-12-01', '2026-12-02', '2026-12-02', '', '2026-12-03']);
});

test('random invoices always give a file that follows the schema and adds up', () => {
  const db = books();
  const company = getCompany(db);
  let seed = 4321;
  const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const parties = [BUYER, OUTSIDER, ''].map((gstin, i) => saveParty(db, { name: `Party & Sons (${i})`, kind: 'customer', gstin, stateCode: gstin ? undefined : '33', address: 'No. 7; "East" Street\nNear Temple', city: i === 1 ? 'Pune' : 'Salem', pincode: i === 1 ? '411001' : '636001' }));
  let files = 0;
  for (let i = 0; i < 120; i++) {
    const lines = Array.from({ length: 1 + rnd(6) }, (_, k) => line({ name: `Item ${k} – ${'é'.repeat(rnd(3))}`, hsn: ['8504', '850440', '85078000', '8507'][rnd(4)], qty: (1 + rnd(5000)) / 1000, rate: rnd(90000) + rnd(10000) / 10000, gstRate: [18, 5, 12, 28, 0][rnd(5)], discountPct: rnd(3) ? 0 : rnd(40), unit: ['nos', 'set', 'kg', 'whatever'][rnd(4)] }));
    const v = make(db, { partyId: parties[rnd(3)].id, lines: [...lines, line({ name: 'Installation', hsn: '995461', kind: 'service', rate: 500 })], docDiscount: rnd(4) ? 0 : 5000, roundOff: !!rnd(2) });
    const d = filled(v, db, { distance: rnd(900) + 1 });
    assert.deepEqual(errors(v, db, d), [], JSON.stringify(v.lines.map((l) => [l.name, l.gstRate])));
    conforms(ewayBill(v, company, d));
    files++;
  }
  assert.equal(files, 120);
});

/* ------------------------------ In the books ------------------------------ */

test('the form is filled in from the invoice, and remembers the last trip to the same place', () => {
  const db = books();
  const first = invoice75(db);
  const view = ewayView(db, first.id, ON);
  assert.deepEqual([view.need.needed, view.state, view.record.details, view.stale], [true, 'due', null, false]);
  assert.deepEqual([view.details.from, view.details.to], [
    { address: SAMPLE.address, place: 'Chennai', pincode: '600032', stateCode: '33' }, { address: 'Stores Department\n2, Example Road', place: 'Puducherry', pincode: '605001', stateCode: '34' },
  ]);
  saveEwayDetails(db, first.id, { ...view.details, distance: 162, vehicleNo: 'tn 10 ab 1234', transporterName: ' Example  Roadways ', transporterId: OUTSIDER.toLowerCase(), to: { ...view.details.to, place: 'Pondy', pincode: '605 004' } });
  const saved = ewayView(db, first.id, ON);
  assert.deepEqual([saved.details.vehicleNo, saved.details.transporterName, saved.details.transporterId, saved.details.to.pincode], ['TN10AB1234', 'Example Roadways', OUTSIDER, '605004']);
  // The next invoice to the same place starts from there. The vehicle is only offered, never assumed.
  const again = make(db, { shipTo: first.shipTo });
  const next = ewayView(db, again.id, ON);
  assert.deepEqual([next.details.distance, next.details.to.place, next.details.to.pincode, next.details.transporterName, next.details.vehicleNo], [162, 'Pondy', '605004', 'Example Roadways', '']);
  assert.deepEqual([next.vehicles, next.transporters], [['TN10AB1234'], [{ name: 'Example Roadways', id: OUTSIDER }]]);
  // Another place keeps the transporter but not the distance.
  const elsewhere = ewayView(db, make(db).id, ON);
  assert.deepEqual([elsewhere.details.distance, elsewhere.details.to.place, elsewhere.details.transporterName], [0, 'Salem', 'Example Roadways']);
  // A PIN code added later, to the customer or the company, reaches a form that was saved without it.
  const late = saveParty(db, { name: 'Late PIN', kind: 'customer', stateCode: '33', address: '4, Hill Road', city: 'Erode' });
  const lv = make(db, { partyId: late.id });
  saveEwayDetails(db, lv.id, filled(lv, db));
  has(errors(lv, db, ewayView(db, lv.id, ON).details), /Goods go to: enter the PIN code/);
  saveVoucher(db, { ...lv, billTo: { ...lv.billTo!, pincode: '638001' } } as unknown as VoucherInput);
  assert.deepEqual([ewayView(db, lv.id, ON).details.to.pincode, makeEwayFile(db, temp, [lv.id], ON).made.length, getVoucher(db, lv.id).eway!.details!.to.pincode], ['638001', 1, '638001']);
  // A PIN code typed inside the address is found.
  const p = saveParty(db, { name: 'Typed Address', kind: 'customer', stateCode: '33', address: '9, North Street\nOLD TOWN,SALEM-636001' });
  assert.deepEqual(ewayView(db, make(db, { partyId: p.id }).id, ON).details.to, { address: '9, North Street\nOLD TOWN,SALEM-636001', place: 'SALEM', pincode: '636001', stateCode: '33' });
});

test('one file for several documents, with a safe name that is never overwritten', () => {
  const db = books();
  const a = invoice75(db);
  const b = make(db);
  const c = make(db, { lines: [line({ name: 'AMC', hsn: '998719', kind: 'service' })] });
  for (const v of [a, b]) saveEwayDetails(db, v.id, filled(v, db, { distance: 100 }));
  const r = makeEwayFile(db, temp, [a.id, b.id, c.id, a.id], ON);
  assert.deepEqual(r.made.map((m) => m.number), ['SPS/26-27/75', 'SPS/26-27/76']);
  assert.deepEqual([r.failed.length, r.failed[0].number, /no goods/.test(r.failed[0].problems[0])], [1, 'SPS/26-27/77', true]);
  assert.match(r.file, /FY 2026-27[\\/]e-Way bills[\\/]EWB_2-documents_06-10-2026\.json$/);
  const data = JSON.parse(fs.readFileSync(r.file, 'utf8'));
  check(data, schema as unknown as Rule, 'file');
  assert.deepEqual([data.version, data.billLists.length], ['1.1.1026', 2]);
  const one = makeEwayFile(db, temp, [a.id], ON);
  assert.match(one.file, /EWB_SPS-26-27-75_06-10-2026\.json$/);
  assert.match(makeEwayFile(db, temp, [a.id], ON).file, /EWB_SPS-26-27-75_06-10-2026_2\.json$/);
  assert.match(path.basename(one.file), /^[A-Za-z0-9_.-]+$/);
  assert.equal(ewayView(db, a.id, ON).state, 'file');
  assert.match(ewayFilePath(db, a.id), /_2\.json$/);
  fs.rmSync(ewayFilePath(db, a.id));
  fails(() => ewayFilePath(db, a.id), /no longer there/);
  // Nothing ready: no file at all.
  assert.deepEqual([makeEwayFile(db, temp, [c.id], ON).file, makeEwayFile(db, temp, [], ON).file], ['', '']);
  // The file that was made no longer fits once the invoice changes.
  assert.equal(ewayView(db, b.id, ON).stale, false);
  saveVoucher(db, { ...b, lines: [line({ qty: 2 })] } as unknown as VoucherInput);
  assert.equal(ewayView(db, b.id, ON).stale, true);
});

test('the number from the portal: checked, kept, printed, and can be taken back', () => {
  const db = books();
  const v = invoice75(db);
  const on = '2026-10-10';
  const set = (number: string, madeOn = '2026-10-07', validTo = '2026-10-08') => setEwayNumber(db, v.id, { number, madeOn, validTo }, on);
  fails(() => set('12345'), /12 digits \(14 from 1 January 2027\)/);
  fails(() => set('123456789012', ''), /date the portal made it/);
  fails(() => set('123456789012', '2026-10-05'), /cannot be made before the invoice \(06-10-2026\)/);
  fails(() => set('123456789012', '2026-10-11'), /in the future/);
  fails(() => set('123456789012', '2026-10-07', '2026-10-06'), /cannot end before/);
  assert.equal(set('1234 5678 9012').record.number, '123456789012');
  assert.deepEqual(['2026-10-08', '2026-10-09'].map((day) => ewayView(db, v.id, day).state), ['done', 'ended']);
  const other = make(db);
  fails(() => setEwayNumber(db, other.id, { number: '123456789012', madeOn: ON, validTo: '' }, on), /already entered for invoice SPS\/26-27\/75/);
  assert.equal(setEwayNumber(db, other.id, { number: '12345678901234', madeOn: ON, validTo: '' }, on).state, 'done');
  has(makeEwayFile(db, temp, [v.id], on).failed[0].problems, /already has e-Way bill 1234 5678 9012/);
  fails(() => skipEway(db, v.id, 'no'), /already has an e-Way bill/);

  // It fills the box on the printed invoice, or adds one.
  const printed = (id: number, patch = {}) => buildPrintModel({ company: getCompany(db), prefs: getPrefs(db), bank: null, template: { layout: 'classic', config: LAYOUTS.classic.config }, doc: { ...printableFromVoucher(getVoucher(db, id)), ...patch } })
    .refs.filter((r) => /way|vehicle/i.test(r.label));
  assert.deepEqual(printed(v.id), [{ label: 'e-Way Bill No.', value: '1234 5678 9012' }]);
  assert.deepEqual(printed(v.id, { refs: [{ id: 'ewayBill', label: 'E-way no', value: '' }, { id: 'vehicleNo', label: 'Vehicle', value: 'Own van' }] }), [{ label: 'E-way no', value: '1234 5678 9012' }, { label: 'Vehicle', value: 'Own van' }]);
  assert.deepEqual(printed(make(db).id), []);
  for (const layout of LAYOUT_IDS) {
    const src = { company: getCompany(db), prefs: getPrefs(db), bank: null, template: { layout, config: LAYOUTS[layout].config }, doc: printableFromVoucher(getVoucher(db, v.id)) };
    assert.match(documentHtml(src), /e-Way Bill No\.[\s\S]{0,80}1234 5678 9012/, layout);
    const ws = invoiceWorkbook(buildPrintModel(src), layout, 100).worksheets[0];
    const texts: string[] = [];
    ws.eachRow((row) => row.eachCell((c) => { texts.push(c.text); }));
    assert.ok(texts.some((t) => t.includes('1234 5678 9012')), `${layout} in Excel`);
  }

  // Cancelled on the portal: cleared here, so a new one can be made. The edit log keeps both.
  assert.deepEqual([clearEwayNumber(db, v.id).record.number, ewayView(db, v.id, ON).state], ['', 'due']);
  assert.deepEqual(printed(v.id), []);
  const log = listAudit(db, { entity: 'voucher', entityId: v.id }).flatMap((a) => a.changes.map((c) => `${c.field}: ${c.before} > ${c.after}`));
  has(log, /e-Way bill no\.: {2}> 123456789012/);
  has(log, /e-Way bill no\.: 123456789012 > $/);
  assert.equal(setEwayNumber(db, v.id, { number: '123456789012', madeOn: '2026-10-08', validTo: '' }, on).record.number, '123456789012');

  // Cancelling or deleting the invoice.
  cancelVoucher(db, v.id, 'test');
  assert.equal(getVoucher(db, v.id).eway?.number, '123456789012');
  removeVoucher(db, other.id);
  assert.equal(db.value('SELECT COUNT(*) FROM ewayBills WHERE voucherId = ?', other.id), 0);
});

test('reminders and the report show what still has to be done', () => {
  const db = books();
  const on = '2026-10-10';
  const names = () => ewayDue(db, on).map((d) => d.number);
  const a = invoice75(db);
  const inside = make(db, { date: '2026-10-08', lines: [line({ rate: 80000 })] }); // 94,400 inside the state
  const big = make(db, { date: '2026-10-09', lines: [line({ qty: 2 })] }); // 2,02,960 inside the state
  const old = make(db, { date: '2026-09-01', lines: [line({ qty: 3 })] });
  make(db, { date: '2026-10-09', lines: [line({ name: 'AMC', hsn: '998719', kind: 'service', rate: 900000 })] });
  assert.deepEqual(names(), [a.number, big.number]);
  assert.deepEqual(dashboard(db, '2026-27', null, on).ewayDue.map((d) => d.value), [10620000, 20296000]);
  assert.deepEqual(dashboard(db, '2025-26', null, on).ewayDue, []);

  skipEway(db, big.id, 'Customer collected it');
  assert.deepEqual(names(), [a.number]);
  skipEway(db, big.id, '');
  assert.deepEqual(names(), [a.number, big.number]);
  saveEwayDetails(db, a.id, filled(a, db));
  makeEwayFile(db, temp, [a.id], on);
  assert.deepEqual(ewayDue(db, on).map((d) => d.state), ['file', 'due'], 'a file that was not uploaded is still to do');
  setEwayNumber(db, a.id, { number: '111122223333', madeOn: on, validTo: '2026-10-11' }, on);
  assert.deepEqual(names(), [big.number]);
  savePrefs(db, { ewayInside: 90_000_00 });
  assert.deepEqual(names(), [inside.number, big.number], 'a lower limit finds more');
  savePrefs(db, { ewayInside: 0, ewayRemind: false });
  assert.deepEqual(names(), []);
  savePrefs(db, { ewayRemind: true });
  fails(() => savePrefs(db, { ewayOutside: -1 }), /limit in rupees/);

  const r = runReport(db, 'eway-bills', { from: '2026-04-01', to: '2027-03-31' }).sections[0];
  const row = (n: string) => r.rows.find((x) => x.cells.number === n)?.cells;
  assert.deepEqual([row(a.number)?.status, row(a.number)?.eway, row(a.number)?.to, row(a.number)?.vehicle], ['Done', '1111 2222 3333', 'Puducherry', 'TN10AB1234']);
  assert.deepEqual([row(big.number)?.status, row(old.number)?.status, row(inside.number)], ['To do', 'To do', undefined]);
  assert.deepEqual(r.figures!.map((f) => f.plain), ['2', '1', '0']);
  assert.match(r.notes![0], /₹50,000 to other states, or more than ₹1,00,000 inside Tamil Nadu/);

  // An invoice made from a challan that already has an e-Way bill needs no second one.
  const challan = make(db, { type: 'challan', date: '2026-10-09', lines: [line({ qty: 2 })] });
  const bill = make(db, { date: '2026-10-09', sourceId: challan.id, lines: [line({ qty: 2 })] });
  assert.deepEqual(names(), [big.number, challan.number], 'an invoice and its challan are one load');
  setEwayNumber(db, challan.id, { number: '444455556666', madeOn: on, validTo: '' }, on);
  assert.deepEqual(names(), [big.number]);
  const moved = ewayView(db, bill.id, on);
  assert.deepEqual([moved.state, moved.moved?.number, moved.moved?.eway], ['none', challan.number, '444455556666']);
  saveCompany(db, { gstin: '' });
  assert.deepEqual(names(), [], 'without a GSTIN there is no portal to upload to');
});

test('books from the earlier version are upgraded without losing anything', () => {
  const file = path.join(temp, 'old.sqlite');
  const old = new Db(file);
  sampleBooks(old);
  // Back to how version 1.1 left them.
  old.exec('DROP TABLE ewayBills; PRAGMA user_version = 1');
  const before = JSON.stringify([old.all('SELECT * FROM vouchers'), old.all('SELECT * FROM voucherItems'), old.all('SELECT * FROM entries'), old.all('SELECT * FROM settings'), old.all('SELECT * FROM parties'), old.all('SELECT * FROM auditLog')]);
  old.close();
  const db = new Db(file);
  assert.equal(schemaVersion(db), 1);
  migrate(db);
  assert.equal(schemaVersion(db), SCHEMA_VERSION);
  assert.equal(JSON.stringify([db.all('SELECT * FROM vouchers'), db.all('SELECT * FROM voucherItems'), db.all('SELECT * FROM entries'), db.all('SELECT * FROM settings'), db.all('SELECT * FROM parties'), db.all('SELECT * FROM auditLog')]), before);
  assert.equal(db.integrityProblem(), null);
  const v = invoice75(db);
  assert.equal(v.eway, null);
  assert.equal(getPrefs(db).ewayRemind, true);
  assert.equal(setEwayNumber(db, v.id, { number: '123456789012', madeOn: v.date, validTo: '' }, today() > v.date ? today() : v.date).state, 'done');
  db.close();
});
