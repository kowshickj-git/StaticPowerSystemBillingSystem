import { ChevronDown, Plus, X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type InputHTMLAttributes } from 'react';
import { createPortal } from 'react-dom';
import { cx } from './kit';

export interface Option<K extends string | number = number> {
  id: K;
  label: string;
  sub?: string;
  right?: string;
  /** Extra words to search by, such as a phone number. */
  words?: string;
  group?: string;
}

/**
 * A box you type into to find something in a list. The last row can create a new
 * entry. With `freeText`, whatever is typed is kept even when nothing matches.
 */
export function Combo<K extends string | number>({
  value, options, onPick, onCreate, createLabel = 'Add', text, onText, onClear, freeText = false, placeholder, className, emptyText = 'Nothing found', ...rest
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'> & {
  value: K | null;
  options: Option<K>[];
  onPick: (option: Option<K>) => void;
  onCreate?: (typed: string) => void;
  createLabel?: string;
  text?: string;
  onText?: (typed: string) => void;
  onClear?: () => void;
  freeText?: boolean;
  emptyText?: string;
}) {
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const [pos, setPos] = useState<CSSProperties>({ visibility: 'hidden' });

  const selected = value === null ? undefined : options.find((o) => o.id === value);
  const shown = freeText ? text ?? '' : typed ?? selected?.label ?? '';
  // Searching starts only after typing, so opening the list shows everything.
  const query = (typed ?? '').trim().toLowerCase();

  const matches = useMemo(() => {
    const words = query.split(/\s+/).filter(Boolean);
    const score = (o: Option<K>) => (o.label.toLowerCase().startsWith(query) ? 0 : 1);
    const found = words.length ? options.filter((o) => {
      const hay = `${o.label} ${o.sub ?? ''} ${o.words ?? ''}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    }).sort((a, b) => score(a) - score(b)) : options;
    return found.slice(0, 80);
  }, [options, query]);
  const exactAt = matches.findIndex((o) => o.label.toLowerCase() === query);
  const exact = exactAt >= 0;
  const canCreate = !!onCreate && !exact;
  const count = matches.length + (canCreate ? 1 : 0);

  const place = () => {
    const r = input.current?.getBoundingClientRect();
    if (!r || !panel.current) return;
    const below = innerHeight - r.bottom - 10;
    const above = r.top - 10;
    const up = below < 230 && above > below;
    const width = Math.min(Math.max(r.width, 300), innerWidth - 16);
    setPos({
      left: Math.max(8, Math.min(r.left, innerWidth - width - 8)), width, maxHeight: Math.min(340, up ? above : below),
      ...(up ? { bottom: innerHeight - r.top + 4 } : { top: r.bottom + 4 }), visibility: 'visible',
    });
  };
  useLayoutEffect(() => { if (open) place(); }, [open, count]);
  useEffect(() => {
    if (!open) return;
    const follow = (e: Event) => { if (!panel.current?.contains(e.target as Node)) place(); };
    const shut = (e: MouseEvent) => {
      if (!panel.current?.contains(e.target as Node) && e.target !== input.current) close();
    };
    window.addEventListener('resize', follow);
    document.addEventListener('scroll', follow, true);
    document.addEventListener('mousedown', shut);
    return () => {
      window.removeEventListener('resize', follow);
      document.removeEventListener('scroll', follow, true);
      document.removeEventListener('mousedown', shut);
    };
  });
  useEffect(() => { panel.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' }); }, [active, open]);

  const show = () => {
    if (open) return;
    setOpen(true);
    setActive(Math.max(0, query ? 0 : matches.findIndex((o) => o.id === value)));
  };
  const close = () => {
    setOpen(false);
    setTyped(null);
  };
  const choose = (i: number) => {
    const option = matches[i];
    const name = (typed ?? '').trim();
    close();
    if (option) onPick(option);
    else if (canCreate) onCreate!(name);
  };

  let group: string | undefined;
  return (
    <div className={cx('combo', className)}>
      <input
        ref={input} type="text" autoComplete="off" {...rest} className="input" placeholder={placeholder}
        role="combobox" aria-expanded={open} aria-controls={listId} aria-autocomplete="list" aria-activedescendant={open ? `${listId}-${active}` : undefined}
        value={shown}
        onFocus={(e) => { e.target.select(); rest.onFocus?.(e); }}
        onClick={show}
        onChange={(e) => {
          setTyped(e.target.value);
          setActive(0);
          setOpen(true);
          onText?.(e.target.value);
          if (!freeText && e.target.value === '' && onClear) onClear();
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); if (open) setActive((a) => Math.min(count - 1, a + 1)); else show(); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
          else if (e.key === 'Escape' && open) { e.preventDefault(); e.stopPropagation(); close(); }
          else if ((e.key === 'Enter' || e.key === 'Tab') && open && typed !== null && typed.trim() !== '') {
            // Free text is kept as typed unless it names something in the list.
            const keep = freeText && (e.key === 'Tab' || !matches.length) && !exact;
            if (keep) close();
            else if (count > 0 && (e.key === 'Enter' || active < matches.length)) {
              if (e.key === 'Enter') e.preventDefault();
              // A full name typed exactly wins over a longer name that starts the same way.
              choose(exact && active === 0 ? exactAt : active);
            } else close();
          } else if (e.key === 'Enter' && open && count > 0) { e.preventDefault(); choose(active); }
          else if (e.key === 'Tab') close();
          rest.onKeyDown?.(e);
        }}
      />
      {onClear && value !== null && !rest.disabled
        ? <button type="button" className="combo-btn" tabIndex={-1} aria-label="Clear" onClick={() => { close(); onClear(); input.current?.focus(); }}><X size={14} /></button>
        : <button type="button" className="combo-btn" tabIndex={-1} aria-label="Show list" disabled={rest.disabled} onMouseDown={(e) => { e.preventDefault(); input.current?.focus(); if (open) close(); else show(); }}><ChevronDown size={15} /></button>}
      {open && createPortal(
        <div ref={panel} id={listId} className="combo-list" role="listbox" style={pos} onMouseDown={(e) => e.preventDefault()}>
          {matches.map((o, i) => {
            const head = o.group && o.group !== group ? (group = o.group) : null;
            return (
              <div key={o.id} role="presentation">
                {head && <div className="combo-group">{head}</div>}
                <div id={`${listId}-${i}`} role="option" aria-selected={i === active} className={cx('combo-option', o.id === value && 'chosen')} onMouseMove={() => setActive(i)} onClick={() => choose(i)}>
                  <span><b>{o.label}</b>{o.sub && <small>{o.sub}</small>}</span>{o.right && <em>{o.right}</em>}
                </div>
              </div>
            );
          })}
          {!matches.length && !canCreate && <div className="combo-none">{emptyText}</div>}
          {canCreate && (
            <div id={`${listId}-${matches.length}`} role="option" aria-selected={active === matches.length} className="combo-option create" onMouseMove={() => setActive(matches.length)} onClick={() => choose(matches.length)}>
              <Plus size={15} /><span><b>{createLabel}{query ? ` "${(typed ?? '').trim()}"` : ''}</b></span>
            </div>
          )}
        </div>,
        document.body,
      )}
    </div>
  );
}
