import { formatDate, fyShort, type FY, type ISODate } from './dates';

export interface FileNameInfo {
  number: string;
  party: string;
  date: ISODate;
  fy: FY;
  item: string;
  type: string;
  totalRupees: number;
}

export const DEFAULT_FILE_PATTERN = '{number}_{party}_{date}';

export const FILE_TOKENS: { token: string; meaning: string }[] = [
  { token: '{number}', meaning: 'Invoice number' },
  { token: '{party}', meaning: 'Customer name' },
  { token: '{date}', meaning: 'Date, 06-10-2026' },
  { token: '{ddmmyyyy}', meaning: 'Date, 06102026' },
  { token: '{item}', meaning: 'First item' },
  { token: '{type}', meaning: 'Document type' },
  { token: '{fy}', meaning: 'Financial year, 26-27' },
  { token: '{total}', meaning: 'Total in rupees' },
];

export const FILE_PRESETS: { label: string; pattern: string }[] = [
  { label: 'Number, customer, date', pattern: '{number}_{party}_{date}' },
  { label: 'Item and date (your current style)', pattern: '{item}_{ddmmyyyy}' },
  { label: 'Number, item, date', pattern: '{number}_{item}_{date}' },
  { label: 'Customer and number', pattern: '{party}_{number}' },
];

/** Makes any text safe as a Windows file name. */
export function safeName(text: string, max = 120): string {
  let s = text
    .replace(/[\\/]/g, '-')
    // eslint-disable-next-line no-control-regex
    .replace(/[:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/_{2,}/g, '_')
    .trim();
  if (s.length > max) s = s.slice(0, max);
  s = s.replace(/^[_\s]+|[_.\s]+$/g, '');
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(s)) s = `_${s}`;
  return s || 'document';
}

/** Builds the file name (without extension) for one document. */
export function buildFileName(pattern: string, info: FileNameInfo): string {
  const values: Record<string, string> = {
    number: info.number,
    party: info.party.slice(0, 50),
    date: formatDate(info.date),
    ddmmyyyy: formatDate(info.date).replace(/-/g, ''),
    item: info.item.slice(0, 40),
    type: info.type,
    fy: fyShort(info.fy),
    total: String(Math.round(info.totalRupees)),
  };
  const raw = (pattern.trim() || DEFAULT_FILE_PATTERN).replace(/\{(\w+)\}/g, (all, key: string) => values[key] ?? all);
  return safeName(raw);
}
