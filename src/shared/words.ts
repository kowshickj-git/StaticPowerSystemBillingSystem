const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven',
  'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

function below1000(n: number): string {
  const out: string[] = [];
  if (n >= 100) out.push(`${ONES[Math.floor(n / 100)]} Hundred`);
  const r = n % 100;
  if (r >= 20) {
    out.push(TENS[Math.floor(r / 10)]);
    if (r % 10) out.push(ONES[r % 10]);
  } else if (r > 0) out.push(ONES[r]);
  return out.join(' ');
}

/** Whole number in the Indian system (thousand, lakh, crore). */
export function numberInWords(n: number): string {
  if (!Number.isFinite(n)) return '';
  if (n < 0) return `Minus ${numberInWords(-n)}`;
  n = Math.floor(n);
  if (n === 0) return 'Zero';
  const out: string[] = [];
  const crore = Math.floor(n / 1_00_00_000);
  const lakh = Math.floor((n % 1_00_00_000) / 1_00_000);
  const thousand = Math.floor((n % 1_00_000) / 1000);
  const rest = n % 1000;
  if (crore) out.push(`${numberInWords(crore)} Crore`);
  if (lakh) out.push(`${below1000(lakh)} Lakh`);
  if (thousand) out.push(`${below1000(thousand)} Thousand`);
  if (rest) out.push(below1000(rest));
  return out.join(' ');
}

/** 1234500 paise → "INR Twelve Thousand Three Hundred Forty Five Only" */
export function amountInWords(paise: number, prefix = 'INR '): string {
  const abs = Math.abs(Math.round(paise));
  const rupees = Math.floor(abs / 100);
  const p = abs % 100;
  const sign = paise < 0 && abs > 0 ? 'Minus ' : '';
  const main = rupees > 0 || p === 0 ? numberInWords(rupees) : '';
  const tail = p ? `${main ? ' and ' : ''}${below1000(p)} Paise` : '';
  return `${prefix}${sign}${main}${tail} Only`;
}
