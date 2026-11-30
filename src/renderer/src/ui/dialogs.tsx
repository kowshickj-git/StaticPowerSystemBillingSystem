import { AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/* ------------------------------ Small shared store ------------------------------ */

function store<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set: (next: T) => { value = next; listeners.forEach((l) => l()); },
    use: () => useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => value),
  };
}

/* ------------------------------ Messages ------------------------------ */

type Tone = 'ok' | 'error' | 'info';
interface Toast { id: number; tone: Tone; text: string; actions: { label: string; run: () => void }[] }
const toasts = store<Toast[]>([]);
let nextId = 1;

function show(tone: Tone, text: string, actions: Toast['actions'] = []): void {
  const id = nextId++;
  // A new message replaces the old one, but an error stays until it has been seen.
  toasts.set([{ id, tone, text, actions }, ...toasts.get().filter((t) => t.tone === 'error' && t.text !== text)].slice(0, 3));
  setTimeout(() => dismiss(id), tone === 'error' ? 9000 : actions.length ? 10000 : 4000);
}
const dismiss = (id: number) => toasts.set(toasts.get().filter((t) => t.id !== id));

export const toast = {
  ok: (text: string, actions?: Toast['actions']) => show('ok', text, actions),
  error: (text: string) => show('error', text),
  info: (text: string, actions?: Toast['actions']) => show('info', text, actions),
};

export function Toasts() {
  const list = toasts.use();
  return createPortal(
    <div className="toasts">
      {list.map((t) => (
        <div key={t.id} className={`toast ${t.tone}`} role={t.tone === 'error' ? 'alert' : 'status'}>
          {t.tone === 'ok' ? <CheckCircle2 size={18} /> : t.tone === 'error' ? <AlertTriangle size={18} /> : <Info size={18} />}
          <span>{t.text}</span>
          {t.actions.map((a) => <button key={a.label} type="button" className="toast-action" onClick={() => { a.run(); dismiss(t.id); }}>{a.label}</button>)}
          <button type="button" className="toast-close" aria-label="Dismiss" onClick={() => dismiss(t.id)}><X size={15} /></button>
        </div>
      ))}
    </div>,
    document.body,
  );
}

/* ------------------------------ Dialog window ------------------------------ */

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function Dialog({ title, subtitle, onClose, onSave, children, footer, width = 520, side = false, busy = false }: {
  title: string; subtitle?: ReactNode; onClose: () => void; onSave?: () => void; children: ReactNode; footer?: ReactNode; width?: number; side?: boolean; busy?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = busy ? () => undefined : onClose;
  const save = useRef(onSave);
  save.current = busy ? undefined : onSave;

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const el = box.current!;
    const first = el.querySelector<HTMLElement>('[autofocus], [data-autofocus]') ?? el.querySelector<HTMLElement>('.dialog-body input:not([type=hidden]):not([disabled]), .dialog-body select, .dialog-body textarea') ?? el;
    first.focus();
    const onKey = (e: KeyboardEvent) => {
      // Only the dialog on top responds.
      const all = document.querySelectorAll('[data-dialog]');
      if (all[all.length - 1] !== el) return;
      if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); close.current(); }
      if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 's') { e.preventDefault(); if (!e.repeat) save.current?.(); }
      if (e.key === 'Tab') {
        const list = Array.from(el.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((x) => x.offsetParent !== null);
        if (!list.length) return;
        const last = list[list.length - 1];
        if (e.shiftKey && (document.activeElement === list[0] || document.activeElement === el)) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); list[0].focus(); }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      if (before?.isConnected) before.focus();
    };
  }, []);

  return createPortal(
    <div className={`backdrop${side ? ' side' : ''}`} onMouseDown={(e) => { if (e.target === e.currentTarget && side) close.current(); }}>
      <div ref={box} className="dialog" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} data-dialog style={{ width }}>
        <div className="dialog-head">
          <div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div>
          <button type="button" className="icon-btn" aria-label="Close" title="Close (Esc)" onClick={() => close.current()} disabled={busy}><X size={18} /></button>
        </div>
        <div className="dialog-body">{children}</div>
        {footer && <div className="dialog-foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

/* ------------------------------ Questions ------------------------------ */

interface Question {
  title: string;
  body?: ReactNode;
  confirm?: string;
  cancel?: string;
  danger?: boolean;
  /** Asks for a line of text as well. */
  input?: { label: string; placeholder?: string; required?: boolean; mustEqual?: string };
}
interface Pending extends Question { id: number; done: (answer: string | null) => void }
const questions = store<Pending[]>([]);

function open(q: Question): Promise<string | null> {
  return new Promise((resolve) => {
    const id = nextId++;
    questions.set([...questions.get(), { ...q, id, done: (a) => { questions.set(questions.get().filter((x) => x.id !== id)); resolve(a); } }]);
  });
}
/** Yes or no. */
export const ask = async (q: Question): Promise<boolean> => (await open(q)) !== null;
/** A line of text, or null when cancelled. */
export const askText = (q: Question & { input: NonNullable<Question['input']> }): Promise<string | null> => open(q);

function QuestionBox({ q }: { q: Pending }) {
  const [text, setText] = useState('');
  const want = q.input?.mustEqual;
  const ready = want ? text.trim().toLowerCase() === want.toLowerCase() : !q.input?.required || text.trim() !== '';
  return (
    <Dialog title={q.title} onClose={() => q.done(null)} width={460} footer={
      <>
        <button type="button" className="btn" onClick={() => q.done(null)} data-autofocus={q.danger && !q.input ? '' : undefined}>{q.cancel ?? 'Cancel'}</button>
        <button type="submit" form={`q${q.id}`} className={`btn ${q.danger ? 'danger' : 'primary'}`} disabled={!ready} data-autofocus={!q.danger && !q.input ? '' : undefined}>{q.confirm ?? 'Yes'}</button>
      </>
    }>
      <form id={`q${q.id}`} onSubmit={(e) => { e.preventDefault(); if (ready) q.done(text.trim()); }}>
        {q.body && <div className="question">{q.body}</div>}
        {q.input && (
          <label className="field"><span className="field-label">{q.input.label}</span>
            <input className="input" value={text} onChange={(e) => setText(e.target.value)} placeholder={q.input.placeholder} data-autofocus="" />
          </label>
        )}
      </form>
    </Dialog>
  );
}
export function Questions() {
  return <>{questions.use().map((q) => <QuestionBox key={q.id} q={q} />)}</>;
}
