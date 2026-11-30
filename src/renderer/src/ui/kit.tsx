import { ChevronDown, Inbox, Loader2, type LucideIcon } from 'lucide-react';
import {
  cloneElement, isValidElement, useEffect, useId, useLayoutEffect, useRef, useState,
  type ButtonHTMLAttributes, type ComponentProps, type CSSProperties, type InputHTMLAttributes, type ReactElement, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes,
} from 'react';
import { createPortal } from 'react-dom';
import { PERIOD_LABELS, periodRange, type ISODate, type PeriodPreset } from '@shared/dates';
import { parseNumber, rateText, scaled } from '@shared/money';
import type { PayStatus, VoucherStatus } from '@shared/types';
import { PAY_STATUS_LABELS } from '@shared/vouchers';

export const cx = (...names: (string | false | null | undefined)[]): string => names.filter(Boolean).join(' ');

/* ------------------------------ Buttons ------------------------------ */

type Kind = 'primary' | 'plain' | 'ghost' | 'danger' | 'soft';
export function Button({ kind = 'plain', icon: Icon, busy, small, hint, children, className, disabled, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & {
  kind?: Kind; icon?: LucideIcon; busy?: boolean; small?: boolean; hint?: string;
}) {
  return (
    <button type="button" {...rest} disabled={disabled || busy} className={cx('btn', kind !== 'plain' && kind, small && 'small', className)}>
      {busy ? <Loader2 size={16} className="spin" /> : Icon && <Icon size={16} />}
      {children && <span>{children}</span>}
      {hint && <kbd>{hint}</kbd>}
    </button>
  );
}
export function IconButton({ icon: Icon, label, className, size = 17, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { icon: LucideIcon; label: string; size?: number }) {
  return <button type="button" {...rest} className={cx('icon-btn', className)} aria-label={label} title={rest.title ?? label}><Icon size={size} /></button>;
}

/* ------------------------------ Form fields ------------------------------ */

export function Field({ label, hint, error, children, span, required, action, style }: {
  label: ReactNode; hint?: ReactNode; error?: string | null; children: ReactNode; span?: number; required?: boolean; action?: ReactNode; style?: CSSProperties;
}) {
  const id = useId();
  const child = isValidElement(children)
    ? cloneElement(children as ReactElement<Record<string, unknown>>, {
      id: (children.props as { id?: string }).id ?? id,
      'aria-invalid': error ? true : undefined,
      'aria-describedby': error || hint ? `${id}-note` : undefined,
    })
    : children;
  return (
    <div className={cx('field', error && 'invalid')} style={{ ...(span ? { gridColumn: `span ${span}` } : {}), ...style }}>
      <div className="field-top">
        <label className={cx('field-label', required && 'req')} htmlFor={id}>{label}</label>
        {action}
      </div>
      {child}
      {(error || hint) && <div id={`${id}-note`} className={error ? 'field-error' : 'field-hint'}>{error || hint}</div>}
    </div>
  );
}

export const Input = ({ className, ...rest }: ComponentProps<'input'>) => <input type="text" autoComplete="off" {...rest} className={cx('input', className)} />;

export function TextArea({ className, rows = 3, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea rows={rows} {...rest} className={cx('input area', className)} />;
}

export function Select<T extends string>({ value, onChange, options, className, placeholder, ...rest }: Omit<SelectHTMLAttributes<HTMLSelectElement>, 'onChange' | 'value'> & {
  value: T | ''; onChange: (v: T) => void; options: readonly { value: T; label: string; group?: string }[]; placeholder?: string;
}) {
  const groups = [...new Set(options.map((o) => o.group))];
  const render = (o: { value: string; label: string }) => <option key={o.value} value={o.value}>{o.label}</option>;
  return (
    <div className={cx('select', className)}>
      <select {...rest} className="input" value={value} onChange={(e) => onChange(e.target.value as T)}>
        {placeholder !== undefined && <option value="">{placeholder}</option>}
        {groups.length > 1
          ? groups.map((g) => (g ? <optgroup key={g} label={g}>{options.filter((o) => o.group === g).map(render)}</optgroup> : options.filter((o) => !o.group).map(render)))
          : options.map(render)}
      </select>
      <ChevronDown size={15} aria-hidden />
    </div>
  );
}

/** A number box. It shows Indian commas when idle and accepts sums such as 1500*2+250. */
export function NumberInput({ value, onChange, decimals = 2, blankZero = false, fixed = false, negative = false, className, onBlur, onFocus, ...rest }: Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'> & {
  value: number | null; onChange: (v: number) => void; decimals?: number; blankZero?: boolean; fixed?: boolean; negative?: boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const box = useRef<HTMLInputElement>(null);
  const justFocused = useRef(false);
  // Select the old value in the same instant the box is entered, so even the fastest
  // typing or pasting replaces it and can never be added to the end of it.
  useLayoutEffect(() => {
    if (!justFocused.current) return;
    justFocused.current = false;
    box.current?.select();
  }, [draft]);
  const bad = draft !== null && Number.isNaN(parseNumber(draft));
  const shown = value === null || (blankZero && value === 0) ? '' : fixed ? rateText(value) : new Intl.NumberFormat('en-IN', { maximumFractionDigits: decimals }).format(value);
  const accept = (text: string) => {
    const n = parseNumber(text);
    if (Number.isNaN(n) || (!negative && n < 0)) return;
    onChange(scaled(n, decimals) / 10 ** decimals);
  };
  return (
    <input
      ref={box} type="text" inputMode="decimal" autoComplete="off" {...rest} className={cx('input num', bad && 'bad', className)}
      value={draft ?? shown}
      onFocus={(e) => {
        const raw = value === null || (blankZero && value === 0) ? '' : String(value);
        justFocused.current = true;
        setDraft(raw);
        // A mouse click moves the cursor after this, so select again, but only if nothing was typed.
        const el = e.target;
        requestAnimationFrame(() => { if (document.activeElement === el && el.value === raw) el.select(); });
        onFocus?.(e);
      }}
      onChange={(e) => { setDraft(e.target.value); accept(e.target.value); }}
      onBlur={(e) => { if (draft !== null) accept(draft); setDraft(null); onBlur?.(e); }}
    />
  );
}
/** Rupees on screen, whole paise in the data. */
export function MoneyInput({ value, onChange, ...rest }: Omit<Parameters<typeof NumberInput>[0], 'value' | 'onChange' | 'decimals' | 'fixed'> & { value: number; onChange: (paise: number) => void }) {
  return <NumberInput blankZero {...rest} decimals={2} fixed value={value / 100} onChange={(v) => onChange(scaled(v, 2))} />;
}

export function DateInput({ value, onChange, className, ...rest }: Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'> & { value: ISODate | ''; onChange: (v: ISODate | '') => void }) {
  return <input type="date" min="2000-01-01" max="2099-12-31" {...rest} className={cx('input', className)} value={value} onChange={(e) => onChange(e.target.value)} />;
}

export function Check({ checked, onChange, children, disabled, hint }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode; disabled?: boolean; hint?: ReactNode }) {
  return (
    <label className={cx('check', disabled && 'disabled')}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>{children}{hint && <small>{hint}</small>}</span>
    </label>
  );
}

export function Segmented<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: readonly { value: T; label: string; count?: number }[]; label: string }) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={o.value === value} onClick={() => onChange(o.value)}>
          {o.label}{o.count !== undefined && <span className="count">{o.count}</span>}
        </button>
      ))}
    </div>
  );
}

/* ------------------------------ Drop-down menu ------------------------------ */

export interface MenuItem { label: string; icon?: LucideIcon; run: () => void; danger?: boolean; hint?: string; disabled?: boolean; line?: boolean }

export function Menu({ items, children, align = 'right', label }: { items: (MenuItem | null | false)[]; children: (props: { onClick: () => void; 'aria-haspopup': 'menu'; 'aria-expanded': boolean }) => ReactNode; align?: 'left' | 'right'; label: string }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<CSSProperties>({});
  const anchor = useRef<HTMLSpanElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const list = items.filter((i): i is MenuItem => !!i);

  useLayoutEffect(() => {
    if (!open) return;
    const r = (anchor.current!.firstElementChild ?? anchor.current!).getBoundingClientRect();
    const h = panel.current!.offsetHeight;
    const up = r.bottom + h + 10 > innerHeight && r.top > h + 10;
    setPos({ top: up ? r.top - h - 4 : r.bottom + 4, ...(align === 'right' ? { right: Math.max(8, innerWidth - r.right) } : { left: Math.max(8, Math.min(r.left, innerWidth - panel.current!.offsetWidth - 8)) }), visibility: 'visible' });
    panel.current!.querySelector<HTMLElement>('button:not([disabled])')?.focus();
  }, [open, align]);

  useEffect(() => {
    if (!open) return;
    const shut = (e: Event) => { if (!panel.current?.contains(e.target as Node) && !anchor.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => {
      const buttons = Array.from(panel.current?.querySelectorAll<HTMLElement>('button:not([disabled])') ?? []);
      const i = buttons.indexOf(document.activeElement as HTMLElement);
      if (e.key === 'Escape') { e.preventDefault(); setOpen(false); anchor.current?.querySelector('button')?.focus(); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); buttons[(i + 1) % buttons.length]?.focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); buttons[(i - 1 + buttons.length) % buttons.length]?.focus(); }
      else if (e.key === 'Tab') setOpen(false);
    };
    document.addEventListener('mousedown', shut);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', shut);
    document.addEventListener('scroll', shut, true);
    return () => {
      document.removeEventListener('mousedown', shut);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', shut);
      document.removeEventListener('scroll', shut, true);
    };
  }, [open]);

  return (
    <span ref={anchor} className="menu-anchor">
      {children({ onClick: () => setOpen((o) => !o), 'aria-haspopup': 'menu', 'aria-expanded': open })}
      {open && createPortal(
        <div ref={panel} className="menu" role="menu" aria-label={label} style={{ visibility: 'hidden', ...pos }}>
          {list.map((i) => (
            <button key={i.label} type="button" role="menuitem" disabled={i.disabled} className={cx(i.danger && 'danger', i.line && 'line')} onClick={(e) => { e.stopPropagation(); setOpen(false); i.run(); }}>
              {i.icon ? <i.icon size={16} /> : <span className="no-icon" />}<span>{i.label}</span>{i.hint && <kbd>{i.hint}</kbd>}
            </button>
          ))}
        </div>,
        document.body,
      )}
    </span>
  );
}

/* ------------------------------ Page pieces ------------------------------ */

export function Page({ title, subtitle, actions, back, children, className }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; back?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={cx('page', className)}>
      <header className="page-head">
        {back}
        <div className="page-title"><h1>{title}</h1>{subtitle && <p>{subtitle}</p>}</div>
        {actions && <div className="page-actions">{actions}</div>}
      </header>
      {children}
    </div>
  );
}

export function Card({ title, subtitle, actions, children, className, flush }: { title?: ReactNode; subtitle?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; flush?: boolean }) {
  return (
    <section className={cx('card', flush && 'flush', className)}>
      {(title || actions) && (
        <div className="card-head">
          <div>{title && <h2>{title}</h2>}{subtitle && <p>{subtitle}</p>}</div>
          {actions && <div className="card-actions">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

export function Empty({ title, children, icon: Icon = Inbox, action }: { title: string; children?: ReactNode; icon?: LucideIcon; action?: ReactNode }) {
  return <div className="empty"><Icon size={28} strokeWidth={1.5} aria-hidden /><h3>{title}</h3>{children && <p>{children}</p>}{action}</div>;
}
export const Loading = () => <div className="loading" role="status"><Loader2 size={20} className="spin" /><span>Loading</span></div>;

export function Notice({ tone = 'info', children, action }: { tone?: 'info' | 'warn' | 'bad' | 'good'; children: ReactNode; action?: ReactNode }) {
  return <div className={cx('notice', tone)} role={tone === 'bad' ? 'alert' : undefined}><div>{children}</div>{action}</div>;
}

/** Payment state, drawn like a status light: a coloured dot and always a word. */
export function StatusPill({ status, pay, converted }: { status: VoucherStatus; pay?: PayStatus; converted?: boolean }) {
  if (status === 'cancelled') return <span className="pill off"><i />Cancelled</span>;
  if (converted) return <span className="pill good"><i />Converted</span>;
  if (!pay || pay === 'none') return null;
  return <span className={cx('pill', { paid: 'good', partial: 'warn', unpaid: 'idle', overdue: 'bad' }[pay])}><i />{PAY_STATUS_LABELS[pay]}</span>;
}

/** A headline figure. */
export function Stat({ label, value, sub, tone, onClick }: { label: string; value: ReactNode; sub?: ReactNode; tone?: 'good' | 'bad' | 'warn'; onClick?: () => void }) {
  const body = <><span className="stat-label">{label}</span><span className={cx('stat-value', tone)}>{value}</span>{sub && <span className="stat-sub">{sub}</span>}</>;
  return onClick ? <button type="button" className="stat" onClick={onClick}>{body}</button> : <div className="stat">{body}</div>;
}

/* ------------------------------ Period chooser ------------------------------ */

export interface Period { preset: PeriodPreset; from: ISODate; to: ISODate }
export const makePeriod = (preset: Exclude<PeriodPreset, 'custom'>): Period => ({ preset, ...periodRange(preset) });

export function PeriodPicker({ value, onChange, asOf = false }: { value: Period; onChange: (p: Period) => void; asOf?: boolean }) {
  return (
    <div className="period">
      {!asOf && (
        <Select aria-label="Period" value={value.preset} onChange={(preset) => onChange(preset === 'custom' ? { ...value, preset } : makePeriod(preset))}
          options={(Object.keys(PERIOD_LABELS) as PeriodPreset[]).map((p) => ({ value: p, label: PERIOD_LABELS[p] }))} />
      )}
      {!asOf && <DateInput aria-label="From date" value={value.from} onChange={(from) => from && onChange({ preset: 'custom', from, to: value.to })} />}
      <span className="period-to">{asOf ? 'As on' : 'to'}</span>
      <DateInput aria-label={asOf ? 'As on date' : 'To date'} value={value.to} onChange={(end) => end && onChange({ preset: 'custom', from: value.from, to: end })} />
    </div>
  );
}
