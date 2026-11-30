import { Plus, Trash2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { GROUPS, type GroupCode } from '@shared/accounts';
import { cleanGstin, GST_RATES, gstinProblem, hsnProblem, panFromGstin, stateFromGstin, stateName, STATES, UNITS } from '@shared/gst';
import { inr, rateText } from '@shared/money';
import { emptyAddress, REG_TYPES, type AddressBlock, type Item, type Ledger, type Party, type PartyKind, type RegType } from '@shared/types';
import { api, ApiError, errorText } from '../lib/api';
import { enterMovesOn, useApp } from '../lib/state';
import { ask, askText, Dialog, toast } from '../ui/dialogs';
import { Button, Check, Field, IconButton, Input, MoneyInput, NumberInput, Segmented, Select, TextArea } from '../ui/kit';

/** Form values, plus the one problem to show beside the right box. */
export function useForm<T extends object>(initial: T) {
  const [value, setValue] = useState(initial);
  const [problem, setProblem] = useState<{ message: string; field?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [changed, setChanged] = useState(false);
  const set = (patch: Partial<T>) => { setValue((v) => ({ ...v, ...patch })); setProblem(null); setChanged(true); };
  const err = (field: string) => (problem?.field === field ? problem.message : null);
  const submit = async <R,>(work: () => Promise<R>): Promise<R | undefined> => {
    if (busy) return undefined;
    setBusy(true);
    setProblem(null);
    try {
      return await work();
    } catch (e) {
      const p = { message: errorText(e), field: e instanceof ApiError ? e.field : undefined };
      // Drawn at once, so the box with the mistake can be found and chosen.
      flushSync(() => { setProblem(p); setBusy(false); });
      const where = document.querySelector('[data-dialog]') ? '[data-dialog]' : ':is(.page, .welcome)';
      const box = [...document.querySelectorAll<HTMLElement>(`${where} .field.invalid :is(input, select, textarea)`)].find((x) => x.offsetParent !== null);
      // A message with no box of its own (or whose box is not on screen) is shown as a notice.
      if (box) box.focus();
      else toast.error(p.message);
      return undefined;
    } finally {
      setBusy(false);
    }
  };
  return { value, set, setValue, err, submit, busy, problem, changed };
}

async function closeIfSafe(changed: boolean, close: () => void): Promise<void> {
  if (!changed || (await ask({ title: 'Close without saving?', body: 'Your changes here will be lost.', confirm: 'Close without saving', cancel: 'Keep editing', danger: true }))) close();
}

/* ------------------------------ Shared boxes ------------------------------ */

export function StateSelect({ value, onChange, ...rest }: { value: string; onChange: (code: string) => void; id?: string; disabled?: boolean; 'aria-label'?: string }) {
  return <Select {...rest} value={value} onChange={onChange} placeholder="Choose a state" options={STATES.map((s) => ({ value: s.code, label: `${s.name} (${s.code})` }))} />;
}

export function GstSelect({ value, onChange, ...rest }: { value: number; onChange: (rate: number) => void; id?: string; className?: string; 'aria-label'?: string }) {
  const rates = GST_RATES.includes(value) ? GST_RATES : [value, ...GST_RATES];
  return (
    <Select {...rest} value={String(value)}
      onChange={async (v) => {
        if (v !== 'other') { onChange(Number(v)); return; }
        const typed = await askText({ title: 'Other GST rate', input: { label: 'GST %', placeholder: 'For example 7.5', required: true }, confirm: 'Use this rate' });
        const n = Number(typed?.replace('%', ''));
        if (typed !== null && (!Number.isFinite(n) || n < 0 || n > 100)) toast.error('Enter a rate between 0 and 100.');
        else if (typed !== null) onChange(n);
      }}
      options={[...rates.map((r) => ({ value: String(r), label: r === 12 || r === 28 ? `${r}% (old)` : `${r}%` })), { value: 'other', label: 'Other...' }]} />
  );
}

export const UnitList = () => <datalist id="units">{UNITS.map((u) => <option key={u} value={u} />)}</datalist>;

/** A GSTIN box that checks the number as it is typed. */
export function GstinInput({ value, onChange, ...rest }: { value: string; onChange: (gstin: string) => void; id?: string; autoFocus?: boolean; 'aria-invalid'?: boolean; 'aria-describedby'?: string }) {
  return <Input {...rest} value={value} maxLength={20} className="mono" placeholder="15 characters, or blank" spellCheck={false} onChange={(e) => onChange(cleanGstin(e.target.value))} />;
}
export const gstinHint = (gstin: string): { error: string | null; hint: ReactNode } => {
  if (!gstin) return { error: null, hint: 'Leave blank if they are not registered' };
  if (gstin.length < 15) return { error: null, hint: `${gstin.length} of 15 characters` };
  const error = gstinProblem(gstin);
  return error ? { error, hint: null } : { error: null, hint: <span className="good-text">Valid. {stateName(stateFromGstin(gstin))}{panFromGstin(gstin) && `, PAN ${panFromGstin(gstin)}`}</span> };
};

export function AddressFields({ value, onChange, withGstin = true }: { value: AddressBlock; onChange: (patch: Partial<AddressBlock>) => void; withGstin?: boolean }) {
  const g = gstinHint(value.gstin);
  return (
    <div className="grid2">
      <Field label="Name" span={2}><Input value={value.name} onChange={(e) => onChange({ name: e.target.value })} /></Field>
      <Field label="Address" span={2} hint="Each line prints on its own line"><TextArea rows={3} value={value.address} onChange={(e) => onChange({ address: e.target.value })} /></Field>
      <Field label="City"><Input value={value.city} onChange={(e) => onChange({ city: e.target.value })} /></Field>
      <Field label="PIN code"><Input value={value.pincode} inputMode="numeric" maxLength={10} onChange={(e) => onChange({ pincode: e.target.value })} /></Field>
      <Field label="State"><StateSelect value={value.stateCode} disabled={!!stateFromGstin(value.gstin) && value.gstin.length === 15} onChange={(stateCode) => onChange({ stateCode })} /></Field>
      <Field label="Phone"><Input value={value.phone} onChange={(e) => onChange({ phone: e.target.value })} /></Field>
      {withGstin && <Field label="GSTIN" span={2} error={g.error} hint={g.hint}><GstinInput value={value.gstin} onChange={(gstin) => onChange({ gstin, ...(gstin.length === 15 && stateFromGstin(gstin) ? { stateCode: stateFromGstin(gstin) } : {}) })} /></Field>}
    </div>
  );
}

/* ------------------------------ Customer or supplier ------------------------------ */

const blankParty = (kind: PartyKind, stateCode: string) => ({
  name: '', kind, contact: '', phone: '', email: '', regType: 'unregistered' as RegType, gstin: '', pan: '', address: '', city: '', pincode: '', stateCode,
  creditDays: null as number | null, creditLimit: 0, notes: '', active: true, opening: 0, shipping: [] as AddressBlock[],
});

export function PartyForm({ party, kind, name = '', onClose, onSaved }: { party?: Party; kind: PartyKind; name?: string; onClose: () => void; onSaved: (p: Party) => void }) {
  const { state, refresh } = useApp();
  const f = useForm({ ...blankParty(kind, state.company.stateCode), name, ...party });
  const v = f.value;
  const [theyOwe, setTheyOwe] = useState(party ? (party.opening ? party.opening > 0 : party.kind !== 'supplier') : kind !== 'supplier');
  const g = gstinHint(v.gstin);
  const word = v.kind === 'supplier' ? 'supplier' : 'customer';

  const save = () => f.submit(async () => {
    const saved = await api.masters.saveParty({ ...v, id: party?.id, opening: theyOwe ? Math.abs(v.opening) : -Math.abs(v.opening) });
    await refresh();
    toast.ok(`${saved.name} saved`);
    onSaved(saved);
  });
  const close = () => void closeIfSafe(f.changed, onClose);

  return (
    <Dialog side width={640} title={party ? `Edit ${party.name}` : `New ${word}`} onClose={close} onSave={() => void save()} busy={f.busy} footer={
      <><Button onClick={close}>Cancel</Button><Button kind="primary" busy={f.busy} onClick={save} hint="Ctrl S">Save {word}</Button></>
    }>
      <div onKeyDown={enterMovesOn}>
        <Segmented label="Kind" value={v.kind} onChange={(k) => f.set({ kind: k })} options={[{ value: 'customer', label: 'Customer' }, { value: 'supplier', label: 'Supplier' }, { value: 'both', label: 'Both' }]} />
        <div className="grid2 gap-top">
          <Field label="Name" required span={2} error={f.err('name')}><Input value={v.name} autoFocus onChange={(e) => f.set({ name: e.target.value })} /></Field>
          <Field label="GSTIN" error={f.err('gstin') ?? g.error} hint={g.hint}>
            <GstinInput value={v.gstin} onChange={(gstin) => {
              const whole = gstin.length === 15 && !gstinProblem(gstin);
              f.set({
                gstin, ...(whole ? { stateCode: stateFromGstin(gstin) || v.stateCode, pan: panFromGstin(gstin) } : {}),
                regType: whole && v.regType === 'unregistered' ? 'regular' : !gstin && v.regType !== 'overseas' ? 'unregistered' : v.regType,
              });
            }} />
          </Field>
          <Field label="GST registration"><Select value={v.regType} onChange={(regType) => f.set({ regType })} options={Object.entries(REG_TYPES).map(([value, label]) => ({ value: value as RegType, label }))} /></Field>
          <Field label="Address" span={2} hint="Each line prints on its own line"><TextArea rows={3} value={v.address} onChange={(e) => f.set({ address: e.target.value })} /></Field>
          <Field label="City"><Input value={v.city} onChange={(e) => f.set({ city: e.target.value })} /></Field>
          <Field label="PIN code"><Input value={v.pincode} maxLength={10} onChange={(e) => f.set({ pincode: e.target.value })} /></Field>
          <Field label="State" hint="Decides between CGST + SGST and IGST"><StateSelect value={v.stateCode} disabled={v.gstin.length === 15 && !g.error} onChange={(stateCode) => f.set({ stateCode })} /></Field>
          <Field label="PAN"><Input className="mono" value={v.pan} maxLength={10} onChange={(e) => f.set({ pan: e.target.value.toUpperCase() })} /></Field>
        </div>
        <h3 className="form-title">Contact</h3>
        <div className="grid2">
          <Field label="Contact person"><Input value={v.contact} onChange={(e) => f.set({ contact: e.target.value })} /></Field>
          <Field label="Phone" hint="Used for WhatsApp"><Input value={v.phone} onChange={(e) => f.set({ phone: e.target.value })} /></Field>
          <Field label="Email" span={2}><Input type="email" value={v.email} onChange={(e) => f.set({ email: e.target.value })} /></Field>
        </div>
        <h3 className="form-title">Money</h3>
        <div className="grid2">
          <Field label="Credit period (days)" error={f.err('creditDays')} hint={`Leave blank to use ${state.prefs.creditDays} days`}>
            <Input inputMode="numeric" value={v.creditDays ?? ''} onChange={(e) => { const t = e.target.value.replace(/\D/g, '').slice(0, 4); f.set({ creditDays: t === '' ? null : Number(t) }); }} />
          </Field>
          {v.kind !== 'supplier' && <Field label="Credit limit" hint="You are warned above this. Blank means no limit."><MoneyInput value={v.creditLimit} onChange={(creditLimit) => f.set({ creditLimit })} /></Field>}
          <Field label="Opening balance" hint="Unpaid from before you started using this software"><MoneyInput value={Math.abs(v.opening)} onChange={(opening) => f.set({ opening })} /></Field>
          <Field label="Who owes it"><Select value={theyOwe ? 'they' : 'we'} onChange={(x) => { setTheyOwe(x === 'they'); f.set({}); }} options={[{ value: 'they', label: 'They owe us' }, { value: 'we', label: 'We owe them' }]} /></Field>
        </div>
        {v.kind !== 'supplier' && (
          <>
            <h3 className="form-title">Delivery addresses</h3>
            {v.shipping.map((s, i) => (
              <div key={i} className="sub-card">
                <div className="sub-head"><b>{s.name || `Address ${i + 1}`}</b><IconButton icon={Trash2} label="Delete this address" onClick={() => f.set({ shipping: v.shipping.filter((_, k) => k !== i) })} /></div>
                <AddressFields value={s} withGstin={false} onChange={(patch) => f.set({ shipping: v.shipping.map((x, k) => (k === i ? { ...x, ...patch } : x)) })} />
              </div>
            ))}
            <Button small icon={Plus} onClick={() => f.set({ shipping: [...v.shipping, { ...emptyAddress(), stateCode: v.stateCode }] })}>Add a delivery address</Button>
          </>
        )}
        <div className="gap-top"><Field label="Notes" hint="Only you see these"><TextArea rows={2} value={v.notes} onChange={(e) => f.set({ notes: e.target.value })} /></Field></div>
        {party && <Check checked={!v.active} onChange={(hide) => f.set({ active: !hide })} hint="It stays in your accounts and reports">Hide from lists</Check>}
      </div>
    </Dialog>
  );
}

/* ------------------------------ Item ------------------------------ */

const blankItem = {
  name: '', sku: '', category: '', kind: 'goods' as Item['kind'], hsn: '', unit: 'nos', saleRate: 0, purchaseRate: 0, gstRate: 18, details: '',
  trackStock: true, openingQty: 0, openingRate: 0, reorderLevel: 0, active: true,
};

export function ItemForm({ item, name = '', onClose, onSaved }: { item?: Item; name?: string; onClose: () => void; onSaved: (i: Item) => void }) {
  const { masters, refresh, state } = useApp();
  const f = useForm({ ...blankItem, name, ...item });
  const v = f.value;
  const goods = v.kind === 'goods';
  const categories = [...new Set(masters.items.map((i) => i.category).filter(Boolean))];
  const withGst = (rate: number) => (rate && v.gstRate ? `${rateText(Math.round(rate * (100 + v.gstRate)) / 100)} with GST` : undefined);

  const save = () => f.submit(async () => {
    const saved = await api.masters.saveItem({ ...v, id: item?.id });
    await refresh();
    toast.ok(`${saved.name} saved`);
    onSaved(saved);
  });
  const close = () => void closeIfSafe(f.changed, onClose);

  return (
    <Dialog side width={600} title={item ? `Edit ${item.name}` : 'New item'} onClose={close} onSave={() => void save()} busy={f.busy} footer={
      <><Button onClick={close}>Cancel</Button><Button kind="primary" busy={f.busy} onClick={save} hint="Ctrl S">Save item</Button></>
    }>
      <div onKeyDown={enterMovesOn}>
        <UnitList />
        <Segmented label="Kind" value={v.kind} onChange={(kind) => f.set({ kind, unit: kind === 'service' && v.unit === 'nos' ? 'job' : v.unit })} options={[{ value: 'goods', label: 'Goods' }, { value: 'service', label: 'Service' }]} />
        <div className="grid2 gap-top">
          <Field label="Name" required span={2} error={f.err('name')}><Input value={v.name} autoFocus onChange={(e) => f.set({ name: e.target.value })} /></Field>
          <Field label={goods ? 'HSN code' : 'SAC code'} error={f.err('hsn') ?? (v.hsn.length >= 4 ? hsnProblem(v.hsn) : null)} hint={goods ? 'UPS: 8504. Batteries: 8507.' : 'Starts with 99'}>
            <Input className="mono" value={v.hsn} inputMode="numeric" maxLength={8} onChange={(e) => f.set({ hsn: e.target.value.replace(/\D/g, '') })} />
          </Field>
          <Field label="GST rate" error={f.err('gstRate')}><GstSelect value={v.gstRate} onChange={(gstRate) => f.set({ gstRate })} /></Field>
          <Field label="Selling price (before GST)" error={f.err('saleRate')} hint={withGst(v.saleRate)}><NumberInput blankZero fixed decimals={4} value={v.saleRate} onChange={(saleRate) => f.set({ saleRate })} /></Field>
          <Field label="Purchase price (before GST)" error={f.err('purchaseRate')} hint={withGst(v.purchaseRate)}><NumberInput blankZero fixed decimals={4} value={v.purchaseRate} onChange={(purchaseRate) => f.set({ purchaseRate })} /></Field>
          <Field label="Unit"><Input list="units" value={v.unit} maxLength={20} onChange={(e) => f.set({ unit: e.target.value })} /></Field>
          <Field label="Category"><Input list="categories" value={v.category} onChange={(e) => f.set({ category: e.target.value })} /></Field>
          <datalist id="categories">{categories.map((c) => <option key={c} value={c} />)}</datalist>
          <Field label="Details printed under the name" span={2} hint="For example: Warranty 2 years on-site"><TextArea rows={2} value={v.details} onChange={(e) => f.set({ details: e.target.value })} /></Field>
        </div>
        {goods && (
          <>
            <h3 className="form-title">Stock</h3>
            <Check checked={v.trackStock} onChange={(trackStock) => f.set({ trackStock })} hint="Purchases add to stock and invoices reduce it. This makes gross profit accurate.">Keep count of this item</Check>
            {v.trackStock && (
              <>
                {item && item.qty < 0 && <p className="warn-text">Stock is below zero. Enter the opening quantity, or the purchase bills that are missing.</p>}
                <div className="grid3">
                  <Field label="Opening quantity" error={f.err('openingQty')} hint="When the books started"><NumberInput blankZero decimals={3} value={v.openingQty} onChange={(openingQty) => f.set({ openingQty })} /></Field>
                  <Field label="Cost of one unit" error={f.err('openingRate')} hint={v.openingQty && v.openingRate ? `Worth ${inr(Math.round(v.openingQty * v.openingRate * 100))}` : 'Before GST'}><NumberInput blankZero fixed decimals={4} value={v.openingRate} onChange={(openingRate) => f.set({ openingRate })} /></Field>
                  <Field label="Reorder level" error={f.err('reorderLevel')} hint="You are told when stock is this low"><NumberInput blankZero decimals={3} value={v.reorderLevel} onChange={(reorderLevel) => f.set({ reorderLevel })} /></Field>
                </div>
                {state.prefs.stockMode === 'manual' && <p className="quiet">Profit currently uses the stock values you type in, not this count. You can change that in Settings &gt; Accounting.</p>}
              </>
            )}
          </>
        )}
        {item && <Check checked={!v.active} onChange={(hide) => f.set({ active: !hide })} hint="It stays on your old bills">Hide from lists</Check>}
      </div>
    </Dialog>
  );
}

/* ------------------------------ Account (ledger) ------------------------------ */

const blankLedger = { name: '', grp: 'indirect_expenses' as GroupCode, opening: 0, notes: '', active: true, accountName: '', bankName: '', accountNo: '', ifsc: '', branch: '', upiId: '' };

export function LedgerForm({ ledger, grp, name = '', groups, onClose, onSaved }: {
  ledger?: Ledger; grp?: GroupCode; name?: string; groups?: GroupCode[]; onClose: () => void; onSaved: (l: Ledger) => void;
}) {
  const { refresh, state } = useApp();
  const f = useForm({ ...blankLedger, grp: grp ?? blankLedger.grp, name, ...ledger });
  const v = f.value;
  const bank = v.grp === 'bank' || v.grp === 'bank_od';
  const natural = GROUPS[v.grp].nature === 'asset' || GROUPS[v.grp].nature === 'expense';
  const [debit, setDebit] = useState(ledger?.opening ? ledger.opening > 0 : natural);
  const nominal = GROUPS[v.grp].statement !== 'bs';
  const options = (Object.keys(GROUPS) as GroupCode[]).filter((g) => (groups ? groups.includes(g) : GROUPS[g].selectable) || g === v.grp)
    .map((g) => ({ value: g, label: GROUPS[g].name, group: { asset: 'Assets', liability: 'Liabilities and capital', income: 'Income', expense: 'Expenses' }[GROUPS[g].nature] }));

  const save = () => f.submit(async () => {
    const saved = await api.masters.saveLedger({ ...v, id: ledger?.id, opening: debit ? Math.abs(v.opening) : -Math.abs(v.opening) });
    if (bank && saved.accountNo && !state.prefs.invoiceBankId) await api.settings.savePrefs({ invoiceBankId: saved.id });
    await refresh();
    toast.ok(`${saved.name} saved`);
    onSaved(saved);
  });
  const close = () => void closeIfSafe(f.changed, onClose);

  return (
    <Dialog side width={560} title={ledger ? `Edit ${ledger.name}` : bank ? 'New bank account' : 'New account'} onClose={close} onSave={() => void save()} busy={f.busy} footer={
      <><Button onClick={close}>Cancel</Button><Button kind="primary" busy={f.busy} onClick={save} hint="Ctrl S">Save account</Button></>
    }>
      <div className="grid2" onKeyDown={enterMovesOn}>
        <Field label="Name" required span={2} error={f.err('name')}><Input value={v.name} autoFocus placeholder={bank ? 'HDFC Current Account' : ''} onChange={(e) => f.set({ name: e.target.value })} /></Field>
        <Field label="Group" required span={2} error={f.err('grp')} hint={ledger?.code ? 'The software uses this account itself, so its group is fixed.' : GROUPS[v.grp].hint}>
          <Select value={v.grp} disabled={!!ledger?.code} onChange={(g) => { f.set({ grp: g }); if (!v.opening) setDebit(GROUPS[g].nature === 'asset' || GROUPS[g].nature === 'expense'); }} options={options} />
        </Field>
        <Field label="Opening balance" hint={nominal ? 'Usually zero. Use it only if your books start part-way through a year.' : `On ${state.prefs.booksFrom.split('-').reverse().join('-')}`}>
          <MoneyInput value={Math.abs(v.opening)} onChange={(opening) => f.set({ opening })} />
        </Field>
        <Field label="Side" hint={v.grp === 'cash' || bank ? (debit ? 'Money you have' : 'Overdrawn') : undefined}>
          <Select value={debit ? 'dr' : 'cr'} onChange={(x) => { setDebit(x === 'dr'); f.set({}); }} options={[{ value: 'dr', label: 'Debit (Dr)' }, { value: 'cr', label: 'Credit (Cr)' }]} />
        </Field>
        {bank && (
          <>
            <h3 className="form-title span2">Bank details printed on invoices</h3>
            <Field label="Account holder" span={2}><Input value={v.accountName} placeholder={state.company.name} onChange={(e) => f.set({ accountName: e.target.value })} /></Field>
            <Field label="Account number"><Input className="mono" value={v.accountNo} onChange={(e) => f.set({ accountNo: e.target.value })} /></Field>
            <Field label="IFSC code"><Input className="mono" value={v.ifsc} maxLength={11} onChange={(e) => f.set({ ifsc: e.target.value.toUpperCase() })} /></Field>
            <Field label="Bank"><Input value={v.bankName} onChange={(e) => f.set({ bankName: e.target.value })} /></Field>
            <Field label="Branch"><Input value={v.branch} onChange={(e) => f.set({ branch: e.target.value })} /></Field>
            <Field label="UPI ID" span={2} error={f.err('upiId')} hint="Adds a QR code to invoices, with the amount filled in"><Input value={v.upiId} placeholder="name@bank" onChange={(e) => f.set({ upiId: e.target.value.trim() })} /></Field>
          </>
        )}
        <Field label="Notes" span={2}><TextArea rows={2} value={v.notes} onChange={(e) => f.set({ notes: e.target.value })} /></Field>
        {ledger && !ledger.code && <div className="span2"><Check checked={!v.active} onChange={(hide) => f.set({ active: !hide })}>Hide from lists</Check></div>}
      </div>
    </Dialog>
  );
}
