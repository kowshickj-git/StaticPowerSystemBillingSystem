import {
  ArrowLeft, Ban, ChevronDown, Copy, FileDown, FileImage, FileOutput, FileSpreadsheet, FolderInput, History, Mail, MessageCircle, MoreHorizontal, Pencil, PenLine, Plus, Printer, RotateCcw, Trash2, Unlink,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { formatDate, formatDateLong } from '@shared/dates';
import { EWAY_DOCS, ewayNumberText } from '@shared/eway';
import { inr } from '@shared/money';
import type { CopyKind } from '@shared/print';
import type { AuditEntry, OpenCredit, Voucher, VoucherType } from '@shared/types';
import { CONVERSIONS, DOC_TYPES, PRINTABLE_DOCS, VOUCHERS } from '@shared/vouchers';
import { api, errorText } from '../lib/api';
import { exportDocument } from '../lib/exports';
import { go, goBack, to, type Route } from '../lib/router';
import { useAction, useApp, useHotkeys, useQuery } from '../lib/state';
import { ask, askText, toast } from '../ui/dialogs';
import { Button, Card, cx, Empty, IconButton, Loading, Menu, Notice, Page, Select, StatusPill } from '../ui/kit';
import { PagePreview } from '../ui/preview';
import { Attachments } from './DocEditor';
import { EwayCard } from './Eway';
import { EntryDialog, type EntryRequest } from './Money';

type CopySet = 'original' | 'duplicate' | 'triplicate' | 'all' | 'none';
const COPIES: Record<CopySet, CopyKind[]> = { original: ['original'], duplicate: ['duplicate'], triplicate: ['triplicate'], all: ['original', 'duplicate', 'triplicate'], none: ['none'] };

/** Opens the right screen for changing an entry. */
export function editVoucher(v: Pick<Voucher, 'id' | 'type'>, open: (r: EntryRequest) => void): void {
  if (DOC_TYPES.includes(v.type)) void go(`/edit/${v.id}`);
  else open({ type: v.type, id: v.id });
}

export function VoucherView({ route }: { route: Route }) {
  const id = Number(route.parts[1]);
  const { data: v, error } = useQuery(() => api.vouchers.get(id), [id]);
  if (error && !v) return <Page title="Not found"><Empty title={error} action={<Button onClick={() => void go('/')}>Go to the dashboard</Button>} /></Page>;
  if (!v || v.id !== id) return <Loading />;
  return <View key={id} v={v} route={route} />;
}

function View({ v, route }: { v: Voucher; route: Route }) {
  const app = useApp();
  const { state } = app;
  const { busy, run } = useAction();
  const [entry, setEntry] = useState<EntryRequest | null>(null);
  const [templateId, setTemplateId] = useState<number | null>(v.templateId);
  const [copies, setCopies] = useState<CopySet>('original');
  const [working, setWorking] = useState('');

  const meta = VOUCHERS[v.type];
  const what = meta.label.toLowerCase();
  const printable = PRINTABLE_DOCS.includes(v.type);
  const hasCopies = v.type === 'invoice' || v.type === 'challan';
  const cancelled = v.status === 'cancelled';
  const locked = !!state.prefs.lockDate && v.date <= state.prefs.lockDate;
  const template = state.templates.find((t) => t.id === templateId) ?? state.templates.find((t) => t.isDefault) ?? state.templates[0];
  const opt = useMemo(() => ({ templateId: template.id, copies: hasCopies ? COPIES[copies] : undefined }), [template.id, copies, hasCopies]);

  const page = useQuery(() => api.docs.html(v.id, { ...opt, copies: hasCopies ? [COPIES[copies][0]] : undefined }), [v.id, v.updatedAt, opt]);

  const work = async (name: string, job: () => Promise<unknown>) => {
    if (working) return;
    setWorking(name);
    try { await job(); } catch (e) { toast.error(errorText(e)); } finally { setWorking(''); }
  };
  const makePdf = (sign = false) => work('pdf', () => exportDocument(v.id, 'pdf', state, { ...opt, sign }));
  const makeExcel = () => work('xlsx', () => exportDocument(v.id, 'xlsx', state, opt));
  const print = () => work('print', () => api.docs.print(v.id, opt));
  const share = (by: 'whatsapp' | 'email') => work('share', async () => {
    await api.docs.share(v.id, by, opt);
    toast.info(`The PDF is copied. In the ${by === 'whatsapp' ? 'chat' : 'email'}, press Ctrl+V to attach it, then send.`);
  });

  // "Save and make a PDF" and "Save and print" arrive here.
  const started = useRef(false);
  useEffect(() => {
    const todo = route.query.get('do');
    if (!todo || started.current) return;
    started.current = true;
    void go(`/view/${v.id}`, { replace: true, force: true });
    if (todo === 'pdf') void makePdf();
    if (todo === 'print') void print();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const edit = () => { if (!cancelled) editVoucher(v, setEntry); };
  useHotkeys({ 'ctrl+e': edit, 'ctrl+p': () => void print() });

  const cancel = async () => {
    const settled = v.settledBy.length;
    const reason = await askText({
      title: `Cancel ${what} ${v.number}?`,
      body: <>The number stays on record as cancelled, and the amounts are removed from your accounts.{settled > 0 && ` ${inr(v.settled)} already adjusted against it will become an advance.`} You can restore it later.</>,
      input: { label: 'Reason (optional)', placeholder: 'For example: wrong customer' }, confirm: `Cancel this ${what}`, cancel: 'Keep it', danger: true,
    });
    if (reason !== null) await run(() => api.vouchers.cancel(v.id, reason), `${v.number} cancelled`);
  };
  const remove = async () => {
    const series = v.type === 'invoice' || v.type === 'credit_note';
    const ok = await ask({
      title: `Delete ${what} ${v.number}?`, danger: true, confirm: 'Delete for good', cancel: 'Keep it',
      body: (
        <>
          <p>This removes it from your accounts and stock{v.files.length ? `, along with ${v.files.length} attached file${v.files.length === 1 ? '' : 's'}` : ''}. It cannot be undone. The Edit Log keeps a record.</p>
          {series && <p>If the customer has already received it, choose Cancel instead. GST expects {what} numbers without gaps.</p>}
          {v.settledBy.length > 0 && <p>{inr(v.settled)} already adjusted against it will become an advance.</p>}
          {v.eway?.number && <p>It has e-Way bill {ewayNumberText(v.eway.number)}. If the goods did not move, cancel that on the portal too, within 24 hours of making it.</p>}
        </>
      ),
    });
    if (!ok) return;
    const done = await run(async () => { await api.vouchers.remove(v.id); await go(`/list/${v.type}`, { replace: true, force: true }); return true; }, `${v.number} deleted`);
    if (!done) return;
  };

  const converts = cancelled ? [] : (CONVERSIONS[v.type] ?? []);
  const total = v.type === 'receipt' || v.type === 'payment' ? v.amount : v.total;

  return (
    <Page
      className="view-page"
      back={<IconButton icon={ArrowLeft} label="Back" onClick={() => void goBack(`/list/${v.type}`)} />}
      title={<>{meta.label} {v.number} <StatusPill status={v.status} pay={v.payStatus} converted={!meta.posts && v.converted} /></>}
      subtitle={`${v.about || meta.label}, ${formatDateLong(v.date)}`}
      actions={
        <>
          {!cancelled && <Button icon={Pencil} onClick={edit} disabled={locked} title={locked ? 'The books are locked for this date' : undefined} hint="Ctrl E">Edit</Button>}
          <Button icon={Printer} busy={working === 'print'} onClick={print} hint="Ctrl P">Print</Button>
          {printable && <Button icon={FileSpreadsheet} busy={working === 'xlsx'} onClick={makeExcel}>Excel</Button>}
          <Button kind="primary" icon={FileDown} busy={working === 'pdf'} onClick={() => makePdf()}>PDF</Button>
          <Menu label="Send" items={[
            { label: 'WhatsApp', icon: MessageCircle, run: () => void share('whatsapp') },
            { label: 'Email', icon: Mail, run: () => void share('email') },
            { label: 'Copy the PDF, to paste anywhere', icon: Copy, run: () => void work('share', async () => { await api.docs.copy(v.id, 'pdf', opt); toast.ok('PDF copied. Press Ctrl+V to paste it.'); }) },
          ]}>{(p) => <Button {...p} icon={MessageCircle} busy={working === 'share'}>Send<ChevronDown size={14} className="inline" /></Button>}</Menu>
          <Menu label="More" items={[
            { label: 'Save PDF as...', icon: FolderInput, run: () => void work('pdf', () => exportDocument(v.id, 'pdf', state, opt, true)) },
            printable && { label: 'Save Excel as...', icon: FolderInput, run: () => void work('xlsx', () => exportDocument(v.id, 'xlsx', state, opt, true)) },
            { label: 'Save as a picture', icon: FileImage, run: () => void work('share', () => exportDocument(v.id, 'png', state, opt)) },
            printable && !cancelled && !!state.prefs.signCert && !state.prefs.signAlways && { label: 'Digitally signed PDF', icon: PenLine, run: () => void makePdf(true) },
            DOC_TYPES.includes(v.type) && { label: `New ${what} from this one`, icon: Copy, line: true, run: () => void go(to(`/new/${v.type}`, { copy: v.id })) },
            ...converts.map((t: VoucherType) => ({ label: `Make ${/^[aeio]/i.test(VOUCHERS[t].label) ? 'an' : 'a'} ${VOUCHERS[t].label.toLowerCase()}`, icon: FileOutput, run: () => void go(to(`/new/${t}`, { from: v.id })) })),
            cancelled
              ? { label: `Restore this ${what}`, icon: RotateCcw, line: true, disabled: locked, run: () => void run(() => api.vouchers.restore(v.id), `${v.number} restored`) }
              : { label: `Cancel this ${what}`, icon: Ban, line: true, disabled: locked, run: () => void cancel() },
            { label: 'Delete', icon: Trash2, danger: true, disabled: locked, run: () => void remove() },
          ]}>{(p) => <IconButton {...p} icon={MoreHorizontal} label="More" className="boxed" disabled={busy} />}</Menu>
        </>
      }
    >
      {cancelled && <Notice tone="warn" action={!locked && <Button small icon={RotateCcw} onClick={() => run(() => api.vouchers.restore(v.id), `${v.number} restored`)}>Restore</Button>}>This {what} is cancelled{v.cancelReason && `: ${v.cancelReason}`}. Its number stays on record, but it is not counted in your accounts.</Notice>}
      {locked && !cancelled && <Notice>The books are locked up to {formatDate(state.prefs.lockDate)}, so this {what} cannot be changed. You can still export it and attach files.</Notice>}

      <div className="view-grid">
        <div className="view-sheet">
          {(printable || hasCopies) && (
            <div className="sheet-bar">
              {printable && <Select aria-label="Template" value={String(template.id)} onChange={(t) => setTemplateId(Number(t))} options={state.templates.map((t) => ({ value: String(t.id), label: `${t.name} template` }))} />}
              {hasCopies && (
                <Select aria-label="Copy" value={copies} onChange={setCopies} options={[
                  { value: 'original', label: 'Original copy' }, { value: 'duplicate', label: 'Duplicate copy' }, { value: 'triplicate', label: 'Triplicate copy' },
                  { value: 'all', label: 'All three copies' }, { value: 'none', label: 'No copy name' },
                ]} />
              )}
            </div>
          )}
          {page.error ? <Notice tone="bad">{page.error}</Notice> : <PagePreview html={page.data ?? ''} maxScale={1.05} label={`${meta.label} ${v.number}`} />}
        </div>

        <div className="view-side">
          {meta.settles && !cancelled && <Payments v={v} onPay={setEntry} />}
          {EWAY_DOCS.includes(v.type) && <EwayCard v={v} />}
          {(v.type === 'receipt' || v.type === 'payment' || v.type === 'credit_note' || v.type === 'debit_note') && !cancelled && v.partyId && <Adjusted v={v} />}
          {!meta.settles && !meta.posts && converts.length > 0 && !v.converted && (
            <Card title="Next step"><div className="stack">{converts.map((t) => <Button key={t} icon={FileOutput} onClick={() => void go(to(`/new/${t}`, { from: v.id }))}>Make {/^[aeio]/i.test(VOUCHERS[t].label) ? 'an' : 'a'} {VOUCHERS[t].label.toLowerCase()}</Button>)}</div></Card>
          )}
          {v.links.length > 0 && (
            <Card title="Linked documents">
              <ul className="plain-list">
                {v.links.map((l) => (
                  <li key={l.id}><button type="button" className="link" onClick={() => void go(`/view/${l.id}`)}>{VOUCHERS[l.type].label} {l.number}</button><span className="quiet">{formatDate(l.date)}</span></li>
                ))}
              </ul>
            </Card>
          )}
          <Attachments id={v.id} files={[]} onChange={() => undefined} important={v.type === 'purchase' || v.type === 'expense'} />
          {v.narration && <Card title="Private note"><p className="pre">{v.narration}</p></Card>}
          {v.entries.length > 0 && !cancelled && (
            <Card title="Accounting entry" subtitle="Posted automatically">
              <table className="table compact entry-table">
                <tbody>
                  {v.entries.map((e) => (
                    <tr key={`${e.ledgerId}-${e.debit}-${e.note}`}>
                      <td className={cx(e.credit > 0 && 'to')}><button type="button" className="link" onClick={() => void go(to('/report/ledger', { ledgerId: e.ledgerId }))}>{e.ledgerName}</button></td>
                      <td className="r">{inr(e.debit || e.credit)} {e.debit ? 'Dr' : 'Cr'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          )}
          <HistoryCard id={v.id} stamp={v.updatedAt} created={v.createdAt} total={total} />
        </div>
      </div>
      {entry && <EntryDialog request={entry} onClose={() => setEntry(null)} />}
    </Page>
  );
}

/* ------------------------------ Payments on a bill ------------------------------ */

function Payments({ v, onPay }: { v: Voucher; onPay: (r: EntryRequest) => void }) {
  const { run } = useAction();
  const sales = v.type === 'invoice';
  const side = sales ? 'receivable' : 'payable';
  const credits = useQuery(async () => (v.partyId && v.balance > 0 ? api.vouchers.openCredits(v.partyId, side) : []), [v.partyId, v.balance, side]);
  const paidNow = v.type === 'expense' && !!v.accountId;
  const share = v.total > 0 ? Math.min(100, (v.settled / v.total) * 100) : 100;

  const unlink = async (creditId: number, number: string, amount: number) => {
    if (await ask({ title: `Remove ${number} from this bill?`, body: `${inr(amount)} will stay in your accounts as an advance, and this bill will become unpaid by that amount.`, confirm: 'Remove it', danger: true })) {
      await run(() => api.vouchers.removeAllocation(creditId, v.id), 'Removed from this bill');
    }
  };
  const useCredit = (c: OpenCredit) => {
    const amount = Math.min(c.available, v.balance);
    return run(() => api.vouchers.applyCredit(c.id, v.id, amount), `${inr(amount)} adjusted from ${c.number}`);
  };

  return (
    <Card title={sales ? 'Payment received' : 'Payment made'}>
      <div className="meter" role="img" aria-label={`${Math.round(share)}% paid`}><i style={{ width: `${share}%` }} /></div>
      <dl className="facts">
        <div><dt>Total</dt><dd>{inr(v.total)}</dd></div>
        <div><dt>{sales ? 'Received' : 'Paid'}</dt><dd>{inr(v.settled)}</dd></div>
        <div className="strong"><dt>Balance</dt><dd>{inr(v.balance)}</dd></div>
        {v.dueDate && v.balance > 0 && <div><dt>Due</dt><dd className={cx(v.payStatus === 'overdue' && 'bad-text')}>{formatDate(v.dueDate)}</dd></div>}
      </dl>
      {paidNow && <p className="quiet">Paid from {v.accountName}{v.mode && ` by ${v.mode}`}.</p>}
      {v.settledBy.length > 0 && (
        <ul className="plain-list">
          {v.settledBy.map((s) => (
            <li key={s.voucherId}>
              <span><button type="button" className="link" onClick={() => void go(`/view/${s.voucherId}`)}>{s.voucherNumber}</button> <span className="quiet">{formatDate(s.voucherDate)}</span></span>
              <span>{inr(s.amount)} <IconButton icon={Unlink} size={14} label={`Remove ${s.voucherNumber} from this bill`} onClick={() => void unlink(s.voucherId, s.voucherNumber, s.amount)} /></span>
            </li>
          ))}
        </ul>
      )}
      {v.balance > 0 && v.partyId && (
        <div className="stack">
          {credits.data?.map((c) => (
            <div key={c.id} className="credit-offer">
              <span>{c.type === 'receipt' || c.type === 'payment' ? 'Advance' : 'Credit'} of <b>{inr(c.available)}</b> in {c.number}</span>
              <Button small onClick={() => void useCredit(c)}>Use it</Button>
            </div>
          ))}
          <Button kind="primary" icon={Plus} onClick={() => onPay({ type: sales ? 'receipt' : 'payment', partyId: v.partyId!, billId: v.id })}>{sales ? 'Record money received' : 'Record a payment'}</Button>
        </div>
      )}
    </Card>
  );
}

/** What a receipt, payment or note was used for. */
function Adjusted({ v }: { v: Voucher }) {
  const { run } = useAction();
  const unlink = async (billId: number | null, number: string, amount: number) => {
    if (await ask({ title: `Remove ${number}?`, body: `That bill will become unpaid by ${inr(amount)}, and the money will be free to use for another bill.`, confirm: 'Remove it', danger: true })) {
      await run(() => api.vouchers.removeAllocation(v.id, billId), 'Removed');
    }
  };
  return (
    <Card title="Used for">
      {v.allocations.length > 0 ? (
        <ul className="plain-list">
          {v.allocations.map((a) => (
            <li key={a.againstId ?? 0}>
              <span>{a.againstId ? <button type="button" className="link" onClick={() => void go(`/view/${a.againstId}`)}>{a.againstNumber}</button> : a.againstNumber}</span>
              <span>{inr(a.amount)} <IconButton icon={Unlink} size={14} label={`Remove ${a.againstNumber}`} onClick={() => void unlink(a.againstId, a.againstNumber, a.amount)} /></span>
            </li>
          ))}
        </ul>
      ) : <p className="quiet">Not used for any bill yet.</p>}
      {v.balance > 0 && <p><b>{inr(v.balance)}</b> is still available. Open an unpaid bill to use it.</p>}
    </Card>
  );
}

function HistoryCard({ id, stamp, created }: { id: number; stamp: string; created: string; total: number }) {
  const [open, setOpen] = useState(false);
  const log = useQuery<AuditEntry[]>(async () => (open ? api.vouchers.history(id) : []), [id, stamp, open]);
  const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  return (
    <Card title="History" subtitle={`Created ${when(created)}${stamp !== created ? `. Last changed ${when(stamp)}` : ''}`} actions={<Button small icon={History} onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Show'}</Button>}>
      {open && (
        <ol className="history">
          {log.data?.map((e) => (
            <li key={e.id}>
              <b>{e.action.charAt(0).toUpperCase() + e.action.slice(1)}</b> <span className="quiet">{when(e.at)}</span>
              {e.changes.map((c) => <div key={c.field} className="change"><span>{c.field}</span>{c.before && <del>{c.before}</del>}{c.after && <ins>{c.after}</ins>}</div>)}
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}
