import {
  ArrowDown, ArrowUp, BookOpen, Building2, CheckCircle2, Download, ExternalLink, FileSpreadsheet, Files, FolderOpen, HardDriveDownload, Hash, History, Keyboard, Landmark, ListChecks, LockKeyhole,
  Mail, Palette, PenLine, Pencil, Plus, RotateCcw, Trash2, Truck, Upload, type LucideIcon,
} from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { formatDate, fyOf, isISODate, type ISODate } from '@shared/dates';
import { companyPlace, EWAY_FORMAT, ewayLimits } from '@shared/eway';
import { buildFileName, FILE_PRESETS, FILE_TOKENS } from '@shared/filenames';
import { panFromGstin, stateFromGstin, stateName } from '@shared/gst';
import { inr, type Paise } from '@shared/money';
import { formatNumber, formatProblem } from '@shared/numbering';
import type { BackupInfo, Company, Preferences, RefField, SeriesSetting, VoucherType } from '@shared/types';
import { VOUCHERS } from '@shared/vouchers';
import { api, errorText } from '../lib/api';
import { announce } from '../lib/exports';
import { go, useDirty, type Route } from '../lib/router';
import { enterMovesOn, useAction, useApp, useHotkeys, useQuery } from '../lib/state';
import { ask, askText, Dialog, toast } from '../ui/dialogs';
import { ImageBox } from '../ui/images';
import { Button, Card, Check, cx, DateInput, Field, IconButton, Input, Loading, MoneyInput, Notice, NumberInput, Page, Select, TextArea } from '../ui/kit';
import { GstinInput, gstinHint, LedgerForm, StateSelect, useForm } from './forms';

const TABS: { id: string; label: string; icon: LucideIcon; body: () => ReactNode }[] = [
  { id: 'company', label: 'Company', icon: Building2, body: () => <CompanyTab /> },
  { id: 'signature', label: 'Stamp and signature', icon: PenLine, body: () => <SignatureTab /> },
  { id: 'numbers', label: 'Invoice numbers', icon: Hash, body: () => <NumbersTab /> },
  { id: 'invoice', label: 'Invoice details', icon: ListChecks, body: () => <InvoiceTab /> },
  { id: 'files', label: 'File names and folders', icon: Files, body: () => <FilesTab /> },
  { id: 'accounting', label: 'Accounting', icon: BookOpen, body: () => <AccountingTab /> },
  { id: 'eway', label: 'e-Way bill', icon: Truck, body: () => <EwayTab /> },
  { id: 'auditor', label: 'Auditor', icon: Mail, body: () => <AuditorTab /> },
  { id: 'import', label: 'Import from Excel', icon: Upload, body: () => <ImportTab /> },
  { id: 'backup', label: 'Backup and restore', icon: HardDriveDownload, body: () => <BackupTab /> },
  { id: 'companies', label: 'Companies', icon: Landmark, body: () => <CompaniesTab /> },
  { id: 'appearance', label: 'Appearance', icon: Palette, body: () => <AppearanceTab /> },
  { id: 'help', label: 'Shortcuts and help', icon: Keyboard, body: () => <HelpTab /> },
];

export function Settings({ route }: { route: Route }) {
  const { state } = useApp();
  const tab = TABS.find((t) => t.id === route.parts[1]) ?? TABS[0];
  return (
    <Page title="Settings" subtitle={state.company.name} className="settings">
      <div className="settings-grid">
        <nav className="settings-nav" aria-label="Settings">
          {TABS.map((t) => <button key={t.id} type="button" aria-current={t === tab ? 'page' : undefined} onClick={() => void go(`/settings/${t.id}`)}><t.icon size={16} />{t.label}</button>)}
        </nav>
        <div key={`${tab.id}-${state.companyId}`} className="settings-body">{tab.body()}</div>
      </div>
    </Page>
  );
}

/** A form that saves part of the preferences. */
function usePrefs<K extends keyof Preferences>(keys: readonly K[]) {
  const { state, refresh } = useApp();
  const pick = (p: Preferences) => Object.fromEntries(keys.map((k) => [k, p[k]])) as Pick<Preferences, K>;
  const f = useForm(pick(state.prefs));
  const changed = JSON.stringify(f.value) !== JSON.stringify(pick(state.prefs));
  useDirty(changed);
  const save = () => f.submit(async () => {
    const saved = await api.settings.savePrefs(f.value);
    f.setValue(pick(saved));
    await refresh();
    toast.ok('Saved');
  });
  useHotkeys({ 'ctrl+s': () => { if (changed) void save(); } });
  const bar = <SaveBar show={changed} busy={f.busy} onSave={save} onReset={() => f.setValue(pick(state.prefs))} />;
  return { ...f, bar, changed };
}
const SaveBar = ({ show, busy, onSave, onReset }: { show: boolean; busy: boolean; onSave: () => void; onReset: () => void }) => (
  <div className={cx('save-strip', show && 'show')} aria-hidden={!show}>
    <span>You have changes to save</span><Button onClick={onReset} disabled={!show}>Undo</Button><Button kind="primary" busy={busy} disabled={!show} onClick={onSave} hint="Ctrl S">Save</Button>
  </div>
);

/* ------------------------------ Company ------------------------------ */

function CompanyTab() {
  const { state, refresh } = useApp();
  const f = useForm<Company>(state.company);
  const v = f.value;
  const changed = JSON.stringify(v) !== JSON.stringify(state.company);
  useDirty(changed);
  const g = gstinHint(v.gstin);
  const save = () => f.submit(async () => {
    // The stamp and signature are saved on their own page.
    const { signature: _s, stamp: _t, signatory: _n, ...rest } = v;
    f.setValue(await api.settings.saveCompany(rest));
    await refresh();
    toast.ok('Company details saved');
  });
  useHotkeys({ 'ctrl+s': () => { if (changed) void save(); } });
  return (
    <div onKeyDown={enterMovesOn}>
      <Card title="Company details" subtitle="Printed on every invoice">
        <div className="grid2">
          <Field label="Company name" required span={2} error={f.err('name')}><Input value={v.name} onChange={(e) => f.set({ name: e.target.value })} /></Field>
          <Field label="Tagline" span={2}><Input value={v.tagline} placeholder="For example: UPS sales and service" onChange={(e) => f.set({ tagline: e.target.value })} /></Field>
          <Field label="Address" span={2} hint="Each line prints on its own line"><TextArea rows={3} value={v.address} onChange={(e) => f.set({ address: e.target.value })} /></Field>
          <Field label="City"><Input value={v.city} onChange={(e) => f.set({ city: e.target.value })} /></Field>
          <Field label="PIN code"><Input value={v.pincode} maxLength={10} onChange={(e) => f.set({ pincode: e.target.value })} /></Field>
          <Field label="GSTIN" error={f.err('gstin') ?? g.error} hint={v.gstin ? g.hint : 'Without a GSTIN, invoices do not charge GST'}>
            <GstinInput value={v.gstin} onChange={(gstin) => f.set({ gstin, ...(gstin.length === 15 ? { stateCode: stateFromGstin(gstin) || v.stateCode, pan: panFromGstin(gstin) || v.pan } : {}) })} />
          </Field>
          <Field label="State" required error={f.err('stateCode')} hint="Decides between CGST + SGST and IGST"><StateSelect value={v.stateCode} disabled={v.gstin.length === 15 && !g.error} onChange={(stateCode) => f.set({ stateCode })} /></Field>
          <Field label="Phone"><Input value={v.phone} onChange={(e) => f.set({ phone: e.target.value })} /></Field>
          <Field label="Email"><Input type="email" value={v.email} onChange={(e) => f.set({ email: e.target.value })} /></Field>
          <Field label="Website"><Input value={v.website} onChange={(e) => f.set({ website: e.target.value })} /></Field>
          <Field label="PAN"><Input className="mono" value={v.pan} maxLength={10} onChange={(e) => f.set({ pan: e.target.value.toUpperCase() })} /></Field>
          <Field label="Udyam (MSME) number" span={2}><Input value={v.udyam} onChange={(e) => f.set({ udyam: e.target.value })} /></Field>
        </div>
      </Card>
      <Card title="Logo" subtitle="Used on every template. A template can also have its own logo.">
        <ImageBox label="Company logo" hint="PNG, JPG, WebP or SVG. A transparent background looks best." value={v.logo} onChange={(logo) => f.set({ logo })} />
      </Card>
      <SaveBar show={changed} busy={f.busy} onSave={save} onReset={() => f.setValue(state.company)} />
    </div>
  );
}

/* ------------------------------ Stamp, signature and digital certificate ------------------------------ */

function SignatureTab() {
  const { state } = useApp();
  const { run } = useAction();
  const { company, prefs } = state;
  const [signatory, setSignatory] = useState(company.signatory);
  const certs = useQuery(() => api.settings.certificates(), []);
  useDirty(signatory !== company.signatory);
  const saved = (patch: Partial<Company>, message: string) => run(() => api.settings.saveCompany(patch), message);
  const known = certs.data?.some((c) => c.thumbprint === prefs.signCert);

  return (
    <>
      <Card title="Stamp and signature" subtitle="Printed above the signatory name on invoices. They save as soon as you choose them.">
        <div className="image-pair">
          <ImageBox ink label="Company stamp" hint="One picture of the stamp and signature together works too." value={company.stamp} onChange={(stamp) => void saved({ stamp }, stamp ? 'Stamp saved' : 'Stamp removed')} />
          <ImageBox ink draw label="Signature" hint="Choose a photo of your signature, or draw it here." value={company.signature} onChange={(signature) => void saved({ signature }, signature ? 'Signature saved' : 'Signature removed')} />
        </div>
        <div className="inline-form">
          <Field label="Text under the signature"><Input value={signatory} maxLength={60} onChange={(e) => setSignatory(e.target.value)} /></Field>
          <Button disabled={signatory === company.signatory} onClick={() => void saved({ signatory }, 'Saved')}>Save</Button>
        </div>
        <p className="quiet">Each template can show or hide the stamp and signature.</p>
      </Card>

      <Card title="Digital signature certificate (DSC)" subtitle="Optional. It locks a PDF, so any change made later can be seen.">
        {!certs.data ? <Loading /> : certs.data.length === 0 ? (
          <Notice action={<Button small icon={RotateCcw} onClick={certs.reload}>Look again</Button>}>No signing certificate was found in Windows. If yours is on a USB token, install its software, plug it in, and look again.</Notice>
        ) : (
          <>
            <Field label="Certificate" hint="Windows asks for your token PIN each time. This software never sees it.">
              <Select value={known ? prefs.signCert : ''} placeholder="Do not use a certificate" onChange={(signCert) => void run(() => api.settings.savePrefs({ signCert, ...(signCert ? {} : { signAlways: false }) }), 'Saved')}
                options={certs.data.map((c) => ({ value: c.thumbprint, label: `${c.subject} (from ${c.issuer}, ${c.expired ? 'expired' : 'valid to'} ${formatDate(c.expires)})` }))} />
            </Field>
            {prefs.signCert && !known && <Notice tone="warn">The certificate you chose is not available. If it is on a USB token, plug it in.</Notice>}
            <Check checked={prefs.signAlways} disabled={!known} onChange={(signAlways) => void run(() => api.settings.savePrefs({ signAlways }), 'Saved')} hint="If this is off, use More > Digitally signed PDF on an invoice">Sign every invoice PDF</Check>
            <p className="quiet">For others to see the signature as trusted, use a certificate from a licensed Indian authority such as eMudhra or Capricorn. The stamp above is a picture, not a digital signature.</p>
          </>
        )}
      </Card>
    </>
  );
}

/* ------------------------------ Numbering ------------------------------ */

function NumbersTab() {
  const { state } = useApp();
  const list = useQuery<SeriesSetting[]>(() => api.settings.series(state.today), [state.today]);
  return (
    <Card title="Automatic numbers" subtitle={`Each new document takes the next number. Numbers start again from 1 every 1 April. These are for FY ${fyOf(state.today)}.`} flush>
      {!list.data ? <Loading /> : (
        <div className="series">
          <div className="series-row head"><span>Document</span><span>Format</span><span>Next number</span><span>Next document</span><span /></div>
          {list.data.map((s) => <SeriesRow key={s.type} series={s} today={state.today} />)}
        </div>
      )}
      <div className="pad quiet">
        <b>{'{N}'}</b> is the running number, and <b>{'{N3}'}</b> makes it 3 digits (007). <b>{'{FY}'}</b> is {formatNumber('{FY}', fyOf(state.today), 1, state.today)}, <b>{'{FYFULL}'}</b> is {fyOf(state.today)}. You can also use <b>{'{YYYY}'}</b>, <b>{'{YY}'}</b> and <b>{'{MM}'}</b>.
        GST invoice, credit note, debit note and challan numbers can have up to 16 characters: letters, numbers, / and -.
      </div>
    </Card>
  );
}

function SeriesRow({ series: s, today }: { series: SeriesSetting; today: ISODate }) {
  const { refresh } = useApp();
  const [format, setFormat] = useState(s.format);
  const [next, setNext] = useState(s.next);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { setFormat(s.format); setNext(s.next); }, [s.format, s.next]);
  const meta = VOUCHERS[s.type as VoucherType];
  const changed = format !== s.format || next !== s.next;
  const problem = formatProblem(format, meta.gstNumber);
  const save = async () => {
    setBusy(true);
    try {
      const r = await api.settings.saveSeries(s.type, today, format, next);
      setError('');
      await refresh();
      toast.ok(`The next ${meta.label.toLowerCase()} will be ${r.preview}`);
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };
  return (
    <div className={cx('series-row', (problem || error) && 'bad')}>
      <b>{meta.label}</b>
      <Input aria-label={`Format for ${meta.plural}`} className="mono" value={format} maxLength={40} onChange={(e) => { setFormat(e.target.value); setError(''); }} />
      <NumberInput aria-label={`Next number for ${meta.plural}`} decimals={0} value={next} onChange={(n) => { setNext(n); setError(''); }} />
      <span className="mono strong">{problem ? '' : formatNumber(format, fyOf(today), next, today)}</span>
      <span className="series-save">{changed ? <Button small kind="primary" busy={busy} disabled={!!problem} onClick={() => void save()}>Save</Button> : s.type === 'invoice' ? <Button small busy={busy} onClick={() => void save()}>This is right</Button> : null}</span>
      {(problem || error) && <div className="field-error series-error">{problem || error}</div>}
    </div>
  );
}

/* ------------------------------ Invoice details ------------------------------ */

function InvoiceTab() {
  const { masters, state } = useApp();
  const f = usePrefs(['roundOff', 'creditDays', 'quoteDays', 'invoiceTerms', 'quotationTerms', 'declaration', 'invoiceBankId'] as const);
  const v = f.value;
  const [fields, setFields] = useState(false);
  const [bank, setBank] = useState<number | 'new' | null>(null);
  const banks = masters.ledgers.filter((l) => l.grp === 'bank' || l.grp === 'bank_od');
  const chosen = banks.find((b) => b.id === v.invoiceBankId);
  return (
    <>
      <Card title="Bank account printed on invoices" actions={<Button small icon={Plus} onClick={() => setBank('new')}>Add bank account</Button>}>
        <div className="inline-form">
          <Field label="Account" hint={chosen ? (chosen.accountNo ? `${chosen.accountName}, A/c ${chosen.accountNo}, ${chosen.ifsc}${chosen.upiId ? `, UPI ${chosen.upiId}` : '. Add a UPI ID to print a payment QR code.'}` : 'This account has no account number yet, so nothing is printed.') : 'Add your bank account'}>
            <Select value={v.invoiceBankId ? String(v.invoiceBankId) : ''} placeholder="First bank account" onChange={(x) => f.set({ invoiceBankId: Number(x) || null })} options={banks.map((b) => ({ value: String(b.id), label: b.name }))} />
          </Field>
          {chosen && <Button icon={Pencil} onClick={() => setBank(chosen.id)}>Edit details</Button>}
        </div>
      </Card>
      <Card title="Reference boxes" subtitle="The boxes at the top of the invoice, such as Buyer's Ref. and Delivery Note" actions={<Button small icon={ListChecks} onClick={() => setFields(true)}>Edit boxes</Button>}>
        <p>{state.prefs.refFields.filter((x) => x.enabled).map((x) => x.label).join(', ') || 'None are switched on.'}</p>
      </Card>
      <Card title="Usual settings" subtitle="You can change these on each document">
        <div className="grid2">
          <Field label="Customers pay within (days)" error={f.err('creditDays')} hint="Sets the due date. A customer can have their own."><NumberInput decimals={0} value={v.creditDays} onChange={(creditDays) => f.set({ creditDays })} /></Field>
          <Field label="Quotations are valid for (days)" error={f.err('quoteDays')}><NumberInput decimals={0} value={v.quoteDays} onChange={(quoteDays) => f.set({ quoteDays })} /></Field>
          <div className="span2"><Check checked={v.roundOff} onChange={(roundOff) => f.set({ roundOff })}>Round the total to the nearest rupee</Check></div>
          <Field label="Invoice terms and conditions" span={2}><TextArea rows={4} value={v.invoiceTerms} onChange={(e) => f.set({ invoiceTerms: e.target.value })} /></Field>
          <Field label="Quotation terms and conditions" span={2}><TextArea rows={4} value={v.quotationTerms} onChange={(e) => f.set({ quotationTerms: e.target.value })} /></Field>
          <Field label="Declaration" span={2}><TextArea rows={3} value={v.declaration} onChange={(e) => f.set({ declaration: e.target.value })} /></Field>
        </div>
      </Card>
      {f.bar}
      {fields && <RefFieldsDialog onClose={() => setFields(false)} onSaved={() => setFields(false)} />}
      {bank && <LedgerForm grp="bank" ledger={bank === 'new' ? undefined : banks.find((b) => b.id === bank)} onClose={() => setBank(null)} onSaved={() => setBank(null)} />}
    </>
  );
}

let fieldKey = 1;
/** Add, rename, hide, reorder or delete the reference boxes on invoices. */
export function RefFieldsDialog({ onClose, onSaved }: { onClose: () => void; onSaved: (fields: RefField[]) => void }) {
  const { state, refresh } = useApp();
  const [list, setList] = useState<RefField[]>(state.prefs.refFields);
  const [busy, setBusy] = useState(false);
  const set = (i: number, patch: Partial<RefField>) => setList(list.map((f, k) => (k === i ? { ...f, ...patch } : f)));
  const move = (i: number, by: number) => {
    const next = [...list];
    const [x] = next.splice(i, 1);
    next.splice(i + by, 0, x);
    setList(next);
  };
  const save = async () => {
    setBusy(true);
    try {
      const saved = await api.settings.savePrefs({ refFields: list });
      await refresh();
      toast.ok('Reference boxes saved');
      onSaved(saved.refFields);
    } catch (e) { toast.error(errorText(e)); } finally { setBusy(false); }
  };
  return (
    <Dialog width={760} title="Reference boxes" subtitle="New documents use these. Documents you have already saved keep their own boxes." onClose={onClose} onSave={() => void save()} busy={busy} footer={
      <><Button icon={Plus} onClick={() => setList([...list, { id: `custom-${Date.now()}-${fieldKey++}`, label: '', enabled: true, defaultValue: '' }])}>Add a box</Button><span className="push" /><Button onClick={onClose}>Cancel</Button><Button kind="primary" busy={busy} onClick={() => void save()}>Save boxes</Button></>
    }>
      <div className="ref-fields">
        <div className="ref-row head"><span>Show</span><span>Name</span><span>Usual value</span><span /></div>
        {list.map((f, i) => (
          <div key={f.id} className="ref-row">
            <input type="checkbox" aria-label={`Show ${f.label || 'this box'}`} checked={f.enabled} onChange={(e) => set(i, { enabled: e.target.checked })} />
            <Input aria-label="Name" value={f.label} maxLength={60} placeholder="For example: Vehicle No." autoFocus={f.label === '' && i === list.length - 1} onChange={(e) => set(i, { label: e.target.value })} />
            <Input aria-label="Usual value" value={f.defaultValue} maxLength={200} placeholder="Blank" onChange={(e) => set(i, { defaultValue: e.target.value })} />
            <span className="row-actions">
              <IconButton icon={ArrowUp} size={15} label="Move up" disabled={i === 0} onClick={() => move(i, -1)} />
              <IconButton icon={ArrowDown} size={15} label="Move down" disabled={i === list.length - 1} onClick={() => move(i, 1)} />
              <IconButton icon={Trash2} size={15} label={`Delete ${f.label}`} onClick={() => setList(list.filter((_, k) => k !== i))} />
            </span>
          </div>
        ))}
        {!list.length && <p className="quiet">No boxes. Add one below.</p>}
      </div>
    </Dialog>
  );
}

/* ------------------------------ File names and folders ------------------------------ */

function FilesTab() {
  const { state } = useApp();
  const f = usePrefs(['filePattern', 'exportFolder', 'openAfterExport'] as const);
  const v = f.value;
  const example = (number: string) => buildFileName(v.filePattern, { number, party: 'Example Hospital', date: state.today, fy: fyOf(state.today), item: '5 kVA Online UPS', type: 'Invoice', totalRupees: 106200 });
  const next = useQuery(() => api.settings.nextNumber('invoice', state.today), []);
  return (
    <>
      <Card title="File names" subtitle="Each invoice saves under its own name. Existing files are never overwritten: a second copy gets (2) at the end.">
        <div className="presets">{FILE_PRESETS.map((p) => <Button key={p.pattern} small className={cx(p.pattern === v.filePattern && 'on')} onClick={() => f.set({ filePattern: p.pattern })}>{p.label}</Button>)}</div>
        <Field label="Name pattern"><Input className="mono" value={v.filePattern} maxLength={120} onChange={(e) => f.set({ filePattern: e.target.value })} /></Field>
        <div className="tokens">{FILE_TOKENS.map((t) => <button key={t.token} type="button" title={t.meaning} onClick={() => f.set({ filePattern: `${v.filePattern}${v.filePattern && !/[_\- ]$/.test(v.filePattern) ? '_' : ''}${t.token}` })}><code>{t.token}</code> {t.meaning}</button>)}</div>
        <p className="example">Your next invoice: <b>{example(next.data ?? 'SPS/26-27/76')}.pdf</b></p>
        {!/\{number\}/.test(v.filePattern) && <Notice>Without the invoice number, two invoices can get similar names. They will still be saved separately.</Notice>}
      </Card>
      <Card title="Where files are saved" subtitle="In folders by year and type, such as FY 2026-27 > Invoices">
        <p className="path">{v.exportFolder || state.exportFolder}</p>
        <div className="quick">
          <Button small icon={FolderOpen} onClick={async () => { const x = await api.app.chooseFolder('Choose where to save files', v.exportFolder || state.exportFolder); if (x) f.set({ exportFolder: x }); }}>Choose another folder</Button>
          {v.exportFolder && <Button small icon={RotateCcw} onClick={() => f.set({ exportFolder: '' })}>Use Documents</Button>}
          <Button small kind="ghost" onClick={() => void api.app.openFolder('exports').catch((e) => toast.error(errorText(e)))}>Open this folder</Button>
        </div>
        <div className="gap-top"><Check checked={v.openAfterExport} onChange={(openAfterExport) => f.set({ openAfterExport })}>Open each file after saving it</Check></div>
      </Card>
      {f.bar}
    </>
  );
}

/* ------------------------------ Accounting ------------------------------ */

function AccountingTab() {
  const { state } = useApp();
  const { run } = useAction();
  const f = usePrefs(['booksFrom', 'stockMode'] as const);
  const v = f.value;
  const [lock, setLock] = useState<ISODate | ''>(state.prefs.lockDate);
  const setLockDate = async (date: ISODate | '') => {
    const ok = date
      ? await ask({ title: `Lock the books up to ${formatDate(date)}?`, body: 'Entries up to this date cannot be added, changed or deleted until you move the lock.', confirm: 'Lock the books' })
      : await ask({ title: 'Remove the lock?', body: 'Older entries can be changed again. If these figures are already with your auditor, tell them about any changes. The Edit Log records them all.', confirm: 'Remove the lock', danger: true });
    if (ok && (await run(() => api.settings.savePrefs({ lockDate: date }), date ? `Books locked up to ${formatDate(date)}` : 'Lock removed')) && !date) setLock('');
  };
  return (
    <>
      <Card title={<><LockKeyhole size={16} className="inline" /> Lock finished periods</>} subtitle="Use this once your auditor has finished with a period, so nothing in it changes by mistake.">
        <div className="inline-form">
          <Field label="Lock up to" hint={state.prefs.lockDate ? `Now locked up to ${formatDate(state.prefs.lockDate)}` : 'Not locked'}><DateInput value={lock} max={state.today} onChange={setLock} /></Field>
          <Button kind="primary" disabled={!isISODate(lock) || lock === state.prefs.lockDate} onClick={() => void setLockDate(lock)}>Lock</Button>
          {state.prefs.lockDate && <Button onClick={() => void setLockDate('')}>Remove the lock</Button>}
        </div>
      </Card>
      <Card title="Books start from" subtitle="Opening balances and opening stock are as on this date. Normally it is 1 April.">
        <div className="inline-form"><Field label="Start date" error={f.err('booksFrom')}><DateInput value={v.booksFrom} onChange={(x) => x && f.set({ booksFrom: x })} /></Field><Button onClick={() => void go('/openings')}>Opening balances</Button></div>
      </Card>
      <Card title="Closing stock" subtitle="Gross profit = sales - opening stock - purchases - direct costs + closing stock">
        <div className="choices">
          <label className={cx(v.stockMode === 'auto' && 'on')}><input type="radio" name="stock" checked={v.stockMode === 'auto'} onChange={() => f.set({ stockMode: 'auto' })} /><span><b>Count automatically</b><small>Purchases add stock and invoices reduce it. Valued at average cost. Works for items with "Keep count" switched on.</small></span></label>
          <label className={cx(v.stockMode === 'manual' && 'on')}><input type="radio" name="stock" checked={v.stockMode === 'manual'} onChange={() => f.set({ stockMode: 'manual' })} /><span><b>Type in the value</b><small>You enter what your stock is worth, for example at each month end.</small></span></label>
        </div>
      </Card>
      {state.prefs.stockMode === 'manual' && <StockValues />}
      {f.bar}
    </>
  );
}

function StockValues() {
  const { state } = useApp();
  const { run } = useAction();
  const [date, setDate] = useState<ISODate | ''>(state.today);
  const [value, setValue] = useState<Paise>(0);
  const list = useQuery(() => api.masters.stockValues(), []);
  return (
    <Card title="Stock values" subtitle={`For opening stock, use the day before ${formatDate(state.prefs.booksFrom)}. Each value is used until the next one.`}>
      <div className="inline-form">
        <Field label="At the end of"><DateInput value={date} onChange={setDate} /></Field>
        <Field label="Stock is worth"><MoneyInput value={value} onChange={setValue} /></Field>
        <Button kind="primary" disabled={!date} onClick={() => run(() => api.masters.saveStockValue(date, value), 'Stock value saved').then(() => setValue(0))}>Save</Button>
      </div>
      <ul className="plain-list">
        {list.data?.map((s) => <li key={s.date}><span>{formatDate(s.date)}</span><span><b>{inr(s.value)}</b> <IconButton icon={Trash2} size={14} label={`Delete the value for ${formatDate(s.date)}`} onClick={() => run(() => api.masters.removeStockValue(s.date), 'Deleted')} /></span></li>)}
      </ul>
    </Card>
  );
}

/* ------------------------------ e-Way bill ------------------------------ */

function EwayTab() {
  const { state } = useApp();
  const f = usePrefs(['ewayRemind', 'ewayInside', 'ewayOutside'] as const);
  const v = f.value;
  const home = state.company.stateCode;
  const limits = ewayLimits(v, home);
  const place = companyPlace(state.company);
  const missing = [!state.company.gstin && 'GSTIN', !place.address && 'address', !place.place && 'city', !place.pincode && 'PIN code'].filter(Boolean);
  return (
    <>
      {missing.length > 0 && <Notice tone="warn" action={<Button small onClick={() => void go('/settings/company')}>Company details</Button>}>Your {missing.join(', ')} {missing.length === 1 ? 'is' : 'are'} missing. The e-Way bill portal needs {missing.length === 1 ? 'it' : 'them'}.</Notice>}
      <Card title="When an e-Way bill is needed" subtitle="Goods worth more than this, with GST. Services and goods at 0% GST are not counted.">
        <div className="grid2">
          <Field label="Going to another state" error={f.err('ewayOutside')} hint="The limit everywhere in India is ₹50,000"><MoneyInput value={limits.outside} onChange={(x) => f.set({ ewayOutside: x })} /></Field>
          <Field label={`Moving inside ${stateName(home) || 'your state'}`} error={f.err('ewayInside')} hint={home === '33' ? 'Tamil Nadu: ₹1,00,000. Check with your auditor if it has changed.' : 'Each state sets its own limit. Ask your auditor for yours.'}><MoneyInput value={limits.inside} onChange={(x) => f.set({ ewayInside: x })} /></Field>
        </div>
        <div className="gap-top"><Check checked={v.ewayRemind} onChange={(ewayRemind) => f.set({ ewayRemind })}>Remind me on the dashboard</Check></div>
      </Card>
      <Card title="How it works">
        <ol className="how">
          <li><span>Open an invoice or challan and press <b>Make the e-Way bill file</b>. Every field is checked before the file is saved.</span></li>
          <li><span>Sign in to the government portal, choose <b>e-Waybill &gt; Generate Bulk</b>, and upload the file.</span></li>
          <li><span>Enter the number it gives. It prints on the invoice, and the report <button type="button" className="link" onClick={() => void go('/report/eway-bills')}>e-Way Bills</button> keeps the list.</span></li>
        </ol>
        <Button small icon={ExternalLink} onClick={() => void api.eway.openPortal().catch((e) => toast.error(errorText(e)))}>Open the portal</Button>
      </Card>
      <Card title="Good to know">
        <ul className="notes big">
          <li>The file has the format the portal published on 23-11-2026 (version {EWAY_FORMAT}). The software does not sign in or send anything by itself.</li>
          <li>If your turnover has been above ₹5 crore in any year, e-Invoice applies to you. The portal then refuses this file for sales to registered buyers, and you make both together on the e-Invoice portal.</li>
          <li>An e-Way bill cannot be edited. Within 24 hours you can cancel it on the portal and make a new one.</li>
        </ul>
      </Card>
      {f.bar}
    </>
  );
}

/* ------------------------------ Auditor ------------------------------ */

function AuditorTab() {
  const f = usePrefs(['auditorName', 'auditorEmail', 'auditorPhone'] as const);
  const v = f.value;
  return (
    <>
      <Card title="Your auditor" subtitle="Used when you email the auditor pack" actions={<Button small onClick={() => void go('/auditor')}>Open the auditor pack</Button>}>
        <div className="grid2" onKeyDown={enterMovesOn}>
          <Field label="Name or firm" span={2}><Input value={v.auditorName} onChange={(e) => f.set({ auditorName: e.target.value })} /></Field>
          <Field label="Email" error={f.err('auditorEmail')}><Input type="email" value={v.auditorEmail} onChange={(e) => f.set({ auditorEmail: e.target.value.trim() })} /></Field>
          <Field label="Phone"><Input value={v.auditorPhone} onChange={(e) => f.set({ auditorPhone: e.target.value })} /></Field>
        </div>
      </Card>
      {f.bar}
    </>
  );
}

/* ------------------------------ Import ------------------------------ */

type Checked = NonNullable<Awaited<ReturnType<typeof api.importer.check>>>;

function ImportTab() {
  const { state, refresh } = useApp();
  const [checked, setChecked] = useState<Checked | null>(null);
  const [busy, setBusy] = useState('');
  const work = async (name: string, job: () => Promise<void>) => {
    if (busy) return;
    setBusy(name);
    try { await job(); } catch (e) { toast.error(errorText(e)); } finally { setBusy(''); }
  };
  const r = checked?.result;
  const counts = r ? ([['customers', r.customers], ['suppliers', r.suppliers], ['items', r.items], ['invoices', r.sales], ['purchase bills', r.purchases], ['receipts', r.receipts], ['payments', r.payments]] as const).filter(([, n]) => n > 0) : [];
  const total = counts.reduce((n, [, c]) => n + c, 0);

  return (
    <>
      <Card title="Bring in your earlier records" subtitle="Customers, suppliers, items, past invoices and purchase bills">
        <ol className="how">
          <li><span>Save the blank sheet and fill in the parts you need. The first page explains how.</span>
            <Button icon={Download} busy={busy === 'template'} onClick={() => work('template', async () => announce(await api.importer.template(), 'xlsx', state, true))}>Save the blank sheet</Button></li>
          <li><span>Choose the filled sheet. Everything is checked first, and nothing is saved yet.</span>
            <Button kind="primary" icon={FileSpreadsheet} busy={busy === 'check'} onClick={() => work('check', async () => { const c = await api.importer.check(); if (c) setChecked(c); })}>Choose and check</Button></li>
        </ol>
        <p className="quiet">For the full year's turnover, include every invoice from {formatDate(state.prefs.booksFrom)}. Anything already in your books is skipped, so you can import the same file again.</p>
      </Card>
      {checked && r && (
        <Card title={checked.name} actions={r.errors.length > 0 && <Button small icon={RotateCcw} busy={busy === 'check'} onClick={() => work('check', async () => { const c = await api.importer.check(checked.file); if (c) setChecked(c); })}>Check again</Button>}>
          {r.errors.length > 0 ? (
            <>
              <Notice tone="bad">{r.errors.length === 500 ? 'At least 500 rows need' : `${r.errors.length} row${r.errors.length === 1 ? ' needs' : 's need'}`} fixing. Correct {r.errors.length === 1 ? 'it' : 'them'} in Excel, save the file, and check again. Nothing has been imported.</Notice>
              <div className="table-wrap issues">
                <table className="table compact"><thead><tr><th>Sheet</th><th>Row</th><th>What to fix</th></tr></thead><tbody>{r.errors.map((x, i) => <tr key={i}><td>{x.sheet}</td><td>{x.row}</td><td>{x.message}</td></tr>)}</tbody></table>
              </div>
            </>
          ) : total === 0 ? <Notice>Everything in this file is already in your books.</Notice> : (
            <>
              <Notice tone="good"><CheckCircle2 size={15} className="inline" /> No mistakes found. This will add {counts.map(([name, n]) => `${n} ${name}`).join(', ')}.</Notice>
              <Button kind="primary" icon={Upload} busy={busy === 'run'} onClick={() => work('run', async () => {
                const done = await api.importer.run(checked.file);
                await refresh();
                setChecked(null);
                const parts = ([[done.sales, 'invoice'], [done.purchases, 'purchase bill'], [done.customers, 'customer'], [done.suppliers, 'supplier'], [done.items, 'item']] as const)
                  .filter(([n]) => n > 0).map(([n, what]) => `${n} ${what}${n === 1 ? '' : 's'}`);
                toast.ok(`Imported ${parts.join(', ')}`, [{ label: 'Open dashboard', run: () => void go('/') }]);
              })}>Import now</Button>
              <p className="quiet">A backup is made first.</p>
            </>
          )}
          {r.skipped.length > 0 && <details><summary>{r.skipped.length} already in your books (skipped)</summary><ul className="notes">{r.skipped.slice(0, 200).map((x, i) => <li key={i}>{x.sheet}, row {x.row}: {x.message}</li>)}</ul></details>}
        </Card>
      )}
    </>
  );
}

/* ------------------------------ Backup ------------------------------ */

function BackupTab() {
  const { state, refresh } = useApp();
  const { run, busy } = useAction();
  const f = usePrefs(['backupFolder', 'backupFolder2', 'backupKeep'] as const);
  const v = f.value;
  const list = useQuery<BackupInfo[]>(() => api.backup.list(), []);
  const [all, setAll] = useState(false);
  const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  const folder = async (key: 'backupFolder' | 'backupFolder2', title: string) => { const x = await api.app.chooseFolder(title, v[key] || state.backupFolder); if (x) f.set({ [key]: x }); };

  const restore = async (b?: BackupInfo) => {
    const typed = await askText({
      title: b ? `Restore the backup from ${when(b.at)}?` : 'Restore from a backup file?', danger: true, confirm: 'Restore', cancel: 'Keep my current books',
      body: <><p>This replaces the books of <b>{state.company.name}</b> with the backup. Entries made after that backup will no longer be there.</p><p>Your current books are backed up first, so you can go back.</p></>,
      input: { label: 'Type RESTORE to continue', mustEqual: 'restore' },
    });
    if (typed === null) return;
    const r = await run(() => api.backup.restore(b?.file), (x) => (x ? 'Backup restored' : null));
    if (r) { await refresh(); void go('/'); }
  };
  return (
    <>
      <Card title="Automatic backups" subtitle={state.demo ? 'The demo company is not backed up.' : state.lastBackup ? `Last backup: ${when(state.lastBackup)}` : 'The first backup is made when you close the software.'}
        actions={<><Button small busy={busy} onClick={() => run(() => api.backup.now(), (r) => { for (const p of r.problems) toast.error(p); return r.files.length ? 'Backup made' : null; })}>Back up now</Button><Button small onClick={() => void api.app.openFolder('backups').catch((e) => toast.error(errorText(e)))}>Open folder</Button></>}>
        <p>Your books are copied when the software starts or closes, and every hour while you work, if anything has changed. Attached bills are copied too.</p>
        <Notice tone="warn">Backups on this computer cannot help if its disk fails. Add a second folder on Google Drive, OneDrive or a pen drive.</Notice>
        <div className="grid2">
          <Field label="Main backup folder" span={2}><div className="path-row"><span className="path">{v.backupFolder || state.backupFolder}</span><Button small onClick={() => void folder('backupFolder', 'Main backup folder')}>Change</Button>{v.backupFolder && <Button small kind="ghost" onClick={() => f.set({ backupFolder: '' })}>Use Documents</Button>}</div></Field>
          <Field label="Second backup folder" span={2}><div className="path-row"><span className="path">{v.backupFolder2 || 'Not set'}</span><Button small onClick={() => void folder('backupFolder2', 'Second backup folder')}>{v.backupFolder2 ? 'Change' : 'Choose'}</Button>{v.backupFolder2 && <Button small kind="ghost" onClick={() => f.set({ backupFolder2: '' })}>Remove</Button>}</div></Field>
          <Field label="Keep the newest" hint="Older automatic copies are removed"><NumberInput decimals={0} value={v.backupKeep} onChange={(backupKeep) => f.set({ backupKeep })} /></Field>
        </div>
      </Card>
      <Card title="Full backup" subtitle="One ZIP file with your books, settings and attached bills. Use it to keep a safe copy or move to another computer.">
        <div className="quick">
          <Button icon={HardDriveDownload} busy={busy} onClick={() => run(() => api.backup.full(), (x) => (x ? 'Full backup saved' : null))}>Save a full backup</Button>
          <Button icon={RotateCcw} onClick={() => void restore()}>Restore from a file</Button>
        </div>
      </Card>
      <Card flush title="Restore an earlier copy">
        {!list.data ? <Loading /> : list.data.length === 0 ? <p className="quiet pad">No backups yet.</p> : (
          <>
            <table className="table compact"><tbody>
              {list.data.slice(0, all ? 500 : 8).map((b) => (
                <tr key={b.file}><td>{when(b.at)}</td><td>{b.kind === 'full' ? 'Full backup' : /before/.test(b.name) ? 'Safety copy' : 'Automatic'}</td><td className="quiet">{b.name}</td><td className="r">{Math.max(1, Math.round(b.size / 1024)).toLocaleString('en-IN')} KB</td><td className="row-actions"><Button small onClick={() => void restore(b)}>Restore</Button></td></tr>
              ))}
            </tbody></table>
            {!all && list.data.length > 8 && <div className="more"><Button small onClick={() => setAll(true)}>Show all {list.data.length}</Button></div>}
          </>
        )}
      </Card>
      {f.bar}
    </>
  );
}

/* ------------------------------ Companies ------------------------------ */

function CompaniesTab() {
  const { state } = useApp();
  const { run, busy } = useAction();
  const [form, setForm] = useState(false);
  const open = async (id: string, name: string) => { if (await run(() => api.companies.open(id), `Opened ${name}`)) void go('/'); };
  const remove = async (id: string, name: string, demo: boolean) => {
    const ok = demo
      ? await ask({ title: 'Delete the demo company?', body: 'Its made-up data will be erased. Your real companies are not affected.', confirm: 'Delete', danger: true })
      : (await askText({ title: `Remove ${name}?`, body: 'It disappears from this list. Its books are moved to a "Removed companies" folder and not erased.', input: { label: 'Type the company name to continue', mustEqual: name }, confirm: 'Remove', danger: true })) !== null;
    if (ok) await run(() => api.companies.remove(id), (r) => (r.keptAt ? `${name} removed. Its books are kept in ${r.keptAt}` : `${name} deleted`));
  };
  return (
    <>
      <Card flush title="Your companies" subtitle="Each company has its own books, numbers, templates and backups." actions={<Button small icon={Plus} onClick={() => setForm(true)}>New company</Button>}>
        <table className="table"><tbody>
          {state.companies.map((c) => (
            <tr key={c.id} className={cx(c.current && 'now')}>
              <td><b>{c.name}</b>{c.demo && <span className="pill warn"><i />Demo</span>}</td>
              <td className="row-actions">{c.current ? <span className="quiet">Open now</span> : <Button small busy={busy} onClick={() => void open(c.id, c.name)}>Open</Button>}
                <IconButton icon={Trash2} size={15} label={`Remove ${c.name}`} disabled={state.companies.length === 1} onClick={() => void remove(c.id, c.name, c.demo)} /></td>
            </tr>
          ))}
        </tbody></table>
      </Card>
      {!state.companies.some((c) => c.demo) && (
        <Card title="Try it with made-up data" subtitle="Creates a separate demo company with about a year of sample invoices, purchases and payments. Your real books are not touched.">
          <Button busy={busy} onClick={async () => { if (await run(() => api.companies.demo(), 'Demo company ready')) void go('/'); }}>Open a demo company</Button>
        </Card>
      )}
      {form && <NewCompany onClose={() => setForm(false)} />}
    </>
  );
}

function NewCompany({ onClose }: { onClose: () => void }) {
  const { refresh } = useApp();
  const f = useForm({ name: '', gstin: '', stateCode: '', address: '', city: '', pincode: '', phone: '' });
  const v = f.value;
  const g = gstinHint(v.gstin);
  const save = () => f.submit(async () => {
    await api.companies.create(v);
    await refresh();
    onClose();
    toast.ok(`${v.name} is ready`);
    void go('/');
  });
  return (
    <Dialog title="New company" onClose={onClose} onSave={() => void save()} busy={f.busy} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" busy={f.busy} onClick={() => void save()}>Create company</Button></>}>
      <div className="grid2" onKeyDown={enterMovesOn}>
        <Field label="Company name" required span={2} error={f.err('name')}><Input autoFocus value={v.name} onChange={(e) => f.set({ name: e.target.value })} /></Field>
        <Field label="GSTIN" error={f.err('gstin') ?? g.error} hint={g.hint}><GstinInput value={v.gstin} onChange={(gstin) => f.set({ gstin, ...(gstin.length === 15 && stateFromGstin(gstin) ? { stateCode: stateFromGstin(gstin) } : {}) })} /></Field>
        <Field label="State" required error={f.err('stateCode')}><StateSelect value={v.stateCode} onChange={(stateCode) => f.set({ stateCode })} /></Field>
        <Field label="Address" span={2}><TextArea rows={3} value={v.address} onChange={(e) => f.set({ address: e.target.value })} /></Field>
        <Field label="City"><Input value={v.city} onChange={(e) => f.set({ city: e.target.value })} /></Field>
        <Field label="Phone"><Input value={v.phone} onChange={(e) => f.set({ phone: e.target.value })} /></Field>
      </div>
    </Dialog>
  );
}

/* ------------------------------ Appearance and help ------------------------------ */

function AppearanceTab() {
  const { state } = useApp();
  const { run } = useAction();
  const save = (patch: Partial<Preferences>) => run(() => api.settings.savePrefs(patch));
  return (
    <Card title="Appearance">
      <div className="choices">
        {([['light', 'Light', 'Best in a bright office'], ['dark', 'Dark', 'Easier on the eyes at night'], ['system', 'Same as Windows', 'Follows your Windows setting']] as const).map(([value, label, about]) => (
          <label key={value} className={cx(state.prefs.theme === value && 'on')}><input type="radio" name="theme" checked={state.prefs.theme === value} onChange={() => void save({ theme: value })} /><span><b>{label}</b><small>{about}</small></span></label>
        ))}
      </div>
      <p className="quiet gap-top">Invoices always print on white.</p>
      {state.prefs.hideGettingStarted && !state.demo && <Button small onClick={() => void save({ hideGettingStarted: false })}>Show the set-up list on the dashboard again</Button>}
    </Card>
  );
}

export const SHORTCUTS: [string, string][] = [
  ['F8', 'New invoice'], ['F9', 'New purchase bill'], ['F6', 'Money received'], ['F5', 'Money paid'], ['F4', 'Transfer'], ['F7', 'Journal entry'],
  ['Ctrl K', 'Search everything'], ['Ctrl S', 'Save'], ['Ctrl Shift S', 'Save and start another'], ['Ctrl N', 'New, on any list'], ['Ctrl E', 'Edit what is open'], ['Ctrl P', 'Print what is open'],
  ['Ctrl +', 'Make everything bigger'], ['Ctrl -', 'Make everything smaller'], ['Ctrl 0', 'Normal size'], ['Alt C', 'Add a customer or supplier while billing'], ['Alt P', 'Show or hide the live preview'], ['Enter', 'Go to the next box'], ['Esc', 'Close a window or list'],
];

function HelpTab() {
  const { state } = useApp();
  return (
    <>
      <Card title="Keyboard shortcuts" subtitle="F4 to F9 work as they do in Tally.">
        <dl className="shortcuts">{SHORTCUTS.map(([keys, what]) => <div key={keys}><dt>{keys.split(' ').map((k) => <kbd key={k}>{k}</kbd>)}</dt><dd>{what}</dd></div>)}</dl>
        <p className="quiet">Amount boxes accept sums. Type 1500*2+250 and you get 3,250.</p>
      </Card>
      <Card title="Good to know">
        <ul className="notes big">
          <li><b>Cancel or delete?</b> If the customer has seen the invoice, cancel it. Its number stays on record, which GST expects. Delete only mistakes that were never sent.</li>
          <li><b>CGST + SGST or IGST?</b> This follows the Bill to state, even if the goods are delivered to another state.</li>
          <li><b>Gross profit looks too high?</b> Check that every purchase bill is entered, and that your items have opening stock.</li>
          <li><b>e-Way bill:</b> open the invoice and make the file for the government portal. <b>e-Invoice</b> is made on its own portal.</li>
        </ul>
      </Card>
      <Card title="About">
        <p><b>Static Power System Billing Software</b>, version {state.version}</p>
        <p className="quiet">Your data stays on this computer. It leaves only when you share, email or back up a file.</p>
        <Button small icon={History} onClick={() => void go('/report/edit-log')}>Open the Edit Log</Button>
      </Card>
    </>
  );
}

