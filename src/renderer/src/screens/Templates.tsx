import { Check as Tick, Copy, Plus, RotateCcw, Star, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { ACCENTS, completeConfig, documentHtml, FONTS, LAYOUT_IDS, LAYOUTS, printableFromVoucher, type PrintableDoc } from '@shared/print';
import type { FontId, LayoutId, Template, TemplateConfig, TemplateShow } from '@shared/types';
import { api, ApiError, errorText } from '../lib/api';
import { useDirty } from '../lib/router';
import { useAction, useApp, useHotkeys, useQuery } from '../lib/state';
import { ask, toast } from '../ui/dialogs';
import { ImageBox } from '../ui/images';
import { Button, Card, Check, cx, Field, Input, Notice, NumberInput, Page, Select } from '../ui/kit';
import { PagePreview, useSettled } from '../ui/preview';

const SHOW_LABELS: { key: keyof TemplateShow; label: string; hint?: string; group: string }[] = [
  { key: 'logo', label: 'Logo', group: 'Top of the page' },
  { key: 'tagline', label: 'Tagline', group: 'Top of the page' },
  { key: 'shipTo', label: 'Ship to address', group: 'Top of the page' },
  { key: 'emptyRefs', label: 'Reference boxes, even when empty', group: 'Top of the page' },
  { key: 'dueDate', label: 'Due date', group: 'Top of the page' },
  { key: 'placeOfSupply', label: 'Place of supply', hint: 'Always shown on interstate invoices', group: 'Top of the page' },
  { key: 'hsnColumn', label: 'HSN/SAC column', hint: 'Required on GST invoices', group: 'Items and tax' },
  { key: 'gstColumn', label: 'GST % column', group: 'Items and tax' },
  { key: 'discountColumn', label: 'Discount column, when used', group: 'Items and tax' },
  { key: 'hsnSummary', label: 'HSN tax table', group: 'Items and tax' },
  { key: 'bank', label: 'Bank details', group: 'Bottom of the page' },
  { key: 'upiQr', label: 'UPI QR code', hint: 'Needs a UPI ID on your bank account', group: 'Bottom of the page' },
  { key: 'declaration', label: 'Declaration', group: 'Bottom of the page' },
  { key: 'terms', label: 'Terms and conditions', group: 'Bottom of the page' },
  { key: 'stamp', label: 'Stamp', group: 'Bottom of the page' },
  { key: 'signature', label: 'Signature', group: 'Bottom of the page' },
  { key: 'jurisdiction', label: 'Jurisdiction line', hint: 'For example: Subject to Chennai jurisdiction', group: 'Bottom of the page' },
];

type Draft = { id?: number; name: string; layout: LayoutId; config: TemplateConfig; isDefault: boolean };
const toDraft = (t: Template): Draft => ({ id: t.id, name: t.name, layout: t.layout, config: t.config, isDefault: t.isDefault });

export function Templates() {
  const { state } = useApp();
  const { run, busy } = useAction();
  const first = state.templates.find((t) => t.isDefault) ?? state.templates[0];
  const [d, setD] = useState<Draft>(() => toDraft(first));
  const [changed, setChanged] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  useDirty(changed);

  const set = (patch: Partial<Draft>) => { setD((x) => ({ ...x, ...patch })); setChanged(true); setNameError(null); };
  const config = (patch: Partial<TemplateConfig>) => set({ config: { ...d.config, ...patch } });

  // Preview with the latest real invoice, or with sample lines before there is one.
  const latest = useQuery(async () => {
    const [v] = await api.vouchers.list({ types: ['invoice'], status: 'active', limit: 1 });
    return v ? api.vouchers.get(v.id) : null;
  }, []);
  const doc: PrintableDoc | null = useMemo(() => {
    if (latest.data === undefined) return null;
    if (latest.data) return printableFromVoucher(latest.data);
    const { company, prefs, today, prefix } = state;
    return {
      type: 'invoice', number: `${prefix}/1`, date: today, dueDate: null, supplyType: 'regular', pos: company.stateCode, reverseCharge: false, docDiscount: 0, roundOffOn: true,
      billTo: { name: 'Sample Customer', address: '12, Sample Street', city: company.city || 'Chennai', pincode: '600001', stateCode: company.stateCode, gstin: '', phone: '' }, shipTo: null,
      refs: prefs.refFields.filter((f) => f.enabled).map((f) => ({ id: f.id, label: f.label, value: '' })),
      lines: [{ itemId: null, ledgerId: null, name: 'Sample item', details: 'Serial no. 12345', kind: 'goods', hsn: '8504', qty: 2, unit: 'nos', rate: 1000, discountPct: 0, gstRate: 18 }],
      terms: prefs.invoiceTerms, notes: '', cancelled: false, refNo: '', refDate: null, against: null,
    };
  }, [latest.data, state]);
  const html = useMemo(
    () => (doc ? documentHtml({ company: state.company, prefs: state.prefs, template: { layout: d.layout, config: d.config }, bank: state.bank, doc }) : ''),
    [doc, d.layout, d.config, state.company, state.prefs, state.bank],
  );
  const settled = useSettled(html, 160);

  const leave = async (): Promise<boolean> => !changed || ask({ title: 'Switch without saving?', body: `Your changes to "${d.name}" will be lost.`, confirm: 'Switch without saving', cancel: 'Stay here', danger: true });
  const pick = async (t: Template) => { if (t.id !== d.id && (await leave())) { setD(toDraft(t)); setChanged(false); setNameError(null); } };
  const freshName = (base: string): string => {
    const names = new Set(state.templates.map((t) => t.name.toLowerCase()));
    for (let n = 2; ; n++) if (!names.has(`${base} ${n}`.toLowerCase())) return `${base} ${n}`;
  };
  const create = async (from: Draft) => {
    if (from.id === d.id ? false : !(await leave())) return;
    setD({ ...from, id: undefined, isDefault: false, name: freshName(from.name) });
    setChanged(true);
  };
  const save = () => run(async () => {
    try {
      const saved = await api.templates.save(d);
      setD(toDraft(saved));
      setChanged(false);
      return saved;
    } catch (e) {
      if (e instanceof ApiError && e.field === 'name') setNameError(errorText(e));
      throw e;
    }
  }, (t) => `Template "${t.name}" saved`);
  const makeDefault = async () => {
    if (!d.id) { set({ isDefault: true }); toast.info('It becomes your usual template when you save.'); return; }
    await run(() => api.templates.setDefault(d.id!), `New documents will use "${d.name}"`);
    setD((x) => ({ ...x, isDefault: true }));
  };
  const remove = async () => {
    if (!d.id) { setD(toDraft(first)); setChanged(false); return; }
    if (!(await ask({ title: `Delete "${d.name}"?`, body: 'Documents that use it will switch to your usual template.', confirm: 'Delete', danger: true }))) return;
    const id = d.id;
    await run(async () => { await api.templates.remove(id); }, 'Template deleted');
  };
  // After a delete, show one that still exists.
  useEffect(() => {
    if (d.id && !state.templates.some((t) => t.id === d.id)) { setD(toDraft(first)); setChanged(false); }
  }, [state.templates, d.id, first]);
  useHotkeys({ 'ctrl+s': () => { if (changed) void save(); } });

  const groups = [...new Set(SHOW_LABELS.map((s) => s.group))];

  return (
    <Page className="studio" title="Invoice templates" subtitle="Each template has its own layout, colours, logo and company name. Choose one when you make an invoice."
      actions={
        <>
          <Button icon={Plus} onClick={() => void create({ name: LAYOUTS.modern.name, layout: 'modern', config: LAYOUTS.modern.config, isDefault: false })}>New template</Button>
          <Button kind="primary" busy={busy} disabled={!changed} hint="Ctrl S" onClick={() => void save()}>Save template</Button>
        </>
      }>
      <div className="template-tabs" role="tablist" aria-label="Templates">
        {state.templates.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={t.id === d.id} onClick={() => void pick(t)}>
            <i style={{ background: t.config.accent }} />{t.name}{t.isDefault && <Star size={13} aria-label="Usual template" />}
          </button>
        ))}
        {!d.id && <button type="button" role="tab" aria-selected><i style={{ background: d.config.accent }} />{d.name} <span className="quiet">(not saved)</span></button>}
      </div>

      <div className="studio-grid">
        <div className="studio-form">
          <Card>
            <Field label="Template name" required error={nameError}><Input value={d.name} maxLength={60} onChange={(e) => set({ name: e.target.value })} /></Field>
            <div className="quick gap-top">
              <Button small icon={Star} disabled={d.isDefault} onClick={() => void makeDefault()}>{d.isDefault ? 'Your usual template' : 'Use as my usual template'}</Button>
              <Button small icon={Copy} onClick={() => void create(d)}>Make a copy</Button>
              <Button small icon={RotateCcw} onClick={() => config(LAYOUTS[d.layout].config)}>Reset</Button>
              <Button small kind="ghost" icon={Trash2} disabled={state.templates.length <= 1 && !!d.id} onClick={() => void remove()}>Delete</Button>
            </div>
          </Card>

          <Card title="Layout">
            <div className="layouts" role="radiogroup" aria-label="Layout">
              {LAYOUT_IDS.map((id) => (
                <button key={id} type="button" role="radio" aria-checked={d.layout === id}
                  onClick={() => {
                    // Keep the branding and colour when only the layout changes.
                    const { companyName, tagline, logo, logoHeight, footer } = d.config;
                    set({ layout: id, config: completeConfig(id, { ...LAYOUTS[id].config, companyName, tagline, logo, logoHeight, footer }) });
                  }}>
                  <span className={`thumb ${id}`} aria-hidden><i /><i /><i /></span>
                  <b>{LAYOUTS[id].name}</b><small>{LAYOUTS[id].about}</small>
                </button>
              ))}
            </div>
            {d.layout === 'letterhead' && (
              <Field label="Blank space at the top (mm)" hint="Measure the printed heading on your letterhead"><NumberInput value={d.config.letterheadSpace} decimals={0} onChange={(letterheadSpace) => config({ letterheadSpace: Math.min(110, letterheadSpace) })} /></Field>
            )}
          </Card>

          <Card title="Logo and company name">
            <ImageBox label="Logo for this template" hint={d.config.logo ? undefined : state.company.logo ? 'Currently uses the logo in Company settings.' : 'No logo yet. Add one here, or in Company settings for every template.'} value={d.config.logo} onChange={(logo) => config({ logo })} />
            <div className="grid2 gap-top">
              <Field label="Company name on this template" span={2} hint={`Leave blank to use ${state.company.name}`}><Input value={d.config.companyName} placeholder={state.company.name} onChange={(e) => config({ companyName: e.target.value })} /></Field>
              <Field label="Tagline" span={2}><Input value={d.config.tagline} placeholder={state.company.tagline || 'For example: UPS sales and service'} onChange={(e) => config({ tagline: e.target.value })} /></Field>
              <Field label={`Logo height: ${d.config.logoHeight} mm`} span={2}><input type="range" min={8} max={40} value={d.config.logoHeight} onChange={(e) => config({ logoHeight: Number(e.target.value) })} /></Field>
            </div>
            {d.config.companyName && <Notice>GST invoices must show the name on your GST registration. If this name is different, include the registered name too.</Notice>}
          </Card>

          <Card title="Colour and text">
            <div className="swatches" role="radiogroup" aria-label="Colour">
              {ACCENTS.map((c) => (
                <button key={c} type="button" role="radio" aria-checked={d.config.accent.toLowerCase() === c} aria-label={c} title={c} style={{ background: c }} onClick={() => config({ accent: c })}>{d.config.accent.toLowerCase() === c && <Tick size={15} />}</button>
              ))}
              <label className={cx('custom', !ACCENTS.includes(d.config.accent.toLowerCase()) && 'on')} title="Choose any colour"><input type="color" aria-label="Choose any colour" value={d.config.accent} onChange={(e) => config({ accent: e.target.value })} /></label>
            </div>
            <div className="grid2 gap-top">
              <Field label="Font"><Select value={d.config.font} onChange={(font) => config({ font })} options={(Object.keys(FONTS) as FontId[]).map((f) => ({ value: f, label: FONTS[f].label }))} /></Field>
              <Field label={`Text size: ${Math.round(d.config.scale * 100)}%`}><input type="range" min={80} max={120} step={2} value={Math.round(d.config.scale * 100)} onChange={(e) => config({ scale: Number(e.target.value) / 100 })} /></Field>
            </div>
          </Card>

          <Card title="Wording">
            <div className="grid2">
              <Field label="Invoice title"><Input value={d.config.invoiceTitle} placeholder="Tax Invoice" onChange={(e) => config({ invoiceTitle: e.target.value })} /></Field>
              <Field label="Item column"><Input value={d.config.itemLabel} onChange={(e) => config({ itemLabel: e.target.value })} /></Field>
              <Field label="Billing heading"><Input value={d.config.billToLabel} onChange={(e) => config({ billToLabel: e.target.value })} /></Field>
              <Field label="Delivery heading"><Input value={d.config.shipToLabel} onChange={(e) => config({ shipToLabel: e.target.value })} /></Field>
              <Field label="Line at the bottom" span={2}><Input value={d.config.footer} onChange={(e) => config({ footer: e.target.value })} /></Field>
            </div>
            {d.config.invoiceTitle && !/tax invoice/i.test(d.config.invoiceTitle) && state.company.gstin && <Notice tone="warn">GST rules require the words "Tax Invoice" on taxable sales.</Notice>}
          </Card>

          <Card title="What to show">
            {groups.map((g) => (
              <fieldset key={g}><legend>{g}</legend>
                {SHOW_LABELS.filter((s) => s.group === g).map((s) => (
                  <Check key={s.key} checked={d.config.show[s.key]} hint={s.hint} onChange={(on) => config({ show: { ...d.config.show, [s.key]: on } })}>{s.label}</Check>
                ))}
              </fieldset>
            ))}
            <p className="quiet">You can change the reference boxes, terms, declaration, stamp and signature in Settings.</p>
          </Card>
        </div>
        <div className="studio-preview"><PagePreview html={settled} label={`${d.name} template`} /></div>
      </div>
    </Page>
  );
}
