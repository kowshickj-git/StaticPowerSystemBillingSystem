import { ArrowDown, ArrowUp } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { Button, cx } from './kit';

export interface Column<T> {
  key: string;
  label: string;
  cell: (row: T) => ReactNode;
  align?: 'right' | 'center';
  width?: number | string;
  /** Makes the column sortable. */
  sort?: (row: T) => string | number;
  foot?: ReactNode;
  className?: string;
}

const PAGE = 200;

export function DataTable<T>({ columns, rows, rowKey, onOpen, selected, onSelect, empty, dim, label }: {
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string | number;
  onOpen?: (row: T) => void;
  selected?: Set<string | number>;
  onSelect?: (next: Set<string | number>) => void;
  empty?: ReactNode;
  dim?: (row: T) => boolean;
  label: string;
}) {
  const [order, setOrder] = useState<{ key: string; down: boolean } | null>(null);
  const [limit, setLimit] = useState(PAGE);

  const sorted = useMemo(() => {
    const by = order && columns.find((c) => c.key === order.key)?.sort;
    if (!by) return rows;
    const dir = order!.down ? -1 : 1;
    return [...rows].sort((a, b) => {
      const x = by(a);
      const y = by(b);
      return dir * (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'en', { numeric: true }));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, order]);

  if (!rows.length && empty) return <>{empty}</>;
  const allOn = !!selected && rows.length > 0 && rows.every((r) => selected.has(rowKey(r)));

  return (
    <div className="table-wrap">
      <table className="table" aria-label={label}>
        <thead>
          <tr>
            {onSelect && (
              <th className="tick-col"><input type="checkbox" aria-label="Select all" checked={allOn} onChange={() => onSelect(allOn ? new Set() : new Set(rows.map(rowKey)))} /></th>
            )}
            {columns.map((c) => {
              const on = order?.key === c.key;
              return (
                <th key={c.key} className={cx(c.align === 'right' && 'r', c.align === 'center' && 'c')} style={{ width: c.width }} aria-sort={on ? (order.down ? 'descending' : 'ascending') : undefined}>
                  {c.sort
                    ? <button type="button" className="sort" onClick={() => setOrder(on ? (order.down ? { key: c.key, down: false } : null) : { key: c.key, down: true })}>{c.label}{on && (order.down ? <ArrowDown size={13} /> : <ArrowUp size={13} />)}</button>
                    : c.label}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {sorted.slice(0, limit).map((r) => {
            const key = rowKey(r);
            return (
              <tr
                key={key} className={cx(onOpen && 'open', dim?.(r) && 'dim', selected?.has(key) && 'on')} tabIndex={onOpen ? 0 : undefined}
                onClick={onOpen && ((e) => { if (!(e.target as HTMLElement).closest('button, a, input, label')) onOpen(r); })}
                onKeyDown={onOpen && ((e) => { if (e.key === 'Enter' && e.target === e.currentTarget) { e.preventDefault(); onOpen(r); } })}
              >
                {onSelect && (
                  <td className="tick-col">
                    <input type="checkbox" aria-label="Select" checked={selected?.has(key) ?? false} onChange={() => {
                      const next = new Set(selected);
                      if (!next.delete(key)) next.add(key);
                      onSelect(next);
                    }} />
                  </td>
                )}
                {columns.map((c) => <td key={c.key} className={cx(c.align === 'right' && 'r', c.align === 'center' && 'c', c.className)}>{c.cell(r)}</td>)}
              </tr>
            );
          })}
        </tbody>
        {columns.some((c) => c.foot !== undefined) && rows.length > 0 && (
          <tfoot><tr>{onSelect && <td />}{columns.map((c) => <td key={c.key} className={cx(c.align === 'right' && 'r')}>{c.foot}</td>)}</tr></tfoot>
        )}
      </table>
      {sorted.length > limit && (
        <div className="more"><span>Showing {limit} of {sorted.length.toLocaleString('en-IN')}</span><Button small onClick={() => setLimit(limit + PAGE * 5)}>Show more</Button></div>
      )}
    </div>
  );
}
