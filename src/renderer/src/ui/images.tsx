import { Eraser, ImagePlus, PenLine, Sparkles, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { errorText } from '../lib/api';
import { Dialog, toast } from './dialogs';
import { Button, Field, Segmented } from './kit';

/* ------------------------------ Reading pictures ------------------------------ */

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('This picture could not be opened. Please use a PNG, JPG or WebP file.'));
    img.src = src;
  });
}
function chooseImage(): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/png,image/jpeg,image/webp,image/svg+xml,image/bmp';
    input.oncancel = () => resolve(null);
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) { resolve(null); return; }
      if (file.size > 20_000_000) { reject(new Error('This picture is larger than 20 MB.')); return; }
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('This picture could not be read.'));
      reader.readAsDataURL(file);
    };
    input.click();
  });
}

/** Draws a picture at a sensible size. Saving it as PNG also removes hidden camera data. */
function toCanvas(img: HTMLImageElement, max: number, min = 0): HTMLCanvasElement {
  const w = img.naturalWidth || 600;
  const h = img.naturalHeight || 300;
  const longest = Math.max(w, h);
  const k = longest > max ? max / longest : longest < min ? Math.min(3, min / longest) : 1;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * k));
  canvas.height = Math.max(1, Math.round(h * k));
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/* ------------------------------ Removing the paper ------------------------------ */

type InkMode = 'colour' | 'dark' | 'original';

/**
 * Keeps the ink and makes the paper transparent. "Coloured ink" looks for blue, red or
 * green ink, so grey shadows and print showing through from the back disappear.
 */
export function cleanInk(source: HTMLCanvasElement, mode: InkMode, strength: number): HTMLCanvasElement {
  if (mode === 'original') return source;
  const { width, height } = source;
  const pixels = source.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, width, height);
  const p = pixels.data;

  // The paper colour is the average of the brightest tenth of the picture.
  const counts = new Uint32Array(256);
  const luma = (i: number) => (p[i] * 54 + p[i + 1] * 183 + p[i + 2] * 19) >> 8;
  for (let i = 0; i < p.length; i += 4) if (p[i + 3] > 128) counts[luma(i)]++;
  const solid = counts.reduce((a, b) => a + b, 0);
  let cut = 255;
  for (let seen = 0; cut > 0; cut--) { seen += counts[cut]; if (seen > solid * 0.1) break; }
  const paper = [0, 0, 0];
  let n = 0;
  for (let i = 0; i < p.length; i += 4) if (p[i + 3] > 128 && luma(i) >= cut) { paper[0] += p[i]; paper[1] += p[i + 1]; paper[2] += p[i + 2]; n++; }
  const base = paper.map((v) => Math.max(1, v / Math.max(1, n)));

  // A higher strength removes more.
  const low = mode === 'colour' ? 0.06 + strength * 0.22 : 0.12 + strength * 0.42;
  const high = low + (mode === 'colour' ? 0.22 : 0.26);
  let left = width, right = -1, top = height, bottom = -1;
  const columns = new Uint32Array(width);
  const rows = new Uint32Array(height);
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i += 4) {
      const c = [0, 1, 2].map((k) => Math.min(1, p[i + k] / base[k]));
      const max = Math.max(c[0], c[1], c[2]);
      const min = Math.min(c[0], c[1], c[2]);
      const signal = mode === 'colour' ? max - min : 1 - (c[0] * 0.3 + c[1] * 0.59 + c[2] * 0.11);
      const t = Math.max(0, Math.min(1, (signal - low) / (high - low)));
      const alpha = (t * t * (3 - 2 * t) * p[i + 3]) / 255;
      for (let k = 0; k < 3; k++) {
        // Take the paper's share out of the colour, so thin strokes stay strong.
        const ink = alpha > 0.02 ? (c[k] - (1 - alpha)) / alpha : c[k];
        p[i + k] = Math.round(Math.max(0, Math.min(1, ink)) * 255);
      }
      p[i + 3] = Math.round(alpha * 255);
      if (alpha > 0.35) { columns[x]++; rows[y]++; }
    }
  }
  // Trim to the ink, ignoring stray specks.
  const speck = Math.max(2, Math.round(Math.min(width, height) * 0.006));
  for (let x = 0; x < width; x++) if (columns[x] >= speck) { left = Math.min(left, x); right = Math.max(right, x); }
  for (let y = 0; y < height; y++) if (rows[y] >= speck) { top = Math.min(top, y); bottom = Math.max(bottom, y); }
  if (right < left || bottom < top) { left = 0; top = 0; right = width - 1; bottom = height - 1; }
  const pad = Math.round(Math.max(width, height) * 0.012);
  const x0 = Math.max(0, left - pad);
  const y0 = Math.max(0, top - pad);
  const out = document.createElement('canvas');
  out.width = Math.min(width, right + pad + 1) - x0;
  out.height = Math.min(height, bottom + pad + 1) - y0;
  out.getContext('2d')!.putImageData(pixels, -x0, -y0);
  return out;
}

/** Guesses the best setting: coloured ink if there is a fair amount of it. */
function guessMode(source: HTMLCanvasElement): InkMode {
  const p = source.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, source.width, source.height).data;
  let coloured = 0;
  let clear = 0;
  for (let i = 0; i < p.length; i += 4) {
    if (p[i + 3] < 100) clear++;
    else if (Math.max(p[i], p[i + 1], p[i + 2]) - Math.min(p[i], p[i + 1], p[i + 2]) > 60) coloured++;
  }
  // A picture that is already transparent needs no cleaning.
  if (clear > (p.length / 4) * 0.2) return 'original';
  return coloured > (p.length / 4) * 0.004 ? 'colour' : 'dark';
}

function InkDialog({ src, title, onClose, onDone }: { src: string; title: string; onClose: () => void; onDone: (png: string) => void }) {
  const [source, setSource] = useState<HTMLCanvasElement | null>(null);
  const [mode, setMode] = useState<InkMode>('colour');
  const [strength, setStrength] = useState(45);
  const [result, setResult] = useState('');

  useEffect(() => {
    loadImage(src).then((img) => {
      const canvas = toCanvas(img, 1000, 800);
      setMode(guessMode(canvas));
      setSource(canvas);
    }, (e) => { toast.error(errorText(e)); onClose(); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src]);
  useEffect(() => {
    if (!source) return;
    const timer = setTimeout(() => setResult(cleanInk(source, mode, strength / 100).toDataURL('image/png')), 60);
    return () => clearTimeout(timer);
  }, [source, mode, strength]);

  return (
    <Dialog title={title} subtitle="Check how it will look on your invoices." width={760} onClose={onClose} onSave={() => result && onDone(result)} footer={
      <><Button onClick={onClose}>Cancel</Button><Button kind="primary" disabled={!result} onClick={() => onDone(result)}>Use this picture</Button></>
    }>
      <div className="ink">
        <figure><figcaption>Your picture</figcaption><div className="ink-box">{source && <img src={src} alt="The picture you chose" />}</div></figure>
        <figure><figcaption>On your invoice</figcaption><div className="ink-box paper">{result && <img src={result} alt="The cleaned picture" />}</div></figure>
      </div>
      <div className="ink-tools">
        <Segmented label="What to keep" value={mode} onChange={setMode} options={[{ value: 'colour', label: 'Coloured ink' }, { value: 'dark', label: 'All dark ink' }, { value: 'original', label: 'Keep the background' }]} />
        {mode !== 'original' && (
          <Field label={`Remove background: ${strength}%`} hint="Raise it if marks are left behind. Lower it if the ink looks broken.">
            <input type="range" min={0} max={100} value={strength} onChange={(e) => setStrength(Number(e.target.value))} />
          </Field>
        )}
      </div>
    </Dialog>
  );
}

/* ------------------------------ Drawing a signature ------------------------------ */

function DrawDialog({ onClose, onDone }: { onClose: () => void; onDone: (png: string) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const last = useRef<{ x: number; y: number; w: number } | null>(null);
  const [ink, setInk] = useState('#1b2a8a');
  const [drawn, setDrawn] = useState(false);
  const at = (e: React.PointerEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * 1200, y: ((e.clientY - r.top) / r.height) * 450 };
  };
  const clear = () => { canvas.current!.getContext('2d')!.clearRect(0, 0, 1200, 450); setDrawn(false); };
  const move = (e: React.PointerEvent) => {
    if (!last.current) return;
    const ctx = canvas.current!.getContext('2d')!;
    const a = last.current;
    const b = at(e);
    // Faster strokes are thinner, like a real pen.
    const speed = Math.hypot(b.x - a.x, b.y - a.y);
    const w = a.w * 0.7 + Math.max(3.5, 10 - speed * 0.12) * 0.3;
    ctx.strokeStyle = ink;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = w;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    last.current = { ...b, w };
    setDrawn(true);
  };
  return (
    <Dialog title="Draw your signature" subtitle="Sign with a mouse, touchpad, finger or pen." width={680} onClose={onClose} footer={
      <>
        <Button icon={Eraser} onClick={clear}>Clear</Button><span className="push" /><Button onClick={onClose}>Cancel</Button>
        <Button kind="primary" disabled={!drawn} onClick={() => onDone(cleanInk(canvas.current!, 'dark', 0).toDataURL('image/png'))}>Use this signature</Button>
      </>
    }>
      <canvas ref={canvas} width={1200} height={450} className="draw" aria-label="Signature area"
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); last.current = { ...at(e), w: 7 }; }} onPointerMove={move}
        onPointerUp={() => { last.current = null; }} onPointerCancel={() => { last.current = null; }} />
      <Segmented label="Ink" value={ink} onChange={setInk} options={[{ value: '#1b2a8a', label: 'Blue ink' }, { value: '#111111', label: 'Black ink' }]} />
    </Dialog>
  );
}

/* ------------------------------ Picture box ------------------------------ */

/** Shows a picture with buttons to choose, clean up, draw or remove it. */
export function ImageBox({ label, hint, value, onChange, ink = false, draw = false }: {
  label: string; hint?: string; value: string; onChange: (png: string) => void; ink?: boolean; draw?: boolean;
}) {
  const [dialog, setDialog] = useState<null | { kind: 'ink'; src: string } | { kind: 'draw' }>(null);
  const choose = async () => {
    try {
      const src = await chooseImage();
      if (!src) return;
      if (ink) setDialog({ kind: 'ink', src });
      else onChange(toCanvas(await loadImage(src), 1000).toDataURL('image/png'));
    } catch (e) { toast.error(errorText(e)); }
  };
  return (
    <div className="image-box">
      <div className="image-view">{value ? <img src={value} alt={label} /> : <ImagePlus size={26} strokeWidth={1.4} aria-hidden />}</div>
      <div>
        <b>{label}</b>{hint && <p className="quiet">{hint}</p>}
        <div className="quick">
          <Button small icon={ImagePlus} onClick={() => void choose()}>{value ? 'Change picture' : 'Choose a picture'}</Button>
          {draw && <Button small icon={PenLine} onClick={() => setDialog({ kind: 'draw' })}>Draw it</Button>}
          {ink && value && <Button small icon={Sparkles} onClick={() => setDialog({ kind: 'ink', src: value })}>Clean up</Button>}
          {value && <Button small kind="ghost" icon={Trash2} onClick={() => onChange('')}>Remove</Button>}
        </div>
      </div>
      {dialog?.kind === 'ink' && <InkDialog src={dialog.src} title={label} onClose={() => setDialog(null)} onDone={(png) => { setDialog(null); onChange(png); }} />}
      {dialog?.kind === 'draw' && <DrawDialog onClose={() => setDialog(null)} onDone={(png) => { setDialog(null); onChange(png); }} />}
    </div>
  );
}
