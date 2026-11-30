import { screen, type BrowserWindow, type Rectangle } from 'electron';
import fs from 'node:fs';
import { writeSafely } from './services/files';

export interface WindowState { bounds: Rectangle; maximized: boolean }

/** How the window was left last time. Null on the first start, or if that screen is no longer connected. */
export function readWindowState(file: string): WindowState | null {
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as WindowState;
    const { x, y, width, height } = saved.bounds;
    if (![x, y, width, height].every(Number.isInteger)) return null;
    // The title bar must be within reach of the mouse.
    const reachable = screen.getAllDisplays().some(({ workArea: a }) => x + width > a.x + 120 && x < a.x + a.width - 120 && y >= a.y - 12 && y < a.y + a.height - 60);
    return reachable ? { bounds: { x, y, width, height }, maximized: !!saved.maximized } : null;
  } catch {
    return null;
  }
}

export function saveWindowState(file: string, win: BrowserWindow): void {
  try {
    writeSafely(file, JSON.stringify({ bounds: win.getNormalBounds(), maximized: win.isMaximized() } satisfies WindowState));
  } catch { /* not important */ }
}
