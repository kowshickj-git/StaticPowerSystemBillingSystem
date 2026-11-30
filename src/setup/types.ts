/** What the Setup window, the Setup program and the ZIP builder agree on. */
export const APP_NAME = 'Static Power System Billing Software';
export const APP_ID = 'com.staticpowersystems.billing';

/**
 * normal: the Windows installer (MSI), which puts in a program of its own.
 * local: this project, run by the official Electron program. It is for computers where Windows
 * blocks the normal version, and it is only set up after the person has been told and agrees.
 */
export type Kind = 'normal' | 'local';

export interface Installed { kind: Kind; version: string }

export interface FileEntry {
  /** Inside the unpacked ZIP, with forward slashes. */
  path: string;
  size: number;
  sha256: string;
  /** Where the local version keeps it. Files without this are not needed to run it. */
  to?: string;
}

/** setup/files.json in the ZIP. */
export interface Manifest { version: string; msi: string; files: FileEntry[] }

/** installed.json in the local version's folder: what was put there, so that only that is ever removed. */
export interface Receipt { id: typeof APP_ID; version: string; files: string[] }

export interface Progress { label: string; done: number; total: number }

export type Page =
  | { name: 'ready'; kind: Kind; installed: Installed | null }
  | { name: 'newer'; installed: Installed }
  | { name: 'blocked'; why: 'smart-app-control' | 'windows' }
  | { name: 'open' }
  | { name: 'damaged'; files: string[] }
  | { name: 'space'; needed: number; drive: string }
  | { name: 'failed'; message: string; log: string }
  | { name: 'done'; kind: Kind; was: Installed | null; noDesktop: boolean }
  | { name: 'remove'; version: string }
  | { name: 'removed'; books: string };

/** Exit codes of "Setup.cmd --silent". */
export const EXIT: Record<Page['name'], number> = { done: 0, removed: 0, ready: 1, remove: 1, failed: 1, blocked: 2, open: 3, damaged: 4, space: 5, newer: 6 };

export interface Bridge {
  info: () => Promise<{ version: string; removing: boolean }>;
  page: () => Promise<Page>;
  install: (kind: Kind) => Promise<Page>;
  remove: () => Promise<Page>;
  openSoftware: () => Promise<string>;
  showLog: () => Promise<void>;
  close: () => Promise<void>;
  onProgress: (listener: (p: Progress) => void) => void;
}

/** 1.10.0 is newer than 1.9.0. Extra parts, such as the .0 an MSI adds, do not matter. */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => v.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const x = parts(a);
  const y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}
