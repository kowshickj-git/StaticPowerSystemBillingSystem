import { useEffect, useSyncExternalStore } from 'react';
import { api } from './api';
import { ask } from '../ui/dialogs';

/** Screens live at addresses such as #/edit/12. A screen with unsaved changes is never left by accident. */
export interface Route { parts: string[]; query: URLSearchParams; key: string }

const listeners = new Set<() => void>();
let current = location.hash || '#/';
let route = read(current);
let dirty = false;
let asking = false;

function read(hash: string): Route {
  const [pathname, search = ''] = hash.replace(/^#/, '').split('?');
  return { parts: pathname.split('/').filter(Boolean).map(decodeURIComponent), query: new URLSearchParams(search), key: hash };
}
function apply(hash: string): void {
  current = hash;
  route = read(hash);
  listeners.forEach((l) => l());
}

async function confirmLeave(): Promise<boolean> {
  if (!dirty) return true;
  if (asking) return false;
  asking = true;
  try {
    const leave = await ask({
      title: 'Leave without saving?', body: 'The changes on this screen have not been saved. They will be lost if you leave now.',
      confirm: 'Leave without saving', cancel: 'Stay here', danger: true,
    });
    if (leave) setDirty(false);
    return leave;
  } finally {
    asking = false;
  }
}

window.addEventListener('hashchange', () => {
  const next = location.hash || '#/';
  if (next === current) return;
  if (!dirty) { apply(next); return; }
  // Back or Forward was pressed: go back to this screen first, then ask.
  history.replaceState(null, '', current);
  void confirmLeave().then((ok) => { if (ok) location.hash = next; });
});

export async function go(to: string, options: { replace?: boolean; force?: boolean } = {}): Promise<void> {
  const next = `#${to}`;
  if (next === current) return;
  if (!options.force && !(await confirmLeave())) return;
  if (options.force) setDirty(false);
  if (options.replace) {
    history.replaceState(null, '', next);
    apply(next);
  } else location.hash = next;
}
export async function goBack(fallback: string): Promise<void> {
  if (!(await confirmLeave())) return;
  if (history.length > 1) {
    const before = current;
    history.back();
    setTimeout(() => { if (current === before) void go(fallback); }, 150);
  } else void go(fallback);
}

export function setDirty(value: boolean): void {
  if (dirty === value) return;
  dirty = value;
  void api.app.setDirty(value);
}
export const isDirty = (): boolean => dirty;
/** Marks the screen as having unsaved changes for as long as it is open. */
export function useDirty(value: boolean): void {
  useEffect(() => { setDirty(value); }, [value]);
  useEffect(() => () => setDirty(false), []);
}

export function useRoute(): Route {
  return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => route);
}

/** Builds an address, leaving out blank values. */
export function to(path: string, query: Record<string, string | number | null | undefined> = {}): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v !== null && v !== undefined && v !== '') q.set(k, String(v));
  const s = q.toString();
  return s ? `${path}?${s}` : path;
}
