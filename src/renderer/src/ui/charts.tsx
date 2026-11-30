import { BarChart3, Table2 } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { inr, inrShort, type Paise } from '@shared/money';
import { Card, cx, IconButton } from './kit';

export interface Series { name: string; color: string }
export interface Band { key: string; label: string; short: string; values: Paise[]; future?: boolean }

/** Round steps for the axis: 1, 2, 2.5 or 5 times a power of ten. */
function ticks(min: number, max: number, count = 4): number[] {
  const span = Math.max(max - min, 1);
  const raw = span / count;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= raw)!;
  const out: number[] = [];
  for (let v = Math.floor(min / step) * step; v <= max + step * 0.999; v += step) out.push(Math.round(v));
  return out;
}

/** A bar with a 4px rounded end and a square foot on the baseline. */
function bar(x: number, width: number, base: number, end: number): string {
  const h = Math.abs(end - base);
  const r = Math.min(4, width / 2, h);
  const up = end < base;
  const s = up ? 1 : -1;
  return `M${x},${base} V${end + s * r} Q${x},${end} ${x + r},${end} H${x + width - r} Q${x + width},${end} ${x + width},${end + s * r} V${base} Z`;
}

export function ColumnChart({ bands, series, height = 236, label }: { bands: Band[]; series: Series[]; height?: number; label: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  const [active, setActive] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = box.current!;
    const watcher = new ResizeObserver(() => setWidth(el.clientWidth));
    watcher.observe(el);
    setWidth(el.clientWidth);
    return () => watcher.disconnect();
  }, []);

  const all = bands.flatMap((b) => b.values);
  const marks = ticks(Math.min(0, ...all), Math.max(0, ...all, 100_00));
  const low = marks[0];
  const high = marks[marks.length - 1];
  const pad = { top: 20, right: 4, bottom: 24, left: 58 };
  const plotW = Math.max(100, width - pad.left - pad.right);
  const plotH = height - pad.top - pad.bottom;
  const y = (v: number) => pad.top + ((high - v) / (high - low)) * plotH;
  const step = plotW / bands.length;
  const barW = Math.max(3, Math.min(24, (step * 0.62 - 2 * (series.length - 1)) / series.length));
  const groupW = barW * series.length + 2 * (series.length - 1);
  const xOf = (i: number) => pad.left + i * step + (step - groupW) / 2;

  // One direct label: the best value of the first series.
  const best = bands.reduce((b, x, i) => (x.values[0] > (bands[b]?.values[0] ?? 0) ? i : b), 0);
  const shown = active === null ? null : bands[active];
  const tipX = active === null ? 0 : pad.left + (active + 0.5) * step;

  return (
    <div
      ref={box} className="chart" role="group" aria-label={`${label}. Use the left and right arrow keys to read each month.`} tabIndex={0}
      onPointerMove={(e) => {
        const r = box.current!.getBoundingClientRect();
        const i = Math.floor((e.clientX - r.left - pad.left) / step);
        setActive(i >= 0 && i < bands.length ? i : null);
      }}
      onPointerLeave={() => setActive(null)}
      onBlur={() => setActive(null)}
      onKeyDown={(e) => {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
        e.preventDefault();
        const d = e.key === 'ArrowRight' ? 1 : -1;
        setActive((a) => Math.max(0, Math.min(bands.length - 1, a === null ? 0 : a + d)));
      }}
    >
      {series.length > 1 && <div className="legend">{series.map((s) => <span key={s.name}><i style={{ background: s.color }} />{s.name}</span>)}</div>}
      <svg width={width} height={height} aria-hidden>
        {active !== null && <rect className="band" x={pad.left + active * step} y={pad.top - 6} width={step} height={plotH + 12} rx={5} />}
        {marks.map((m) => (
          <g key={m}>
            <line className={m === 0 ? 'base' : 'grid'} x1={pad.left} x2={width - pad.right} y1={y(m)} y2={y(m)} />
            <text className="tick" x={pad.left - 8} y={y(m) + 4} textAnchor="end">{m === 0 ? '0' : inrShort(m).replace(/\.00|(\.\d)0/, '$1').replace(/\.0K/, 'K')}</text>
          </g>
        ))}
        {bands.map((b, i) => (
          <g key={b.key} opacity={active === null || active === i ? 1 : 0.55}>
            {b.values.map((v, k) => (v !== 0 ? <path key={series[k].name} d={bar(xOf(i) + k * (barW + 2), barW, y(0), y(v))} fill={series[k].color} /> : null))}
            <text className={cx('tick', b.future && 'future')} x={pad.left + (i + 0.5) * step} y={height - 7} textAnchor="middle">{b.short}</text>
          </g>
        ))}
        {bands[best]?.values[0] > 0 && active === null && (
          <text className="mark-label" x={xOf(best) + barW / 2} y={y(bands[best].values[0]) - 6} textAnchor="middle">{inrShort(bands[best].values[0])}</text>
        )}
      </svg>
      {shown && (
        <div className="chart-tip" role="status" style={{ left: Math.min(Math.max(tipX, 90), width - 90), top: series.length > 1 ? 26 : 2 }}>
          <div className="tip-title">{shown.label}{shown.future ? ' (not started)' : ''}</div>
          {series.map((s, k) => <div key={s.name}><i style={{ background: s.color }} /><b>{inr(shown.values[k])}</b><span>{s.name}</span></div>)}
        </div>
      )}
    </div>
  );
}

/** A chart with its figures one click away, so nothing depends on colour or hovering. */
export function ChartCard({ title, subtitle, bands, series, actions, height }: { title: string; subtitle?: ReactNode; bands: Band[]; series: Series[]; actions?: ReactNode; height?: number }) {
  const [table, setTable] = useState(false);
  return (
    <Card title={title} subtitle={subtitle} actions={<>{actions}<IconButton icon={table ? BarChart3 : Table2} label={table ? 'Show the chart' : 'Show the figures as a table'} onClick={() => setTable(!table)} /></>}>
      {table ? (
        <div className="table-wrap chart-table">
          <table className="table compact">
            <thead><tr><th>Month</th>{series.map((s) => <th key={s.name} className="r">{s.name}</th>)}</tr></thead>
            <tbody>{bands.map((b) => <tr key={b.key}><td>{b.label}</td>{b.values.map((v, i) => <td key={series[i].name} className="r">{b.future && v === 0 ? '' : inr(v)}</td>)}</tr>)}</tbody>
          </table>
        </div>
      ) : <ColumnChart bands={bands} series={series} label={title} height={height} />}
    </Card>
  );
}

/** Ranked bars on one baseline, with the figures beside them. */
export function RankBars({ rows, empty }: { rows: { key: string; name: string; value: Paise; note?: string; onClick?: () => void }[]; empty: string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  if (!rows.length) return <p className="quiet pad">{empty}</p>;
  return (
    <ul className="rank">
      {rows.map((r) => {
        const body = (
          <>
            <span className="rank-name">{r.name}{r.note && <small>{r.note}</small>}</span>
            <span className="rank-value">{inr(r.value)}</span>
            <span className="rank-bar"><i style={{ width: `${Math.max(1, (Math.max(0, r.value) / max) * 100)}%` }} /></span>
          </>
        );
        return <li key={r.key}>{r.onClick ? <button type="button" onClick={r.onClick}>{body}</button> : <div>{body}</div>}</li>;
      })}
    </ul>
  );
}
