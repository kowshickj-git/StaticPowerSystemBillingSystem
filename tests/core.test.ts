import assert from 'node:assert/strict';
import { test } from 'node:test';
import { computeDoc, rateBeforeTax } from '@shared/calc';
import { addDays, daysBetween, describePeriod, formatDate, fyMonths, fyOf, fyRange, fyShort, isISODate, parseDate, periodRange, quarterRange } from '@shared/dates';
import { buildFileName, safeName } from '@shared/filenames';
import { findState, gstinCheckDigit, gstinProblem, hsnProblem, panFromGstin, stateFromGstin, taxModeFor, uqcFor } from '@shared/gst';
import { apportion, inr, inr0, inrShort, lineAmount, money, mulDiv, parseNumber, percentOf, scaled, toPaise } from '@shared/money';
import { formatNumber, formatProblem, gstNumberProblem, parseSeq } from '@shared/numbering';
import { companyPrefix } from '@shared/vouchers';
import { amountInWords, numberInWords } from '@shared/words';
import { BUYER, OUTSIDER, SELLER } from './sample';

test('an invoice adds up exactly, down to the words', () => {
  const t = computeDoc([{ hsn: '8504', qty: 2, rate: 45000, discountPct: 0, gstRate: 18 }], { mode: 'intra', roundOff: true });
  assert.equal(money(t.subtotal), '90,000.00');
  assert.equal(money(t.cgst), '8,100.00');
  assert.equal(money(t.sgst), '8,100.00');
  assert.equal(t.roundOff, 0);
  assert.equal(money(t.total), '1,06,200.00');
  assert.equal(amountInWords(t.total), 'INR One Lakh Six Thousand Two Hundred Only');
  assert.deepEqual(t.byHsn, [{ hsn: '8504', rate: 18, taxable: 9000000, cgst: 810000, sgst: 810000, igst: 0 }]);
});

test('number to words uses lakh and crore', () => {
  const cases: [number, string][] = [
    [0, 'Zero'], [7, 'Seven'], [10, 'Ten'], [15, 'Fifteen'], [40, 'Forty'], [99, 'Ninety Nine'], [100, 'One Hundred'],
    [101, 'One Hundred One'], [1000, 'One Thousand'], [10010, 'Ten Thousand Ten'], [94044, 'Ninety Four Thousand Forty Four'],
    [100000, 'One Lakh'], [123456, 'One Lakh Twenty Three Thousand Four Hundred Fifty Six'],
    [10000000, 'One Crore'], [12345678, 'One Crore Twenty Three Lakh Forty Five Thousand Six Hundred Seventy Eight'],
    [1234567890, 'One Hundred Twenty Three Crore Forty Five Lakh Sixty Seven Thousand Eight Hundred Ninety'],
  ];
  for (const [n, w] of cases) assert.equal(numberInWords(n), w, String(n));
  assert.equal(amountInWords(9404450), 'INR Ninety Four Thousand Forty Four and Fifty Paise Only');
  assert.equal(amountInWords(75), 'INR Seventy Five Paise Only');
  assert.equal(amountInWords(0), 'INR Zero Only');
  assert.equal(amountInWords(-10000), 'INR Minus One Hundred Only');
});

test('every number from 0 to 1,00,000 reads back to itself', () => {
  const value: Record<string, number> = {};
  for (let i = 0; i < 100; i++) value[numberInWords(i)] = i;
  const read = (s: string): number => {
    let total = 0; let cur = 0;
    for (const w of s.split(' ')) {
      if (w === 'Hundred') cur *= 100;
      else if (w === 'Thousand') { total += cur * 1000; cur = 0; }
      else if (w === 'Lakh') { total += cur * 100000; cur = 0; }
      else cur += value[w];
    }
    return total + cur;
  };
  for (let n = 1; n <= 100000; n++) assert.equal(read(numberInWords(n)), n);
});

test('money is exact where floating point is not', () => {
  assert.equal(scaled(1.005, 2), 101);
  assert.equal(scaled(-1.005, 2), -101);
  assert.equal(scaled(0.1 + 0.2, 2), 30);
  assert.equal(scaled(1e-7, 3), 0);
  assert.equal(toPaise('45,000.50'), 4500050);
  assert.equal(toPaise('₹ 1,23,456.78'), 12345678);
  assert.equal(toPaise(''), 0);
  assert.equal(toPaise('abc'), 0);
  assert.equal(lineAmount(3, 33.3333), 10000);
  assert.equal(lineAmount(1.5, 99.99), 14999);
  assert.equal(lineAmount(1, 1.005), 101);
  assert.equal(lineAmount(-1, 1.005), -101);
  assert.equal(lineAmount(99999, 9999999.9999), 99998999999000);
  assert.equal(percentOf(33333, 9), 3000);
  assert.equal(percentOf(10000, 0.125), 13);
  assert.equal(mulDiv(-5, 1, 2), -3);
  assert.equal(mulDiv(5, 1, 2), 3);
});

test('amount boxes accept small sums but never run code', () => {
  assert.equal(parseNumber('1500*2+250'), 3250);
  assert.equal(parseNumber('(100+20)/2'), 60);
  assert.equal(parseNumber('-50'), -50);
  assert.equal(parseNumber('2*-3'), -6);
  for (const bad of ['alert(1)', '1+', '(1', '1)', '1/0', '--', '1 2 x', 'process.exit()']) assert.ok(Number.isNaN(parseNumber(bad)), bad);
});

test('Indian number formats', () => {
  assert.equal(money(123456789), '12,34,567.89');
  assert.equal(inr(-5000), '-₹50.00');
  assert.equal(inr(0), '₹0.00');
  assert.equal(money(-0), '0.00');
  assert.equal(inr0(9404450), '₹94,045');
  assert.equal(inr0(-40), '₹0');
  assert.equal(inrShort(95000), '₹950');
  assert.equal(inrShort(9404400), '₹94.0K');
  assert.equal(inrShort(42500000), '₹4.25 L');
  assert.equal(inrShort(1300000000), '₹1.30 Cr');
  assert.equal(inrShort(9995000), '₹1.00 L');
  assert.equal(inrShort(999999900), '₹1.00 Cr');
});

test('splitting an amount never loses a paisa', () => {
  assert.deepEqual(apportion(100, [1, 1, 1]), [34, 33, 33]);
  assert.deepEqual(apportion(0, [5, 5]), [0, 0]);
  assert.deepEqual(apportion(100, [0, 0]), [0, 0]);
  for (let i = 0; i < 500; i++) {
    const weights = Array.from({ length: 1 + (i % 9) }, (_, k) => 1 + ((i * 7919 + k * 104729) % 9999999));
    const total = (i * 15485863) % 1000000;
    assert.equal(apportion(total, weights).reduce((a, b) => a + b, 0), total);
  }
});

test('interstate, mixed rates, discounts and rounding', () => {
  const inter = computeDoc([{ hsn: '8504', qty: 1, rate: 100, discountPct: 0, gstRate: 18 }], { mode: 'inter' });
  assert.deepEqual([inter.cgst, inter.sgst, inter.igst, inter.total], [0, 0, 1800, 11800]);

  const mixed = computeDoc([
    { hsn: '8504', qty: 3, rate: 333.33, discountPct: 10, gstRate: 18 },
    { hsn: '8507', qty: 2, rate: 1250.5, discountPct: 0, gstRate: 28 },
    { hsn: '9987', qty: 1, rate: 499, discountPct: 0, gstRate: 18 },
  ], { mode: 'intra', docDiscount: 10000, roundOff: true });
  assert.equal(mixed.subtotal, 89999 + 250100 + 49900);
  assert.equal(mixed.taxable, mixed.subtotal - 10000);
  for (const rows of [mixed.byRate, mixed.byHsn]) {
    assert.equal(rows.reduce((a, r) => a + r.taxable, 0), mixed.taxable);
    assert.equal(rows.reduce((a, r) => a + r.cgst, 0), mixed.cgst);
    assert.equal(rows.reduce((a, r) => a + r.sgst, 0), mixed.sgst);
  }
  assert.equal(mixed.byRate.length, 2);
  assert.equal(mixed.byHsn.length, 3);
  assert.equal(mixed.cgst, mixed.sgst);
  assert.equal(mixed.total % 100, 0);
  assert.equal(mixed.taxable + mixed.tax + mixed.roundOff, mixed.total);
  assert.ok(Math.abs(mixed.roundOff) <= 50);

  const none = computeDoc([{ hsn: '', qty: 1, rate: 99.5, discountPct: 0, gstRate: 18 }], { mode: 'none', roundOff: true });
  assert.deepEqual([none.tax, none.roundOff, none.total], [0, 50, 10000]);

  const rcm = computeDoc([{ hsn: '9965', qty: 1, rate: 1000, discountPct: 0, gstRate: 5 }], { mode: 'intra', reverseCharge: true });
  assert.deepEqual([rcm.cgst, rcm.sgst, rcm.total], [2500, 2500, 100000]);

  const tooMuch = computeDoc([{ hsn: '', qty: 1, rate: 100, discountPct: 0, gstRate: 18 }], { mode: 'intra', docDiscount: 999999 });
  assert.equal(tooMuch.total, 0);

  const buyback = computeDoc([
    { hsn: '8504', qty: 1, rate: 10000, discountPct: 0, gstRate: 18 },
    { hsn: '8507', qty: 1, rate: -1500, discountPct: 0, gstRate: 18 },
  ], { mode: 'intra' });
  assert.equal(buyback.total, 1003000);
  assert.equal(computeDoc([], { mode: 'intra' }).total, 0);
});

test('price including GST converts to the basic rate', () => {
  assert.equal(rateBeforeTax(53100, 18), 45000);
  assert.equal(rateBeforeTax(100, 0), 100);
});

test('GSTIN checks', () => {
  assert.equal(gstinCheckDigit('27AAPFU0939F1Z'), 'V', 'the example used throughout GST documentation');
  for (const good of [OUTSIDER, SELLER, BUYER, `${BUYER.toLowerCase()} `]) assert.equal(gstinProblem(good), null, good);
  assert.equal(gstinProblem(''), null);
  assert.match(gstinProblem(OUTSIDER.replace(/.$/, 'W'))!, /typing mistake/);
  assert.match(gstinProblem(OUTSIDER.slice(0, 14))!, /has 14/);
  assert.match(gstinProblem('99ZZZ')!, /15 characters/);
  assert.match(gstinProblem('50AAPFU0939F1ZV')!, /state code/);
  assert.equal(stateFromGstin(SELLER), '33');
  assert.equal(panFromGstin(OUTSIDER), 'AAPFU0939F');
});

test('CGST+SGST or IGST follows the billed party', () => {
  assert.equal(taxModeFor('33', '33', 'regular'), 'intra');
  assert.equal(taxModeFor('33', '', 'regular'), 'intra');
  assert.equal(taxModeFor('33', '34', 'regular'), 'inter');
  assert.equal(taxModeFor('33', '33', 'sez_wp'), 'inter');
  assert.equal(taxModeFor('33', '33', 'sez_wop'), 'none');
  assert.equal(taxModeFor('33', '96', 'exp_wop'), 'none');
  assert.equal(taxModeFor('33', '29', 'deemed'), 'inter');
  assert.equal(taxModeFor('33', '29', 'regular', false), 'none');
});

test('state names, units and HSN', () => {
  for (const [t, c] of [['Tamil Nadu', '33'], ['tamilnadu', '33'], ['TN', '33'], ['33', '33'], ['33-Tamil Nadu', '33'], ['Pondicherry', '34'], ['4', '04'], ['', ''], ['Narnia', '']] as const) {
    assert.equal(findState(t), c, t);
  }
  assert.equal(uqcFor('Nos.', '8504'), 'NOS-NUMBERS');
  assert.equal(uqcFor('job', '998719'), 'NA');
  assert.equal(uqcFor('whatever', '8504'), 'OTH-OTHERS');
  assert.equal(hsnProblem('8504'), null);
  assert.equal(hsnProblem('85044'), 'HSN/SAC codes have 4, 6 or 8 digits.');
  assert.match(hsnProblem('85A4')!, /digits only/);
});

test('invoice numbers move on and restart each financial year', () => {
  const f = 'SPS/{FY}/{N}';
  assert.equal(formatNumber(f, '2026-27', 76, '2026-11-29'), 'SPS/26-27/76');
  assert.equal(formatNumber(f, '2027-28', 1, '2027-04-01'), 'SPS/27-28/1');
  assert.equal(formatNumber('INV-{YYYY}{MM}-{N4}', '2026-27', 7, '2026-11-29'), 'INV-202611-0007');
  assert.equal(parseSeq(f, '2026-27', 'SPS/26-27/75'), 75);
  assert.equal(parseSeq(f, '2026-27', 'sps/26-27/75'), 75);
  assert.equal(parseSeq(f, '2027-28', 'SPS/26-27/75'), null);
  assert.equal(parseSeq(f, '2026-27', 'SPS/26-27/75A'), null);
  assert.equal(parseSeq('INV-{YYYY}{MM}-{N4}', '2026-27', 'INV-202611-0007'), 7);
  assert.equal(parseSeq('A.B({N})', '2026-27', 'A.B(12)'), 12);
  assert.equal(gstNumberProblem('SPS/26-27/75'), null);
  assert.match(gstNumberProblem('SPS/2026-2027/00075')!, /16 characters/);
  assert.match(gstNumberProblem('SPS 75')!, /letters/);
  assert.equal(formatProblem(f, true), null);
  assert.match(formatProblem('SPS/{FY}', true)!, /\{N\}/);
  assert.match(formatProblem('SPS/{X}/{N}', false)!, /unknown/);
  assert.match(formatProblem('STATICPOWER/{FYFULL}/{N}', true)!, /16 characters/);
  assert.equal(companyPrefix('Static Power Systems'), 'SPS');
  assert.equal(companyPrefix('Voltas'), 'VOLT');
});

test('dates and financial years', () => {
  assert.equal(fyOf('2026-03-31'), '2025-26');
  assert.equal(fyOf('2026-04-01'), '2026-27');
  assert.equal(fyOf('1999-12-01'), '1999-00');
  assert.equal(fyShort('2026-27'), '26-27');
  assert.deepEqual(fyRange('2026-27'), { from: '2026-04-01', to: '2027-03-31' });
  const months = fyMonths('2027-28');
  assert.equal(months.length, 12);
  assert.equal(months[0].from, '2027-04-01');
  assert.equal(months[10].to, '2028-02-29');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(daysBetween('2026-10-06', '2026-11-29'), 54);
  assert.deepEqual(quarterRange('2026-11-29'), { from: '2026-10-01', to: '2026-12-31' });
  assert.deepEqual(periodRange('last_month', '2027-01-15'), { from: '2026-12-01', to: '2026-12-31' });
  assert.deepEqual(periodRange('last_quarter', '2026-04-15'), { from: '2026-01-01', to: '2026-03-31' });
  assert.deepEqual(periodRange('last_fy', '2027-01-15'), { from: '2025-04-01', to: '2026-03-31' });
  for (const t of ['6-10-26', '06/10/2026', '6.10.2026', '2026-10-06', '06102026']) assert.equal(parseDate(t), '2026-10-06', t);
  assert.equal(parseDate('31-02-2026'), null);
  assert.equal(isISODate('2026-02-30'), false);
  assert.equal(formatDate('2026-10-06'), '06-10-2026');
  assert.equal(describePeriod('2026-10-01', '2026-10-31'), 'Oct 2026');
  assert.equal(describePeriod('2026-04-01', '2027-03-31'), 'FY 2026-27');
  assert.equal(describePeriod('2026-10-01', '2026-10-15'), '01-10-2026 to 15-10-2026');
});

test('each invoice gets its own safe Windows file name', () => {
  const info = { number: 'SPS/26-27/76', party: 'EXAMPLE BUYERS', date: '2026-11-29', fy: '2026-27', item: '6kVA/192V  Online UPS', type: 'Invoice', totalRupees: 106200 };
  assert.equal(buildFileName('{number}_{party}_{date}', info), 'SPS-26-27-76_EXAMPLE BUYERS_29-11-2026');
  assert.equal(buildFileName('{item}_{ddmmyyyy}', info), '6kVA-192V Online UPS_29112026');
  assert.equal(buildFileName('', info), 'SPS-26-27-76_EXAMPLE BUYERS_29-11-2026');
  assert.equal(safeName('a<b>:"c"|?*\u0001.pdf.'), 'a b c .pdf');
  assert.equal(safeName('CON'), '_CON');
  assert.equal(safeName('  ... '), 'document');
  assert.equal(safeName('../../etc/passwd').includes('/'), false);
  assert.ok(safeName('x'.repeat(500)).length <= 120);
});
