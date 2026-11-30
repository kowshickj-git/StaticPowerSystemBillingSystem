import { addDays, daysBetween, formatDate, isISODate, type ISODate } from './dates';
import { cleanGstin, gstinProblem, isExport, isZeroRated, stateFromGstin, stateName, uqcFor } from './gst';
import { inr0, toRupees, type Paise } from './money';
import { gstNumberProblem } from './numbering';
import type { AddressBlock, Company, Preferences, SavedLine, Voucher, VoucherType } from './types';
import { VOUCHERS } from './vouchers';

/**
 * e-Way bills: when one is needed, what has to be filled in, and the file the government
 * portal accepts under e-Waybill > Generate Bulk.
 *
 * The file follows "E-Waybill Attributes, JSON Schema & Sample JSON" and the JSON
 * Preparation Tool published on ewaybillgst.gov.in on 23-11-2026. If the portal publishes a
 * newer version, this is the only file that has to change.
 */
export const EWAY_FORMAT = '1.1.1026';
export const EWAY_PORTAL = 'https://ewaybillgst.gov.in/';
/** The documents that go with goods. */
export const EWAY_DOCS: VoucherType[] = ['invoice', 'challan'];
/** The portal refuses documents older than this. */
export const EWAY_MAX_AGE = 180;
const MAX_ITEMS = 250;
const MAX_KM = 4000;

export type EwayMode = 1 | 2 | 3 | 4 | 6;
export const EWAY_MODES: { value: EwayMode; label: string; document: string }[] = [
  { value: 1, label: 'Road', document: 'LR number' },
  { value: 2, label: 'Rail', document: 'RR number' },
  { value: 3, label: 'Air', document: 'airway bill number' },
  { value: 4, label: 'Ship', document: 'bill of lading number' },
  { value: 6, label: 'Metro rail', document: 'transport document number' },
];

/** Why goods move on a delivery challan. `self` means the portal wants your own GSTIN as the receiver too. */
export const EWAY_REASONS: { value: number; label: string; self?: boolean }[] = [
  { value: 8, label: 'Another reason' },
  { value: 4, label: 'Job work' },
  { value: 5, label: 'For own use', self: true },
  { value: 12, label: 'Exhibition or fair', self: true },
  { value: 10, label: 'Line sales', self: true },
  { value: 11, label: 'Buyer not known yet', self: true },
];
const SUPPLY = 1;
const EXPORT = 3;
const OTHERS = 8;

export interface EwayPlace { address: string; place: string; pincode: string; stateCode: string }

/** What the person fills in for one document. */
export interface EwayDetails {
  reason: number;
  reasonNote: string;
  /** The goods leave from somewhere other than the company's own address. */
  otherFrom: boolean;
  from: EwayPlace;
  to: EwayPlace;
  mode: EwayMode;
  /** Kilometres. 0 lets the portal work it out from the two PIN codes. */
  distance: number;
  vehicleNo: string;
  /** R = regular, O = over-dimensional cargo. */
  vehicleType: 'R' | 'O';
  transporterName: string;
  transporterId: string;
  docNo: string;
  docDate: ISODate | '';
}

/** Everything kept about the e-Way bill of one document. */
export interface EwayRecord {
  details: EwayDetails | null;
  /** When the file was last made, and what the document looked like then. */
  fileAt: string | null;
  file: string;
  stamp: string;
  /** From the portal. 12 digits until 31-12-2026, 14 digits after that. */
  number: string;
  madeOn: ISODate | null;
  validTo: ISODate | null;
  /** Why this document does not need one, when the person has said so. */
  skip: string;
}
export const EMPTY_EWAY: EwayRecord = { details: null, fileAt: null, file: '', stamp: '', number: '', madeOn: null, validTo: null, skip: '' };

export type EwayDoc = Pick<Voucher, 'type' | 'number' | 'date' | 'status' | 'billTo' | 'shipTo' | 'supplyType' | 'taxMode' | 'taxable' | 'cgst' | 'sgst' | 'igst' | 'total'>
  & { lines: Pick<SavedLine, 'name' | 'details' | 'kind' | 'hsn' | 'qty' | 'unit' | 'gstRate' | 'taxable' | 'cgst' | 'sgst' | 'igst'>[] };
export type EwaySeller = Pick<Company, 'name' | 'address' | 'city' | 'pincode' | 'stateCode' | 'gstin'>;

/* ------------------------------ Is one needed? ------------------------------ */

/** Inside a state, each state sets its own limit. Everywhere else it is 50,000. */
const STATE_LIMITS: Record<string, Paise> = { '33': 1_00_000_00 };
const GENERAL_LIMIT: Paise = 50_000_00;
export const defaultInsideLimit = (stateCode: string): Paise => STATE_LIMITS[stateCode] ?? GENERAL_LIMIT;
export const ewayLimits = (prefs: Pick<Preferences, 'ewayInside' | 'ewayOutside'>, stateCode: string): { inside: Paise; outside: Paise } =>
  ({ inside: prefs.ewayInside || defaultInsideLimit(stateCode), outside: prefs.ewayOutside || GENERAL_LIMIT });

export const isGoods = (l: { kind: string; hsn: string }): boolean => l.kind !== 'service' && !l.hsn.startsWith('99');

export interface EwayNeed { needed: boolean; value: Paise; limit: Paise; text: string }

/** Rule 138: goods, with their GST, worth more than the limit. Services and exempt goods are not counted. */
export function ewayNeed(x: {
  goods: Paise; exempt: Paise; fromState: string; toState: string; supplyType: Voucher['supplyType']; limits: { inside: Paise; outside: Paise };
}): EwayNeed {
  const outside = x.fromState !== x.toState || isZeroRated(x.supplyType);
  const limit = outside ? x.limits.outside : x.limits.inside;
  const where = isExport(x.supplyType) ? 'leaving India' : x.fromState !== x.toState ? `going to ${stateName(x.toState) || 'another state'}`
    : outside ? 'going to an SEZ' : `moving inside ${stateName(x.toState) || 'your state'}`;
  const value = x.goods;
  if (!value && !x.exempt) return { needed: false, value: 0, limit, text: 'There are only services on it, and services do not need an e-Way bill.' };
  if (!value) return { needed: false, value: 0, limit, text: 'The goods on it are at 0% GST. Exempt goods do not need an e-Way bill.' };
  return value > limit
    ? { needed: true, value, limit, text: `Goods worth ${inr0(value)} are ${where}. Above ${inr0(limit)}, they need an e-Way bill before they leave.` }
    : { needed: false, value, limit, text: `Goods worth ${inr0(value)} are ${where}. Up to ${inr0(limit)}, an e-Way bill is usually not needed.` };
}

/** The value of the goods with GST, and the value of goods at 0%. */
export function goodsValue(v: Pick<EwayDoc, 'lines'>): { goods: Paise; exempt: Paise } {
  let goods = 0;
  let exempt = 0;
  for (const l of v.lines.filter(isGoods)) {
    const value = l.taxable + l.cgst + l.sgst + l.igst;
    if (l.gstRate > 0) goods += value;
    else exempt += value;
  }
  return { goods, exempt };
}

const stateOf = (a: AddressBlock | null): string => (a ? stateFromGstin(a.gstin) || a.stateCode : '');
export const shipState = (v: Pick<EwayDoc, 'billTo' | 'shipTo'>): string => v.shipTo?.stateCode || stateOf(v.billTo);

export function needFor(v: EwayDoc, company: EwaySeller, prefs: Pick<Preferences, 'ewayInside' | 'ewayOutside'>, details: EwayDetails | null): EwayNeed {
  return ewayNeed({
    ...goodsValue(v), supplyType: v.supplyType, limits: ewayLimits(prefs, company.stateCode),
    fromState: details?.otherFrom ? details.from.stateCode : company.stateCode, toState: details?.to.stateCode || shipState(v) || company.stateCode,
  });
}

/* ------------------------------ Filling in what is already known ------------------------------ */

/** Finds the PIN code and place inside a typed address: "SALEM-636001", "Karaikal - 609602", "Chennai 600 032". */
export function pinIn(text: string): { pincode: string; place: string } | null {
  for (const line of text.split('\n').reverse()) {
    const hit = [...line.matchAll(/(?<!\d)([1-9]\d{2})\s?(\d{3})(?!\d)/g)].pop();
    if (!hit) continue;
    const before = line.slice(0, hit.index).replace(/\bpin\s*(code)?\b\.?/gi, ' ').replace(/[\s\-:.,()]+$/, '');
    const place = before.split(',').pop()!.replace(/^[\s\-.]+/, '').trim();
    return { pincode: hit[1] + hit[2], place: /[A-Za-z]{3}/.test(place) ? place : '' };
  }
  return null;
}

function placeFrom(a: Pick<AddressBlock, 'address' | 'city' | 'pincode' | 'stateCode'>): EwayPlace {
  const found = pinIn(`${a.address}\n${a.city}`);
  const pin = a.pincode.replace(/\D/g, '');
  return { address: a.address, place: a.city.replace(/[\s\-,]*\d{3}\s?\d{3}\s*$/, '').trim() || found?.place || '', pincode: pin || found?.pincode || '', stateCode: a.stateCode };
}

export const companyPlace = (c: EwaySeller): EwayPlace => placeFrom({ address: c.address, city: c.city, pincode: c.pincode, stateCode: stateFromGstin(c.gstin) || c.stateCode });

const sameText = (a: string, b: string): boolean => ewayText(a, 500).toLowerCase() === ewayText(b, 500).toLowerCase();
/** The goods go to someone, or somewhere, other than the Bill to party. */
export const shipsElsewhere = (v: Pick<EwayDoc, 'billTo' | 'shipTo'>): boolean =>
  !!v.shipTo && !!v.billTo && !(sameText(v.shipTo.name, v.billTo.name) && sameText(v.shipTo.address, v.billTo.address));

/** The first version of the form, from the document and (for the same destination) from last time. */
export function ewayDraft(v: EwayDoc, company: EwaySeller, last: EwayDetails | null = null): EwayDetails {
  const target = v.shipTo && (v.shipTo.address || v.shipTo.name) ? v.shipTo : v.billTo;
  const to = target ? placeFrom({ ...target, stateCode: stateOf(target) || stateOf(v.billTo) }) : { address: '', place: '', pincode: '', stateCode: '' };
  const again = last && sameText(last.to.address, to.address) ? last : null;
  return {
    reason: v.type === 'challan' ? OTHERS : SUPPLY, reasonNote: '',
    otherFrom: false, from: companyPlace(company),
    to: again ? { ...to, place: again.to.place, pincode: again.to.pincode, stateCode: again.to.stateCode } : to,
    mode: last?.mode ?? 1, distance: again?.distance ?? 0, vehicleNo: '', vehicleType: 'R',
    transporterName: last?.transporterName ?? '', transporterId: last?.transporterId ?? '', docNo: '', docDate: '',
  };
}

/* ------------------------------ The characters the portal accepts ------------------------------ */

const plain = (s: string): string => s.normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[‐-―]/g, '-').replace(/[‘’]/g, '');
const tidy = (s: string, max: number): string => s.replace(/\s+/g, ' ').replace(/\s+([,.])/g, '$1').replace(/,(?:\s*,)+/g, ',').replace(/^[\s,]+|[\s,]+$/g, '').slice(0, max).trim();
/** Names: letters, digits, spaces and - / . */
export const ewayName = (s: string, max = 100): string => tidy(plain(s).replace(/&/g, ' and ').replace(/[^A-Za-z0-9 \-/.]/g, ' '), max);
/** Addresses and items: also @ # , and & */
export const ewayText = (s: string, max = 100): string => tidy(plain(s).replace(/\r?\n/g, ', ').replace(/[^A-Za-z0-9 @#\-/,&.]/g, ' '), max);
export const cleanVehicle = (s: string): string => s.toUpperCase().replace(/[^A-Z0-9]/g, '');
export const cleanDocNo = (s: string): string => s.toUpperCase().replace(/[^A-Z0-9\-/]/g, '');
/** Keeps only digits, so a number copied with spaces works. */
export const cleanEwayNumber = (s: string): string => s.replace(/\D/g, '');
/** 1234 5678 9012, as the portal prints it. */
export const ewayNumberText = (n: string): string => n.replace(/(\d{4})(?=\d)/g, '$1 ');

/** Two address lines of at most 120 characters, cut between words. */
function addressLines(text: string): [string, string] {
  const full = ewayText(text, 400);
  if (full.length <= 120) return [full, ''];
  const at = Math.max(full.lastIndexOf(',', 119), full.lastIndexOf(' ', 120));
  const cut = at > 40 ? at : 120;
  return [tidy(full.slice(0, cut), 120), tidy(full.slice(cut), 120)];
}

/** The units in the portal's master list. */
const UNITS = new Set(('BAG BAL BDL BKL BOU BOX BTL BUN CAN CBM CCM CMS CTN DOZ DRM GGK GMS GRS GYD KGS KLR KME LTR MLT MTR MTS NOS OTH PAC PCS PRS QTL ROL SET '
  + 'SQF SQM SQY TBS TGM THD TON TUB UGS UNT YDS').split(' '));
export function ewayUnit(unit: string, hsn: string): string {
  const typed = unit.toUpperCase().replace(/[^A-Z]/g, '');
  if (UNITS.has(typed)) return typed;
  const code = uqcFor(unit, hsn).slice(0, 3);
  return UNITS.has(code) ? code : 'OTH';
}

/** GST rates in the portal's Table 1 (as IGST). Half of each is the CGST and SGST rate. */
const PORTAL_RATES = [0, 0.1, 0.25, 0.5, 3, 5, 12, 18, 28];

const VEHICLES = [
  /^[A-Z]{2}\d{2}[A-Z]{2}\d{4}$/, /^[A-Z]{2}\d{2}[A-Z]\d{4}$/, /^[A-Z]{2}\d{6}$/, /^[A-Z]{3}\d{4}$/, /^[A-Z]{2}\d{3}[A-Z]\d{4}$/, /^[A-Z]{2}\d{2}[A-Z]{3}\d{4}$/,
  /^DF[A-Z0-9]{3,13}$/, /^(TM|BP|NP)[A-Z0-9]{5,13}$/,
];
export function vehicleProblem(value: string): string | null {
  const v = cleanVehicle(value);
  if (!v || VEHICLES.some((x) => x.test(v))) return null;
  return `"${v}" is not a vehicle number the portal accepts. It looks like TN10AB1234. For a temporary number, type TM and then the number.`;
}
export function transporterIdProblem(value: string): string | null {
  const id = cleanGstin(value);
  if (!id) return null;
  if (id.length !== 15) return `The transporter's ID has 15 characters. This one has ${id.length}.`;
  return /^\d{2}[A-Z]{5}\d{4}[A-Z][0-9A-Z]{3}$/.test(id) || /^\d{2}[A-Z]{4}\d{5}[A-Z][0-9A-Z]{3}$/.test(id) || /^\d{4}[A-Z]{3}\d{5}[0-9A-Z]{3}$/.test(id)
    ? null : "This is not a transporter's GSTIN or TRANSIN.";
}

/** The PIN code ranges of each state (first three digits). */
const PINS: Record<string, [number, number]> = {
  '01': [180, 194], '02': [171, 177], '03': [140, 160], '04': [140, 160], '05': [244, 263], '06': [121, 136], '07': [110, 110], '08': [301, 345], '09': [201, 285], '10': [800, 855],
  '11': [737, 737], '12': [790, 792], '13': [797, 798], '14': [795, 795], '15': [796, 796], '16': [799, 799], '17': [793, 794], '18': [781, 788], '19': [700, 743], '20': [813, 835],
  '21': [751, 770], '22': [490, 497], '23': [450, 488], '24': [360, 396], '26': [362, 396], '27': [400, 445], '29': [560, 591], '30': [403, 403], '31': [682, 682], '32': [670, 695],
  '33': [600, 643], '34': [533, 673], '35': [744, 744], '36': [500, 509], '37': [507, 535], '38': [180, 194],
};
export function pinProblem(pincode: string, stateCode: string): { level: 'error' | 'warn'; text: string } | null {
  if (!/^[1-9]\d{5}$/.test(pincode)) return { level: 'error', text: pincode ? `"${pincode}" is not a PIN code. A PIN code has 6 digits.` : 'enter the PIN code.' };
  const range = PINS[stateCode];
  const start = Number(pincode.slice(0, 3));
  if (range && (start < range[0] || start > range[1])) return { level: 'warn', text: `PIN code ${pincode} does not look like one in ${stateName(stateCode)}. The portal refuses it if they do not match.` };
  return null;
}

/* ------------------------------ Checking before the file is made ------------------------------ */

export interface EwayProblem { level: 'error' | 'warn'; text: string; field?: string }

const isSez = (t: Voucher['supplyType']): boolean => t === 'sez_wp' || t === 'sez_wop';
const isSelf = (v: Pick<EwayDoc, 'type'>, d: EwayDetails): boolean => v.type === 'challan' && !!EWAY_REASONS.find((r) => r.value === d.reason)?.self;

/** The states as the portal sees them: who is billed decides the tax, where the goods go decides the route. */
function states(v: EwayDoc, company: EwaySeller, d: EwayDetails) {
  const home = stateFromGstin(company.gstin) || company.stateCode;
  const abroad = isSez(v.supplyType) || isExport(v.supplyType);
  const billed = isSelf(v, d) ? home : stateOf(v.billTo);
  return { from: home, actualFrom: d.otherFrom ? d.from.stateCode : home, to: abroad ? '99' : billed, actualTo: d.to.stateCode };
}

/** 1 regular, 2 bill to - ship to, 3 bill from - dispatch from, 4 both. */
export function ewayTransaction(v: EwayDoc, company: EwaySeller, d: EwayDetails): 1 | 2 | 3 | 4 {
  const s = states(v, company, d);
  const ship = !isSelf(v, d) && (shipsElsewhere(v) || s.to !== s.actualTo);
  return ship ? (d.otherFrom ? 4 : 2) : d.otherFrom ? 3 : 1;
}

const sentLines = (v: EwayDoc) => v.lines.filter((l) => l.taxable >= 0);

export function ewayProblems(v: EwayDoc, company: EwaySeller, d: EwayDetails, on: ISODate): EwayProblem[] {
  const out: EwayProblem[] = [];
  const error = (text: string, field?: string) => out.push({ level: 'error', text, field });
  const warn = (text: string, field?: string) => out.push({ level: 'warn', text, field });
  const what = VOUCHERS[v.type].label.toLowerCase();
  const challan = v.type === 'challan';
  const self = isSelf(v, d);

  /* The document */
  if (!EWAY_DOCS.includes(v.type)) error(`An e-Way bill cannot be made from a ${what}.`);
  if (v.status !== 'active') error(`This ${what} is cancelled.`);
  if (!company.gstin) error('Your GSTIN is missing. Add it in Settings > Company. The portal only takes files from a registered business.');
  else if (gstinProblem(company.gstin)) error('Your GSTIN in Settings > Company has a typing mistake.');
  const numberProblem = gstNumberProblem(v.number);
  if (numberProblem) error(`The portal does not accept the number ${v.number}. ${numberProblem}`);
  const age = daysBetween(v.date, on);
  if (age < 0) error(`This ${what} is dated ${formatDate(v.date)}. The portal accepts it from that day on.`);
  if (age > EWAY_MAX_AGE) error(`This ${what} is ${age} days old. The portal does not accept documents older than ${EWAY_MAX_AGE} days.`);

  /* The items */
  const lines = sentLines(v);
  if (!lines.some(isGoods)) error('There are no goods on it. The portal does not make e-Way bills for services alone.');
  if (lines.length > MAX_ITEMS) error(`The portal accepts up to ${MAX_ITEMS} items on one e-Way bill. This one has ${lines.length}.`);
  v.lines.forEach((l, i) => {
    if (l.taxable < 0) return;
    const where = `Item ${i + 1} (${l.name})`;
    if (!l.hsn) error(`${where}: add its ${isGoods(l) ? 'HSN' : 'SAC'} code.`);
    else if (!/^(\d{4}|\d{6}|\d{8})$/.test(l.hsn)) error(`${where}: the HSN code must have 4, 6 or 8 digits.`);
    if (!ewayText(l.name)) error(`${where}: the portal needs a name in English letters.`);
    if (!challan && v.taxMode !== 'none' && !PORTAL_RATES.includes(l.gstRate)) {
      if (l.gstRate === 40) warn(`${where}: 40% is not in the portal's published list of rates, so it may be refused.`);
      else error(`${where}: the portal does not accept a GST rate of ${l.gstRate}%.`);
    }
  });

  /* Who is billed */
  const gstin = v.billTo?.gstin ?? '';
  if (!self) {
    if (!v.billTo || !ewayName(v.billTo.name)) error("The customer's name is missing, or has no English letters.", 'to');
    if (gstin && gstinProblem(gstin)) error("The customer's GSTIN has a typing mistake.", 'to');
    if (gstin && company.gstin && cleanGstin(gstin) === cleanGstin(company.gstin) && !challan) error('The customer has the same GSTIN as your own company.', 'to');
    if (!stateOf(v.billTo) && !isExport(v.supplyType)) error("The customer's state is missing. Add it on the document.", 'to');
  }
  if (isSez(v.supplyType) && !gstin) error("An SEZ customer needs a GSTIN.", 'to');
  if (isSez(v.supplyType) || isExport(v.supplyType)) warn(`This is ${isExport(v.supplyType) ? 'an export' : 'a supply to an SEZ'}. Compare every field on the portal before you generate it.`);

  /* Tax must match the two states, or the portal refuses it. */
  const s = states(v, company, d);
  const same = s.from === s.to;
  if (!challan && v.taxMode === 'intra' && !same) error(`It charges CGST and SGST, but the customer is billed in ${stateName(s.to) || 'another state'}. Check the place of supply.`);
  if (!challan && v.taxMode === 'inter' && same) error('It charges IGST, but the customer is billed in your own state. Check the place of supply.');

  /* From and to */
  const place = (p: EwayPlace, who: string, field: 'from' | 'to') => {
    if (!ewayText(p.address, 400)) error(`${who}: enter the address.`, `${field}.address`);
    if (!ewayText(p.place, 50)) error(`${who}: enter the city or town.`, `${field}.place`);
    if (!p.stateCode || p.stateCode === '96') error(`${who}: choose the state.`, `${field}.stateCode`);
    const pin = pinProblem(p.pincode, p.stateCode);
    if (pin) out.push({ level: pin.level, text: `${who}: ${pin.text}`, field: `${field}.pincode` });
  };
  place(d.from, d.otherFrom ? 'Goods leave from' : 'Your address', 'from');
  place(d.to, isExport(v.supplyType) ? 'Port, airport or border post' : 'Goods go to', 'to');

  /* Transport */
  const samePin = d.from.pincode === d.to.pincode && /^\d{6}$/.test(d.to.pincode);
  if (!Number.isInteger(d.distance) || d.distance < 0 || d.distance > MAX_KM) error(`The distance must be a whole number up to ${MAX_KM} km.`, 'distance');
  else if (samePin && (d.distance < 1 || d.distance > 100)) error('Both PIN codes are the same, so enter the distance yourself (1 to 100 km).', 'distance');

  const mode = EWAY_MODES.find((m) => m.value === d.mode);
  if (!mode) error('Choose how the goods travel.', 'mode');
  const vehicle = cleanVehicle(d.vehicleNo);
  const doc = cleanDocNo(d.docNo);
  if (d.mode === 1) {
    if (!vehicle && !cleanGstin(d.transporterId)) error("Enter the vehicle number, or the transporter's ID if they will add the vehicle.", 'vehicleNo');
    if (doc && !d.docDate) error('Enter the LR date.', 'docDate');
  } else if (d.mode === 4) {
    if (!vehicle && !doc) error('Enter the vehicle number or the bill of lading number.', 'docNo');
    if (doc && !d.docDate) error('Enter the date of the bill of lading.', 'docDate');
  } else if (mode) {
    if (!doc) error(`Enter the ${mode.document}.`, 'docNo');
    if (!d.docDate) error('Enter the date of the transport document.', 'docDate');
    if (d.mode === 2 && doc && !/^[PFL]/.test(doc)) error('A railway RR number must start with P (parcel), F (FOIS) or L (leased wagon).', 'docNo');
  }
  if (d.mode === 1 || d.mode === 4) {
    const bad = vehicleProblem(vehicle);
    if (bad) error(bad, 'vehicleNo');
  }
  if (doc.length > 15) error('The transport document number can have up to 15 characters.', 'docNo');
  if (d.docDate && !isISODate(d.docDate)) error('The transport document date is not valid.', 'docDate');
  else if (d.docDate && d.docDate < v.date) error(`The transport document date cannot be before the ${what} (${formatDate(v.date)}).`, 'docDate');
  const badId = transporterIdProblem(d.transporterId);
  if (badId) error(badId, 'transporterId');

  if (challan) {
    if (!EWAY_REASONS.some((r) => r.value === d.reason)) error('Choose why the goods are moving.', 'reason');
    if (d.reason === OTHERS && !ewayText(d.reasonNote)) error('Say why the goods are moving, for example: standby unit.', 'reasonNote');
    if (d.reason === OTHERS && !gstin) warn('The portal may ask for a GSTIN here. If it does, choose another reason or ask the customer for it.');
  }
  return out;
}
export const ewayReady = (list: EwayProblem[]): boolean => !list.some((p) => p.level === 'error');

/* ------------------------------ The file ------------------------------ */

export interface EwayBill { [field: string]: string | number | Record<string, string | number>[] }
export interface EwayFile { version: string; billLists: EwayBill[] }

const rupees = (p: Paise): number => Number(toRupees(p).toFixed(2));
const slashDate = (d: ISODate | ''): string => (d ? formatDate(d).replace(/-/g, '/') : '');
/** Outside India is 99 on this portal (96 everywhere else). */
const stateNo = (code: string): number => (code === '96' ? 99 : Number(code));

/** One document in the portal's format. Call it only when `ewayProblems` finds no errors. */
export function ewayBill(v: EwayDoc, company: EwaySeller, d: EwayDetails): EwayBill {
  const challan = v.type === 'challan';
  const self = isSelf(v, d);
  const s = states(v, company, d);
  const lines = sentLines(v);
  // A challan carries no tax on the portal.
  const taxed = !challan && v.taxMode !== 'none';
  const intra = taxed && v.taxMode === 'intra';
  const noTax = !lines.some((l) => l.gstRate > 0) && !isZeroRated(v.supplyType);
  const own = cleanGstin(company.gstin);
  const [fromAddr1, fromAddr2] = addressLines(d.from.address);
  const [toAddr1, toAddr2] = addressLines(d.to.address);

  const total = challan ? v.taxable : v.total;
  const taxable = lines.reduce((n, l) => n + l.taxable, 0);
  const tax = taxed ? { cgst: v.cgst, sgst: v.sgst, igst: v.igst } : { cgst: 0, sgst: 0, igst: 0 };
  // Round-off, and any discount entered as a line of its own.
  const other = total - taxable - tax.cgst - tax.sgst - tax.igst;

  const named = new Map<string, number>();
  const items = lines.map((l, i) => {
    const productName = ewayText(l.name, 100);
    let productDesc = ewayText(l.details.split('\n')[0] || l.name, 100) || productName;
    // The portal treats two identical lines as one, so later ones are numbered.
    const key = [productName, productDesc, l.hsn, l.qty, l.taxable].join('|').toLowerCase();
    const seen = (named.get(key) ?? 0) + 1;
    named.set(key, seen);
    if (seen > 1) productDesc = `${productDesc.slice(0, 90)} - ${seen}`;
    const rate = taxed ? l.gstRate : 0;
    return {
      itemNo: i + 1, productName, productDesc, hsnCode: l.hsn, quantity: Number(l.qty.toFixed(2)), qtyUnit: ewayUnit(l.unit, l.hsn), taxableAmount: rupees(l.taxable),
      sgstRate: intra ? rate / 2 : 0, cgstRate: intra ? rate / 2 : 0, igstRate: intra ? 0 : rate, cessRate: 0, cessNonAdvol: 0,
    };
  });
  const main = lines.filter(isGoods).reduce((a, b) => (b.taxable > a.taxable ? b : a));

  const byRoad = d.mode === 1;
  const byShip = d.mode === 4;
  return {
    userGstin: own,
    supplyType: 'O',
    subSupplyType: challan ? d.reason : isZeroRated(v.supplyType) ? EXPORT : SUPPLY,
    subSupplyDesc: challan && d.reason === OTHERS ? ewayText(d.reasonNote, 100) : '',
    docType: challan ? 'CHL' : noTax ? 'BIL' : 'INV',
    docNo: v.number,
    docDate: slashDate(v.date),
    transType: ewayTransaction(v, company, d),
    fromGstin: own,
    fromTrdName: ewayName(company.name),
    fromAddr1, fromAddr2,
    fromPlace: ewayText(d.from.place, 50),
    fromPincode: Number(d.from.pincode),
    fromStateCode: stateNo(s.from),
    actualFromStateCode: stateNo(s.actualFrom),
    toGstin: self ? own : isExport(v.supplyType) ? 'URP' : cleanGstin(v.billTo!.gstin) || 'URP',
    toTrdName: ewayName(self ? company.name : v.billTo!.name),
    toAddr1, toAddr2,
    toPlace: ewayText(d.to.place, 50),
    toPincode: Number(d.to.pincode),
    toStateCode: stateNo(s.to),
    actualToStateCode: stateNo(s.actualTo),
    totalValue: rupees(taxable),
    cgstValue: rupees(tax.cgst),
    sgstValue: rupees(tax.sgst),
    igstValue: rupees(tax.igst),
    cessValue: 0,
    TotNonAdvolVal: 0,
    OthValue: rupees(other),
    totInvValue: rupees(total),
    transMode: d.mode,
    transDistance: d.distance,
    transporterName: ewayText(d.transporterName, 100),
    transporterId: cleanGstin(d.transporterId),
    transDocNo: cleanDocNo(d.docNo),
    transDocDate: cleanDocNo(d.docNo) ? slashDate(d.docDate) : '',
    vehicleNo: byRoad || byShip ? cleanVehicle(d.vehicleNo) : '',
    vehicleType: byShip ? 'O' : byRoad ? d.vehicleType : 'R',
    mainHsnCode: main.hsn,
    itemList: items,
  };
}

export const ewayFile = (bills: EwayBill[]): EwayFile => ({ version: EWAY_FORMAT, billLists: bills });

/* ------------------------------ After the portal has made it ------------------------------ */

/** One day for every 200 km (20 km for over-dimensional cargo), ending at midnight. Blank if the distance is not known. */
export function ewayValidTo(madeOn: ISODate, d: Pick<EwayDetails, 'distance' | 'vehicleType' | 'mode'> | null): ISODate | '' {
  if (!d?.distance || !isISODate(madeOn)) return '';
  return addDays(madeOn, Math.max(1, Math.ceil(d.distance / (d.mode === 1 && d.vehicleType === 'O' ? 20 : 200))));
}

export function ewayNumberProblem(value: string): string | null {
  const n = cleanEwayNumber(value);
  return n.length === 12 || n.length === 14 ? null : `An e-Way bill number has 12 digits (14 from 1 January 2027). This one has ${n.length}.`;
}

/** Changes when anything that goes into the file changes. */
export function ewayStamp(v: EwayDoc): string {
  const text = JSON.stringify([v.type, v.number, v.date, v.status, v.total, v.taxable, v.cgst, v.sgst, v.igst, v.supplyType, v.billTo, v.shipTo, v.lines.map((l) => [l.name, l.hsn, l.qty, l.unit, l.taxable, l.gstRate])]);
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return `${h.toString(16).padStart(8, '0')}${text.length.toString(16)}`;
}

export type EwayState = 'done' | 'ended' | 'skip' | 'file' | 'due' | 'none';
/** Where a document stands: number entered, file made, still to do, or not needed. */
export function ewayState(r: EwayRecord | null, needed: boolean, on: ISODate): EwayState {
  if (r?.number) return r.validTo && r.validTo < on ? 'ended' : 'done';
  if (r?.skip) return 'skip';
  if (r?.fileAt) return 'file';
  return needed ? 'due' : 'none';
}
