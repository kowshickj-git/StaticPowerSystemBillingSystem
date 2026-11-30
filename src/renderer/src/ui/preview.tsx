import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { paginate } from '@shared/print/paginate';
import { cx } from './kit';

const PAGE_WIDTH = 794; // A4 at 96 dots per inch

const PREVIEW_CSS = `
html, body { background: transparent !important; overflow: hidden !important }
main { display: grid; gap: 18px }
.sheet { box-shadow: 0 1px 2px rgb(15 20 50 / .12), 0 6px 22px rgb(15 20 50 / .12) }`;

/**
 * Shows a finished page exactly as it will print. The frame cannot run scripts. A new
 * version is prepared in a hidden second frame and swapped in, so typing never flickers.
 */
export function PagePreview({ html, maxScale = 1, className, label = 'Preview' }: { html: string; maxScale?: number; className?: string; label?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const frames = [useRef<HTMLIFrameElement>(null), useRef<HTMLIFrameElement>(null)];
  const [front, setFront] = useState(0);
  const [height, setHeight] = useState([1123, 1123]);
  const [scale, setScale] = useState(0);
  const job = useRef(0);
  const frontNow = useRef(0);
  frontNow.current = front;

  useLayoutEffect(() => {
    const el = box.current!;
    const measure = () => setScale(Math.min(maxScale, el.clientWidth / PAGE_WIDTH));
    measure();
    const watcher = new ResizeObserver(measure);
    watcher.observe(el);
    return () => watcher.disconnect();
  }, [maxScale]);

  useEffect(() => {
    if (!html) return;
    const mine = ++job.current;
    const back = 1 - frontNow.current;
    const frame = frames[back].current!;
    frame.onload = async () => {
      const doc = frame.contentDocument;
      if (!doc || mine !== job.current) return;
      const style = doc.createElement('style');
      style.textContent = PREVIEW_CSS;
      doc.head.append(style);
      await doc.fonts.ready;
      await Promise.all(Array.from(doc.images).map((i) => i.decode().catch(() => undefined)));
      if (mine !== job.current) return;
      paginate(doc);
      const main = doc.querySelector('main');
      const size = Math.ceil((main ?? doc.body).getBoundingClientRect().height);
      setHeight((h) => h.map((v, i) => (i === back ? size : v)));
      setFront(back);
    };
    frame.srcdoc = html;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [html]);

  return (
    <div ref={box} className={cx('preview', className)} style={{ height: height[front] * scale }}>
      {frames.map((ref, i) => (
        <iframe
          key={i} ref={ref} title={i === front ? label : `${label} (loading)`} sandbox="allow-same-origin" tabIndex={-1} aria-hidden={i !== front}
          style={{
            width: PAGE_WIDTH, height: height[i], transform: `scale(${scale})`, opacity: i === front ? 1 : 0,
            left: `calc(50% - ${(PAGE_WIDTH * scale) / 2}px)`, pointerEvents: 'none',
          }}
        />
      ))}
    </div>
  );
}

/** Waits for a pause in typing before updating something heavy. */
export function useSettled<T>(value: T, delay = 220): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return settled;
}
