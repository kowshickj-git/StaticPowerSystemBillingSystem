import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { FY } from '@shared/dates';
import type { Item, Ledger, Party } from '@shared/types';
import { api, errorText, type AppState, type Masters } from './api';
import { toast } from '../ui/dialogs';

interface AppContext {
  state: AppState;
  masters: Masters;
  /** The financial year chosen in the top bar. */
  fy: FY;
  setFy: (fy: FY) => void;
  /** Goes up whenever data changes, so every open list reloads. */
  version: number;
  refresh: () => Promise<void>;
  party: (id: number | null | undefined) => Party | undefined;
  item: (id: number | null | undefined) => Item | undefined;
  ledger: (id: number | null | undefined) => Ledger | undefined;
}

const Context = createContext<AppContext | null>(null);

export function useApp(): AppContext {
  const ctx = useContext(Context);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
}

export function AppProvider({ children, fallback, welcome }: { children: ReactNode; fallback: (error: string | null) => ReactNode; welcome: (done: () => Promise<void>) => ReactNode }) {
  const [data, setData] = useState<{ state: AppState; masters: Masters } | null>(null);
  const [first, setFirst] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [fy, setFy] = useState<FY>('');
  const company = useRef('');

  const refresh = useCallback(async () => {
    if (!(await api.app.ready())) { setFirst(true); return; }
    const [state, masters] = await Promise.all([api.app.state(), api.masters.all()]);
    if (company.current !== state.companyId) {
      company.current = state.companyId;
      setFy(state.fy);
    }
    setData({ state, masters });
    setFirst(false);
    setVersion((v) => v + 1);
  }, []);

  useEffect(() => { refresh().catch((e) => setError(errorText(e))); }, [refresh]);

  // Follow the theme chosen in Settings.
  const theme = data?.state.prefs.theme;
  useEffect(() => {
    if (!theme) return;
    const media = matchMedia('(prefers-color-scheme: dark)');
    const apply = () => { document.documentElement.dataset.theme = theme === 'dark' || (theme === 'system' && media.matches) ? 'dark' : 'light'; };
    apply();
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [theme]);

  const value = useMemo<AppContext | null>(() => {
    if (!data) return null;
    const parties = new Map(data.masters.parties.map((p) => [p.id, p]));
    const items = new Map(data.masters.items.map((i) => [i.id, i]));
    const ledgers = new Map(data.masters.ledgers.map((l) => [l.id, l]));
    return {
      ...data, version, refresh, setFy, fy: data.state.years.includes(fy) ? fy : data.state.fy,
      party: (id) => (id ? parties.get(id) : undefined), item: (id) => (id ? items.get(id) : undefined), ledger: (id) => (id ? ledgers.get(id) : undefined),
    };
  }, [data, version, refresh, fy]);

  if (first) return <>{welcome(refresh)}</>;
  if (!value) return <>{fallback(error)}</>;
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export interface Query<T> { data: T | undefined; error: string | null; loading: boolean; reload: () => void }

/**
 * Loads data for a screen and reloads it whenever anything changes. The previous result
 * stays on screen while the new one loads, so nothing flickers.
 */
export function useQuery<T>(load: () => Promise<T>, deps: unknown[]): Query<T> {
  const { version } = useApp();
  const [state, setState] = useState<{ data: T | undefined; error: string | null; loading: boolean }>({ data: undefined, error: null, loading: true });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    setState((s) => ({ ...s, loading: true }));
    load().then(
      (data) => { if (live) setState({ data, error: null, loading: false }); },
      (e) => { if (live) setState((s) => ({ ...s, error: errorText(e), loading: false })); },
    );
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, version, tick]);
  return { ...state, reload: () => setTick((t) => t + 1) };
}

/** Runs a change, reloads everything and reports the outcome. Returns undefined if it failed. */
export function useAction(): { busy: boolean; run: <T>(work: () => Promise<T>, done?: string | ((r: T) => string | null)) => Promise<T | undefined> } {
  const { refresh } = useApp();
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const run = useCallback(async <T,>(work: () => Promise<T>, done?: string | ((r: T) => string | null)): Promise<T | undefined> => {
    if (running.current) return undefined;
    running.current = true;
    setBusy(true);
    try {
      const result = await work();
      await refresh();
      const message = typeof done === 'function' ? done(result) : done;
      if (message) toast.ok(message);
      return result;
    } catch (e) {
      toast.error(errorText(e));
      return undefined;
    } finally {
      running.current = false;
      setBusy(false);
    }
  }, [refresh]);
  return { busy, run };
}

/** Remembers a small choice (such as "show preview") on this computer. */
export function useRemembered<T>(key: string, initial: T): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(`sps.${key}`);
      return raw === null ? initial : (JSON.parse(raw) as T);
    } catch {
      return initial;
    }
  });
  return [value, (v: T) => {
    setValue(v);
    try { localStorage.setItem(`sps.${key}`, JSON.stringify(v)); } catch { /* not important */ }
  }];
}

/** Page shortcuts, such as { 'ctrl+s': save }. They are ignored while a dialog is open; dialogs have their own. */
export function useHotkeys(keys: Record<string, (e: KeyboardEvent) => void>): void {
  const latest = useRef(keys);
  latest.current = keys;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat) return;
      if (document.querySelector('[data-dialog]')) return;
      const name = [e.ctrlKey && 'ctrl', e.altKey && 'alt', e.shiftKey && 'shift', e.key.toLowerCase()].filter(Boolean).join('+');
      const action = latest.current[name];
      if (action) {
        e.preventDefault();
        action(e);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

/** Enter moves to the next box, the way accounting software does. Use on a form's outer element. */
export function enterMovesOn(e: React.KeyboardEvent<HTMLElement>): void {
  if (e.key !== 'Enter' || e.defaultPrevented || e.ctrlKey || e.altKey || e.shiftKey) return;
  const el = e.target as HTMLElement;
  if (!(el instanceof HTMLInputElement || el instanceof HTMLSelectElement) || (el instanceof HTMLInputElement && ['checkbox', 'radio', 'color', 'range'].includes(el.type))) return;
  const all = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('input, select, textarea, [data-enter-stop]'))
    .filter((x) => !(x as HTMLInputElement).disabled && x.tabIndex >= 0 && x.offsetParent !== null && (x as HTMLInputElement).type !== 'hidden');
  const next = all[all.indexOf(el) + 1];
  if (!next) return;
  e.preventDefault();
  next.focus();
  if (next instanceof HTMLInputElement && ['text', 'search', 'tel'].includes(next.type)) next.select();
}
