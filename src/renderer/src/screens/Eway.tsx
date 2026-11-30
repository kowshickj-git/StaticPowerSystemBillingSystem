import { CheckCircle2, ExternalLink, FileDown, FolderOpen, Info, TriangleAlert, Truck } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { addDays, formatDate, formatDateLong, type ISODate } from '@shared/dates';
import {
  cleanVehicle, companyPlace, EWAY_MODES, EWAY_REASONS, ewayNumberText, ewayProblems, ewayReady, ewayUnit, ewayValidTo, isGoods, needFor, shipsElsewhere, type EwayDetails, type EwayPlace, type EwayProblem,
} from '@shared/eway';
import { cleanGstin, stateName } from '@shared/gst';
import { money, qtyText } from '@shared/money';
import type { Voucher } from '@shared/types';
import { VOUCHERS } from '@shared/vouchers';
import type { EwayFileResult, EwayView } from '../../../main/services/eway';
import { ApiError, api, errorText } from '../lib/api';
import { baseName } from '../lib/exports';
import { go } from '../lib/router';
import { enterMovesOn, useAction, useApp, useQuery } from '../lib/state';
import { ask, askText, Dialog, toast } from '../ui/dialogs';
import { Button, Card, Check, cx, DateInput, Field, Input, Loading, Notice, NumberInput, Segmented, Select, TextArea } from '../ui/kit';
import { StateSelect, useForm } from './forms';

const failed = (e: unknown) => toast.error(errorText(e));
const openPortal = () => void api.eway.openPortal().catch(failed);
const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
const when = (iso: string): string => new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: 'numeric', minute: '2-digit' });

/* ------------------------------ On the invoice page ------------------------------ */

export function EwayCard({ v }: { v: Voucher }) {
  const { state } = useApp();
  const { run } = useAction();
  const { data: e, reload } = useQuery(() => api.eway.view(v.id), [v.id, v.updatedAt]);
  const [open, setOpen] = useState<'form' | 'number' | null>(null);
  if (!e) return null;
  const what = VOUCHERS[v.type].label.toLowerCase();
  const r = e.record;
  const cancelled = v.status === 'cancelled';
  if (cancelled && !r.number) return null;
  // Nothing to say about services, or about a business that is not registered.
  if (e.state === 'none' && (!state.company.gstin || !v.lines.some(isGoods))) return null;

  const close = () => { setOpen(null); reload(); };
  const skip = async () => {
    const reason = await askText({ title: 'No e-Way bill for this one?', body: 'It leaves the to-do list. Say why, so your auditor can see it.', input: { label: 'Reason', placeholder: 'For example: the customer collected it', required: true }, confirm: 'Mark as not needed' });
    if (reason) await run(() => api.eway.skip(v.id, reason), 'Marked as not needed');
  };
  const clear = async () => {
    const ok = await ask({
      title: `Was e-Way bill ${ewayNumberText(r.number)} cancelled on the portal?`, confirm: 'Yes, it was cancelled', cancel: 'No', danger: true,
      body: 'This only clears it here, so that you can make a new one. Cancel it on the portal first: that is possible for 24 hours after it was made.',
    });
    if (ok) await run(() => api.eway.clearNumber(v.id), 'e-Way bill cleared');
  };

  let pill: [string, string] | null = null;
  let body: ReactNode;
  if (r.number) {
    const ended = e.state === 'ended';
    pill = ended ? ['idle', 'Ended'] : ['good', 'Done'];
    body = (
      <>
        <p className="eway-no mono">{ewayNumberText(r.number)}</p>
        <dl className="facts">
          <div><dt>Made on</dt><dd>{formatDate(r.madeOn)}</dd></div>
          {r.validTo && <div><dt>Valid until</dt><dd>{formatDate(r.validTo)}, midnight</dd></div>}
          {r.details?.vehicleNo && <div><dt>Vehicle</dt><dd>{r.details.vehicleNo}</dd></div>}
          {r.details?.transporterName && <div><dt>Transporter</dt><dd>{r.details.transporterName}</dd></div>}
        </dl>
        {cancelled && <Notice tone="warn">This {what} is cancelled. If the goods did not move, cancel the e-Way bill on the portal too, within 24 hours of making it.</Notice>}
        {!cancelled && e.stale && <Notice tone="warn">This {what} was changed after its e-Way bill was made. An e-Way bill cannot be edited: within 24 hours, cancel it on the portal and make a new one.</Notice>}
        <div className="quick gap-top"><Button small onClick={() => setOpen('number')}>Change</Button><Button small kind="ghost" onClick={() => void clear()}>Cancelled on the portal</Button></div>
      </>
    );
  } else if (e.state === 'skip') {
    body = <><p>Marked as not needed: {r.skip}</p><div className="quick gap-top"><Button small onClick={() => void run(() => api.eway.skip(v.id, ''), 'Back on the list')}>Undo</Button></div></>;
  } else if (e.state === 'file') {
    pill = ['warn', 'Not uploaded yet'];
    body = (
      <>
        {e.stale ? <Notice tone="warn">This {what} was changed after the file was made. Make the file again before you upload it.</Notice>
          : <p>The file was made on {when(r.fileAt!)}. Upload it on the portal, then enter the number here.</p>}
        <div className="stack">
          {e.stale ? <Button kind="primary" icon={Truck} onClick={() => setOpen('form')}>Make the file again</Button>
            : <Button kind="primary" icon={Truck} onClick={() => setOpen('number')}>Upload and enter the number</Button>}
          {!e.stale && <Button onClick={() => setOpen('form')}>Change the details</Button>}
        </div>
      </>
    );
  } else if (e.state === 'due') {
    pill = ['warn', 'To do'];
    body = (
      <>
        <p>{v.date < addDays(state.today, -7) ? e.need.text.replace(' before they leave', '') : e.need.text}</p>
        <div className="stack">
          <Button kind="primary" icon={Truck} onClick={() => setOpen('form')}>Make the e-Way bill file</Button>
          <Button onClick={() => setOpen('number')}>I already have the number</Button>
        </div>
        <p className="gap-top"><button type="button" className="link" onClick={() => void skip()}>Not needed for this one</button></p>
      </>
    );
  } else {
    body = (
      <>
        {e.moved
          ? <p className="quiet">These goods moved with <button type="button" className="link" onClick={() => void go(`/view/${e.moved!.id}`)}>{VOUCHERS[e.moved.type].label.toLowerCase()} {e.moved.number}</button>, e-Way bill {ewayNumberText(e.moved.eway)}.</p>
          : <p className="quiet">{e.need.text}</p>}
        <div className="quick gap-top"><Button small onClick={() => setOpen('form')}>Make one anyway</Button></div>
      </>
    );
  }

  return (
    <>
      <Card title="e-Way bill" className="eway-card" actions={pill && <span className={cx('pill', pill[0])}><i />{pill[1]}</span>}>{body}</Card>
      {open && <EwayDialog v={v} view={e} first={open} onClose={close} />}
    </>
  );
}

/* ------------------------------ The form ------------------------------ */

function EwayDialog({ v, view, first, onClose }: { v: Voucher; view: EwayView; first: 'form' | 'number'; onClose: () => void }) {
  const app = useApp();
  const { state } = app;
  const [d, setD] = useState<EwayDetails>(view.details);
  const [step, setStep] = useState(first);
  const [file, setFile] = useState(view.record.file);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState('');
  const [changed, setChanged] = useState(false);
  const what = VOUCHERS[v.type].label.toLowerCase();
  const set = (patch: Partial<EwayDetails>) => { setD((x) => ({ ...x, ...patch })); setChanged(true); };

  const problems = useMemo(() => ewayProblems(v, state.company, d, state.today), [v, state.company, d, state.today]);
  const need = useMemo(() => needFor(v, state.company, state.prefs, d), [v, state.company, state.prefs, d]);
  const err = (field: string) => {
    const text = tried ? problems.find((p) => p.field === field && p.level === 'error')?.text : undefined;
    // "Goods go to: enter the PIN code" is shortened, because the box is already under that heading.
    return text ? capital(/^(from|to)\./.test(field) ? text.replace(/^[^:]+: /, '') : text) : null;
  };

  const close = async () => {
    if (step === 'form' && changed && !(await ask({ title: 'Close without saving?', body: 'What you filled in for the e-Way bill will be lost.', confirm: 'Close without saving', cancel: 'Keep editing', danger: true }))) return;
    onClose();
  };
  const work = async (name: string, job: () => Promise<void>) => {
    if (busy) return;
    setBusy(name);
    try { await job(); } catch (e) { failed(e); } finally { setBusy(''); }
  };
  const later = () => work('later', async () => {
    await api.eway.save(v.id, d);
    await app.refresh();
    toast.ok('e-Way bill details saved');
    onClose();
  });
  const make = () => {
    if (!ewayReady(problems)) {
      flushSync(() => setTried(true));
      const box = document.querySelector<HTMLElement>('[data-dialog] .field.invalid :is(input, select, textarea)');
      (box ?? document.querySelector<HTMLElement>('[data-dialog] .eway-check'))?.scrollIntoView({ block: 'center' });
      box?.focus();
      return undefined;
    }
    return work('make', async () => {
      await api.eway.save(v.id, d);
      const r = await api.eway.makeFile([v.id]);
      if (!r.file) throw new Error(r.failed[0]?.problems.join(' ') ?? 'The file could not be made.');
      await app.refresh();
      setFile(r.file);
      setChanged(false);
      setStep('number');
      toast.ok(`File saved: ${baseName(r.file)}`, [{ label: 'Show in folder', run: () => void api.eway.showFile(v.id).catch(failed) }]);
    });
  };

  if (step === 'number') return <NumberDialog v={v} view={view} details={d} file={file} onBack={() => setStep('form')} onClose={onClose} />;
  return (
    <Dialog title={`e-Way bill for ${what} ${v.number}`} subtitle={`${v.partyName}, ${formatDateLong(v.date)}`} width={860} onClose={() => void close()} onSave={() => void make()} busy={!!busy}
      footer={<><Button onClick={() => void close()}>Cancel</Button><span className="push" /><Button busy={busy === 'later'} onClick={() => void later()}>Save for later</Button><Button kind="primary" icon={FileDown} busy={busy === 'make'} onClick={() => void make()}>Make the file</Button></>}>
      <div className="eway-form" onKeyDown={enterMovesOn}>
        <Notice tone={need.needed ? 'warn' : 'info'}>{need.text}</Notice>
        {v.type === 'challan' && <Reason d={d} set={set} err={err} />}
        <div className="eway-cols">
          <From d={d} set={set} err={err} name={state.company.name} problem={problems.some((p) => p.level === 'error' && p.field?.startsWith('from'))} />
          <To v={v} d={d} set={set} err={err} />
        </div>
        <Transport d={d} set={set} err={err} view={view} />
        <InFile v={v} />
        <Checks list={problems} what={what} />
      </div>
    </Dialog>
  );
}

interface Part { d: EwayDetails; set: (patch: Partial<EwayDetails>) => void; err: (field: string) => string | null }

function Reason({ d, set, err }: Part) {
  return (
    <div className="grid2">
      <Field label="Why the goods are moving" error={err('reason')}><Select value={String(d.reason)} onChange={(x) => set({ reason: Number(x) })} options={EWAY_REASONS.map((r) => ({ value: String(r.value), label: r.label }))} /></Field>
      {d.reason === 8 && <Field label="Say why" required error={err('reasonNote')}><Input value={d.reasonNote} maxLength={100} placeholder="For example: standby unit during repair" onChange={(e) => set({ reasonNote: e.target.value })} /></Field>}
    </div>
  );
}

function PlaceFields({ p, onChange, err, side }: { p: EwayPlace; onChange: (patch: Partial<EwayPlace>) => void; err: (field: string) => string | null; side: 'from' | 'to' }) {
  return (
    <div className="grid2 tight">
      <Field label="Address" span={2} required error={err(`${side}.address`)}><TextArea rows={3} value={p.address} onChange={(e) => onChange({ address: e.target.value })} /></Field>
      <Field label="City or town" required error={err(`${side}.place`)}><Input value={p.place} maxLength={50} onChange={(e) => onChange({ place: e.target.value })} /></Field>
      <Field label="PIN code" required error={err(`${side}.pincode`)}><Input value={p.pincode} inputMode="numeric" maxLength={7} onChange={(e) => onChange({ pincode: e.target.value.replace(/\D/g, '') })} /></Field>
      <Field label="State" span={2} required error={err(`${side}.stateCode`)}><StateSelect value={p.stateCode} onChange={(stateCode) => onChange({ stateCode })} /></Field>
    </div>
  );
}

function From({ d, set, err, name, problem }: Part & { name: string; problem: boolean }) {
  const { state } = useApp();
  // Once its boxes are showing they stay, so they cannot close while being filled in.
  const [open, setOpen] = useState(problem);
  useEffect(() => { if (problem) setOpen(true); }, [problem]);
  return (
    <section>
      <h3 className="form-title">Goods leave from</h3>
      {d.otherFrom || open
        ? <PlaceFields p={d.from} side="from" err={err} onChange={(patch) => set({ from: { ...d.from, ...patch } })} />
        : <p className="pre eway-place"><b>{name}</b>{'\n'}{d.from.address}{'\n'}{d.from.place} {d.from.pincode}, {stateName(d.from.stateCode)}</p>}
      <Check checked={d.otherFrom} onChange={(otherFrom) => { if (!otherFrom) setOpen(false); set({ otherFrom, from: otherFrom ? d.from : companyPlace(state.company) }); }}>They leave from another address</Check>
    </section>
  );
}

function To({ v, d, set, err }: Part & { v: Voucher }) {
  const target = v.shipTo?.name || v.shipTo?.address ? v.shipTo! : v.billTo;
  return (
    <section>
      <h3 className="form-title">Goods go to {target?.name && <span className="quiet">{target.name}</span>}</h3>
      <PlaceFields p={d.to} side="to" err={err} onChange={(patch) => set({ to: { ...d.to, ...patch } })} />
      {shipsElsewhere(v) && <p className="quiet gap-top">Billed to {v.billTo!.name}{v.billTo!.stateCode && `, ${stateName(v.billTo!.stateCode)}`}.</p>}
    </section>
  );
}

function Transport({ d, set, err, view }: Part & { view: EwayView }) {
  const mode = EWAY_MODES.find((m) => m.value === d.mode) ?? EWAY_MODES[0];
  const road = d.mode === 1;
  const vehicle = road || d.mode === 4;
  const pickTransporter = (name: string) => {
    const known = view.transporters.find((t) => t.name.toLowerCase() === name.trim().toLowerCase());
    set({ transporterName: name, ...(known?.id ? { transporterId: known.id } : {}) });
  };
  return (
    <section>
      <h3 className="form-title">Transport</h3>
      <Segmented label="How the goods travel" value={String(d.mode)} onChange={(x) => set({ mode: Number(x) as EwayDetails['mode'] })} options={EWAY_MODES.map((m) => ({ value: String(m.value), label: m.label }))} />
      <div className="grid3">
        {vehicle && <Field label="Vehicle number" required={road && !d.transporterId} error={err('vehicleNo')} hint={road ? 'Or the transporter\'s ID, if they will add the vehicle' : 'Or the bill of lading number below'}><Input className="mono" list="eway-vehicles" value={d.vehicleNo} maxLength={18} placeholder="TN10AB1234" onChange={(e) => set({ vehicleNo: e.target.value.toUpperCase() })} onBlur={() => set({ vehicleNo: cleanVehicle(d.vehicleNo) })} /></Field>}
        {road && <Field label="Kind of vehicle"><Select value={d.vehicleType} onChange={(vehicleType) => set({ vehicleType: vehicleType || 'R' })} options={[{ value: 'R', label: 'Regular' }, { value: 'O', label: 'Over-dimensional cargo' }]} /></Field>}
        <Field label="Distance in km" error={err('distance')} hint="0 = the portal works it out"><NumberInput value={d.distance} decimals={0} onChange={(distance) => set({ distance })} /></Field>
        <Field label="Transporter's name"><Input list="eway-transporters" value={d.transporterName} maxLength={100} onChange={(e) => pickTransporter(e.target.value)} /></Field>
        <Field label="Transporter's ID" error={err('transporterId')} hint="Their GSTIN or TRANSIN. Your own GSTIN if you carry the goods."><Input className="mono" value={d.transporterId} maxLength={18} onChange={(e) => set({ transporterId: cleanGstin(e.target.value) })} /></Field>
        <Field label={capital(mode.document)} required={!road && d.mode !== 4} error={err('docNo')} hint={d.mode === 2 ? 'Starts with P, F or L' : road ? 'Optional' : undefined}><Input className="mono" value={d.docNo} maxLength={20} onChange={(e) => set({ docNo: e.target.value.toUpperCase() })} /></Field>
        <Field label={capital(mode.document.replace('number', 'date'))} required={!!d.docNo || (!road && d.mode !== 4)} error={err('docDate')}><DateInput value={d.docDate} onChange={(docDate) => set({ docDate })} /></Field>
      </div>
      <datalist id="eway-vehicles">{view.vehicles.map((x) => <option key={x} value={x} />)}</datalist>
      <datalist id="eway-transporters">{view.transporters.map((t) => <option key={t.name} value={t.name} />)}</datalist>
    </section>
  );
}

function InFile({ v }: { v: Voucher }) {
  const lines = v.lines.filter((l) => l.taxable >= 0);
  const taxed = v.type !== 'challan';
  return (
    <details>
      <summary>Items in the file ({lines.length}), total {money(taxed ? v.total : v.taxable)}</summary>
      <table className="table compact">
        <thead><tr><th>Item</th><th>HSN/SAC</th><th className="r">Quantity</th><th className="r">Before GST</th><th className="r">GST</th></tr></thead>
        <tbody>{lines.map((l) => <tr key={l.id}><td>{l.name}{!isGoods(l) && <span className="quiet"> (service)</span>}</td><td className="mono">{l.hsn}</td><td className="r">{qtyText(l.qty)} {ewayUnit(l.unit, l.hsn)}</td><td className="r">{money(l.taxable)}</td><td className="r">{taxed ? `${l.gstRate}%` : 'none'}</td></tr>)}</tbody>
      </table>
    </details>
  );
}

function Checks({ list, what }: { list: EwayProblem[]; what: string }) {
  const errors = list.filter((p) => p.level === 'error');
  const warnings = list.filter((p) => p.level === 'warn');
  return (
    <div className={cx('eway-check', errors.length ? 'todo' : 'ready')} role="status">
      <h3>{errors.length ? <><TriangleAlert size={16} /> Still needed ({errors.length})</> : <><CheckCircle2 size={16} /> Ready. Every field the portal checks is filled in.</>}</h3>
      {errors.length > 0 && <ul>{errors.map((p) => <li key={p.text}>{p.text}</li>)}</ul>}
      {warnings.length > 0 && <ul className="warnings">{warnings.map((p) => <li key={p.text}><Info size={14} className="inline" />{p.text}</li>)}</ul>}
      {errors.some((p) => !p.field) && <p className="quiet">To change the customer or the items, close this and edit the {what}.</p>}
    </div>
  );
}

/* ------------------------------ Uploading, and the number ------------------------------ */

function Steps({ file, onShow, children }: { file: string; onShow: () => void; children?: ReactNode }) {
  return (
    <ol className="how">
      <li><span>Open the portal and sign in. It asks for the OTP sent to your phone.</span><Button small icon={ExternalLink} onClick={openPortal}>Open the portal</Button></li>
      <li><span>In the menu on the left, choose <b>e-Waybill &gt; Generate Bulk</b>.</span></li>
      <li><span>Press <b>Choose File</b> and pick <b className="eway-file">{baseName(file)}</b>. Press <b>Upload</b>, check the line it shows, then press <b>Generate</b>.</span><Button small icon={FolderOpen} onClick={onShow}>Show the file</Button></li>
      {children}
    </ol>
  );
}
const IfRefused = () => <p className="quiet eway-hint">Nothing is created on the portal until you press Generate. If it shows an error for a line, correct it here and upload the new file.</p>;

function NumberDialog({ v, view, details, file, onBack, onClose }: { v: Voucher; view: EwayView; details: EwayDetails; file: string; onBack: () => void; onClose: () => void }) {
  const { state, refresh } = useApp();
  const r = view.record;
  const firstDay = r.madeOn ?? (state.today < v.date ? v.date : state.today);
  const f = useForm<{ number: string; madeOn: ISODate | ''; validTo: ISODate | '' }>({ number: ewayNumberText(r.number), madeOn: firstDay, validTo: r.validTo ?? ewayValidTo(firstDay, details) });
  const typedEnd = useRef(!!r.validTo);
  const x = f.value;
  const save = () => f.submit(async () => {
    await api.eway.setNumber(v.id, x);
    await refresh();
    onClose();
    toast.ok(`e-Way bill ${ewayNumberText(x.number.replace(/\D/g, ''))} saved. It now prints on the ${VOUCHERS[v.type].label.toLowerCase()}.`);
  });
  return (
    <Dialog title={file && !r.number ? 'Upload the file' : 'e-Way bill number'} subtitle={`${VOUCHERS[v.type].label} ${v.number}, ${v.partyName}`} width={640} onClose={onClose} onSave={() => void save()} busy={f.busy}
      footer={<>{!r.number && <Button onClick={onBack}>Change the details</Button>}<span className="push" /><Button onClick={onClose}>{file && !r.number ? 'I will do it later' : 'Cancel'}</Button><Button kind="primary" busy={f.busy} onClick={() => void save()}>Save the number</Button></>}>
      {file && !r.number && <Steps file={file} onShow={() => void api.eway.showFile(v.id).catch(failed)}><li><span>The portal shows the e-Way bill number. Enter it here.</span></li></Steps>}
      {file && !r.number && <IfRefused />}
      <div className="grid3" onKeyDown={enterMovesOn}>
        <Field label="e-Way bill number" required span={3} error={f.err('number')} hint="12 digits (14 from 1 January 2027)"><Input className="mono big" autoFocus inputMode="numeric" maxLength={24} value={x.number} onChange={(e) => f.set({ number: e.target.value })} /></Field>
        <Field label="Made on" required error={f.err('madeOn')}><DateInput value={x.madeOn} max={state.today} onChange={(madeOn) => f.set({ madeOn, ...(typedEnd.current || !madeOn ? {} : { validTo: ewayValidTo(madeOn, details) }) })} /></Field>
        <Field label="Valid until" span={2} error={f.err('validTo')} hint={details.distance ? `${details.distance} km: the portal shows the exact date` : 'As shown on the portal'}><DateInput value={x.validTo} onChange={(validTo) => { typedEnd.current = true; f.set({ validTo }); }} /></Field>
      </div>
    </Dialog>
  );
}

/* ------------------------------ Several at once ------------------------------ */

export function EwayBulk({ ids, onClose }: { ids: number[]; onClose: () => void }) {
  const { refresh } = useApp();
  const [r, setR] = useState<EwayFileResult | null>(null);
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    api.eway.makeFile(ids).then(async (x) => { setR(x); await refresh(); }, (e) => { toast.error(e instanceof ApiError ? e.message : errorText(e)); onClose(); });
  }, [ids, onClose, refresh]);
  const n = r?.made.length ?? 0;
  return (
    <Dialog title="e-Way bill file" width={680} onClose={onClose} footer={<Button kind="primary" onClick={onClose}>Close</Button>}>
      {!r ? <Loading /> : (
        <>
          {n > 0 && (
            <>
              <Notice tone="good">One file is ready for {n} document{n === 1 ? '' : 's'}: {r.made.map((m) => m.number).join(', ')}.</Notice>
              <Steps file={r.file} onShow={() => void api.app.reveal(r.file).catch(failed)}><li><span>The portal shows a number for each one. Open each document and enter its number.</span></li></Steps>
              <IfRefused />
            </>
          )}
          {r.failed.length > 0 && (
            <>
              <h3 className="form-title">{n ? 'Not in the file' : 'Nothing could be put in a file yet'}</h3>
              <ul className="plain-list eway-failed">
                {r.failed.map((x) => (
                  <li key={x.id}>
                    <span className="cell-2"><span><b className="mono">{x.number}</b> {x.name}</span><small>{x.problems.slice(0, 3).join(' ')}{x.problems.length > 3 && ` And ${x.problems.length - 3} more.`}</small></span>
                    <Button small onClick={() => { onClose(); void go(`/view/${x.id}`); }}>Open</Button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </Dialog>
  );
}
