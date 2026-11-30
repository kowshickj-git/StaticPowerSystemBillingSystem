export interface StateInfo { code: string; name: string; ut?: boolean }

/** GST state codes. `ut` marks union territories without a legislature (they charge UTGST, not SGST). */
export const STATES: StateInfo[] = [
  { code: '35', name: 'Andaman and Nicobar Islands', ut: true },
  { code: '37', name: 'Andhra Pradesh' },
  { code: '12', name: 'Arunachal Pradesh' },
  { code: '18', name: 'Assam' },
  { code: '10', name: 'Bihar' },
  { code: '04', name: 'Chandigarh', ut: true },
  { code: '22', name: 'Chhattisgarh' },
  { code: '26', name: 'Dadra and Nagar Haveli and Daman and Diu', ut: true },
  { code: '07', name: 'Delhi' },
  { code: '30', name: 'Goa' },
  { code: '24', name: 'Gujarat' },
  { code: '06', name: 'Haryana' },
  { code: '02', name: 'Himachal Pradesh' },
  { code: '01', name: 'Jammu and Kashmir' },
  { code: '20', name: 'Jharkhand' },
  { code: '29', name: 'Karnataka' },
  { code: '32', name: 'Kerala' },
  { code: '38', name: 'Ladakh', ut: true },
  { code: '31', name: 'Lakshadweep', ut: true },
  { code: '23', name: 'Madhya Pradesh' },
  { code: '27', name: 'Maharashtra' },
  { code: '14', name: 'Manipur' },
  { code: '17', name: 'Meghalaya' },
  { code: '15', name: 'Mizoram' },
  { code: '13', name: 'Nagaland' },
  { code: '21', name: 'Odisha' },
  { code: '34', name: 'Puducherry' },
  { code: '03', name: 'Punjab' },
  { code: '08', name: 'Rajasthan' },
  { code: '11', name: 'Sikkim' },
  { code: '33', name: 'Tamil Nadu' },
  { code: '36', name: 'Telangana' },
  { code: '16', name: 'Tripura' },
  { code: '09', name: 'Uttar Pradesh' },
  { code: '05', name: 'Uttarakhand' },
  { code: '19', name: 'West Bengal' },
  { code: '97', name: 'Other Territory', ut: true },
  { code: '96', name: 'Other Countries' },
];
const BY_CODE = new Map(STATES.map((s) => [s.code, s]));
export const stateName = (code: string | null | undefined): string => (code && BY_CODE.get(code)?.name) || '';
/** "33-Tamil Nadu", the way the GST portal writes a place of supply */
export const posLabel = (code: string): string => (code ? `${code}-${stateName(code)}` : '');
export const stateTaxLabel = (homeState: string): 'SGST' | 'UTGST' => (BY_CODE.get(homeState)?.ut ? 'UTGST' : 'SGST');

/** Finds a state from a name or code in an imported sheet ("tamilnadu", "TN" or "33"). */
export function findState(text: string): string {
  const t = text.trim();
  if (!t) return '';
  const code = /^(\d{1,2})(?:\D|$)/.exec(t)?.[1];
  if (code && BY_CODE.has(code.padStart(2, '0'))) return code.padStart(2, '0');
  const squash = (s: string) => s.toLowerCase().replace(/&/g, 'and').replace(/[^a-z]/g, '');
  const key = squash(t);
  const alias: Record<string, string> = {
    tn: '33', ka: '29', kl: '32', ap: '37', ts: '36', tg: '36', mh: '27', gj: '24', dl: '07', newdelhi: '07', up: '09',
    wb: '19', py: '34', pondicherry: '34', orissa: '21', rj: '08', hr: '06', pb: '03', mp: '23', ga: '30', uttaranchal: '05',
    telengana: '36', chattisgarh: '22', jammukashmir: '01', br: '10', as: '18', jh: '20', hp: '02', cg: '22',
  };
  if (alias[key]) return alias[key];
  return STATES.find((s) => squash(s.name) === key)?.code ?? '';
}

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** The check digit (15th character) the GST system computes from the first 14. */
export function gstinCheckDigit(first14: string): string {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const product = ALPHABET.indexOf(first14[i]) * (i % 2 ? 2 : 1);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return ALPHABET[(36 - (sum % 36)) % 36];
}

export const cleanGstin = (s: string): string => s.toUpperCase().replace(/[^0-9A-Z]/g, '');

/** Returns a plain-language problem, or null when the GSTIN is fine (or blank). */
export function gstinProblem(value: string): string | null {
  const g = cleanGstin(value);
  if (!g) return null;
  if (g.length !== 15) return `A GSTIN has 15 characters. This one has ${g.length}.`;
  if (!/^\d{2}/.test(g) || !(BY_CODE.has(g.slice(0, 2)) || ['25', '28', '99'].includes(g.slice(0, 2)))) {
    return `"${g.slice(0, 2)}" at the start is not a valid state code.`;
  }
  if (gstinCheckDigit(g) !== g[14]) return 'This GSTIN has a typing mistake: its check digit does not match. Please compare it with the original.';
  return null;
}
export function stateFromGstin(value: string): string {
  const code = cleanGstin(value).slice(0, 2);
  return BY_CODE.has(code) ? code : '';
}
export function panFromGstin(value: string): string {
  const pan = cleanGstin(value).slice(2, 12);
  return /^[A-Z]{5}\d{4}[A-Z]$/.test(pan) ? pan : '';
}

export type SupplyType = 'regular' | 'sez_wp' | 'sez_wop' | 'exp_wp' | 'exp_wop' | 'deemed';
export const SUPPLY_TYPES: Record<SupplyType, { label: string; gstr1: string; note: string }> = {
  regular: { label: 'Regular', gstr1: 'Regular B2B', note: '' },
  sez_wp: { label: 'SEZ, with IGST', gstr1: 'SEZ supplies with payment', note: 'SUPPLY MEANT FOR SEZ ON PAYMENT OF INTEGRATED TAX' },
  sez_wop: { label: 'SEZ, without IGST (LUT)', gstr1: 'SEZ supplies without payment', note: 'SUPPLY MEANT FOR SEZ UNDER BOND OR LETTER OF UNDERTAKING WITHOUT PAYMENT OF INTEGRATED TAX' },
  exp_wp: { label: 'Export, with IGST', gstr1: 'WPAY', note: 'SUPPLY MEANT FOR EXPORT ON PAYMENT OF INTEGRATED TAX' },
  exp_wop: { label: 'Export, without IGST (LUT)', gstr1: 'WOPAY', note: 'SUPPLY MEANT FOR EXPORT UNDER BOND OR LETTER OF UNDERTAKING WITHOUT PAYMENT OF INTEGRATED TAX' },
  deemed: { label: 'Deemed export', gstr1: 'Deemed Exp', note: '' },
};
export const isExport = (t: SupplyType): boolean => t === 'exp_wp' || t === 'exp_wop';
export const isZeroRated = (t: SupplyType): boolean => t !== 'regular' && t !== 'deemed';

export type TaxMode = 'intra' | 'inter' | 'none';

/**
 * Which tax applies. Same state: CGST + SGST. Different state, SEZ or export: IGST.
 * Place of supply follows the BILL TO party, also when the goods ship to someone else
 * (section 10(1)(b) of the IGST Act). That is why a buyer in the same state with delivery
 * to another state is still charged CGST + SGST.
 */
export function taxModeFor(homeState: string, pos: string, supplyType: SupplyType, sellerRegistered = true): TaxMode {
  if (!sellerRegistered || supplyType === 'sez_wop' || supplyType === 'exp_wop') return 'none';
  if (supplyType === 'sez_wp' || supplyType === 'exp_wp') return 'inter';
  return !pos || pos === homeState ? 'intra' : 'inter';
}

/** Rates in force since 22 Sep 2025 come first; 12% and 28% stay for older bills. */
export const GST_RATES = [18, 5, 0, 40, 3, 0.25, 12, 28];

/** Interstate sales to unregistered buyers above this value are listed one by one in GSTR-1 (B2CL). */
export const B2CL_LIMIT_PAISE = 1_00_000_00;

export const UNITS = ['nos', 'pcs', 'set', 'box', 'pair', 'kg', 'mtr', 'ltr', 'roll', 'unit', 'lot', 'job', 'visit', 'hour', 'month', 'year'];
const UQC: Record<string, string> = {
  no: 'NOS-NUMBERS', nos: 'NOS-NUMBERS', number: 'NOS-NUMBERS', numbers: 'NOS-NUMBERS', pc: 'PCS-PIECES', pcs: 'PCS-PIECES', piece: 'PCS-PIECES',
  set: 'SET-SETS', sets: 'SET-SETS', box: 'BOX-BOX', pair: 'PRS-PAIRS', kg: 'KGS-KILOGRAMS', kgs: 'KGS-KILOGRAMS', g: 'GMS-GRAMMES',
  m: 'MTR-METERS', mtr: 'MTR-METERS', meter: 'MTR-METERS', sqm: 'SQM-SQUARE METERS', ltr: 'LTR-LITRES', roll: 'ROL-ROLLS',
  unit: 'UNT-UNITS', units: 'UNT-UNITS', doz: 'DOZ-DOZENS', bag: 'BAG-BAGS', bundle: 'BDL-BUNDLES', pack: 'PAC-PACKS',
};
/** Unit Quantity Code for the GSTR-1 HSN table. Services (SAC 99...) have none. */
export function uqcFor(unit: string, hsn: string): string {
  if (hsn.startsWith('99')) return 'NA';
  return UQC[unit.trim().toLowerCase().replace(/\.$/, '')] ?? 'OTH-OTHERS';
}

export function hsnProblem(hsn: string): string | null {
  const h = hsn.replace(/\s/g, '');
  if (!h) return null;
  if (!/^\d+$/.test(h)) return 'HSN/SAC codes contain digits only.';
  return [4, 6, 8].includes(h.length) ? null : 'HSN/SAC codes have 4, 6 or 8 digits.';
}
