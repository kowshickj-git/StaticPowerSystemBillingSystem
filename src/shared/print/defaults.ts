import type { FontId, LayoutId, TemplateConfig, TemplateShow } from '../types';

export const FONTS: Record<FontId, { label: string; css: string; excel: string }> = {
  calibri: { label: 'Calibri', css: 'Calibri, Carlito, "Segoe UI", Arial, sans-serif', excel: 'Calibri' },
  segoe: { label: 'Segoe UI', css: '"Segoe UI", Calibri, Arial, sans-serif', excel: 'Segoe UI' },
  arial: { label: 'Arial', css: 'Arial, Helvetica, sans-serif', excel: 'Arial' },
  bahnschrift: { label: 'Bahnschrift', css: 'Bahnschrift, "Segoe UI", Arial, sans-serif', excel: 'Bahnschrift' },
  cambria: { label: 'Cambria', css: 'Cambria, Georgia, serif', excel: 'Cambria' },
  georgia: { label: 'Georgia', css: 'Georgia, Cambria, serif', excel: 'Georgia' },
};

export const ACCENTS = ['#2f3ca8', '#0f4c81', '#0b6e6e', '#1f6f43', '#8a5a00', '#b5471b', '#9b1c31', '#5b2a86', '#334155', '#000000'];

const SHOW: TemplateShow = {
  logo: true, tagline: true, shipTo: true, emptyRefs: false, hsnColumn: true, discountColumn: true, gstColumn: true, hsnSummary: true,
  dueDate: false, placeOfSupply: true, bank: true, upiQr: true, declaration: true, terms: true, signature: true, stamp: true, jurisdiction: false,
};

const BASE: Omit<TemplateConfig, 'show'> = {
  accent: '#2f3ca8', font: 'segoe', scale: 1, companyName: '', tagline: '', logo: '', logoHeight: 18, invoiceTitle: '',
  billToLabel: 'Bill to', shipToLabel: 'Ship to', itemLabel: 'Description of Goods', footer: 'This is a Computer Generated Invoice', letterheadSpace: 45,
};

export const LAYOUTS: Record<LayoutId, { name: string; about: string; config: TemplateConfig }> = {
  classic: {
    name: 'Classic',
    about: 'Your current invoice format, cleaned up. Boxed, with the HSN tax table.',
    config: {
      ...BASE, accent: '#000000', font: 'calibri', billToLabel: 'BILLING TO:', shipToLabel: 'SHIPPING TO:',
      show: { ...SHOW, tagline: false, emptyRefs: true, gstColumn: false, placeOfSupply: false },
    },
  },
  modern: {
    name: 'Modern',
    about: 'Open and colourful, with your logo up front and a bold total.',
    config: { ...BASE, show: { ...SHOW } },
  },
  executive: {
    name: 'Executive',
    about: 'A solid colour header for a formal, premium look.',
    config: { ...BASE, accent: '#14213d', font: 'cambria', show: { ...SHOW } },
  },
  minimal: {
    name: 'Minimal',
    about: 'Thin lines and white space. Uses very little ink.',
    config: { ...BASE, accent: '#334155', font: 'segoe', show: { ...SHOW, hsnSummary: false } },
  },
  detailed: {
    name: 'GST Detailed',
    about: 'Shows the GST rate and amount on every line. Good for mixed tax rates.',
    config: { ...BASE, accent: '#0b6e6e', font: 'arial', show: { ...SHOW, hsnSummary: true } },
  },
  letterhead: {
    name: 'Letterhead',
    about: 'Leaves the top blank for printing on your own letterhead paper.',
    config: { ...BASE, accent: '#000000', font: 'calibri', show: { ...SHOW, logo: false, tagline: false } },
  },
};
export const LAYOUT_IDS = Object.keys(LAYOUTS) as LayoutId[];

/** Fills in anything missing, so templates saved by older versions keep working. */
export function completeConfig(layout: LayoutId, config: Partial<TemplateConfig> | undefined): TemplateConfig {
  const base = (LAYOUTS[layout] ?? LAYOUTS.classic).config;
  const merged = { ...base, ...config, show: { ...base.show, ...config?.show } };
  if (!/^#[0-9a-f]{6}$/i.test(merged.accent)) merged.accent = base.accent;
  if (!FONTS[merged.font]) merged.font = base.font;
  merged.scale = Math.min(1.2, Math.max(0.8, Number(merged.scale) || 1));
  merged.logoHeight = Math.min(40, Math.max(8, Number(merged.logoHeight) || 18));
  merged.letterheadSpace = Math.min(110, Math.max(0, Number(merged.letterheadSpace) || 0));
  return merged;
}
