import { contextBridge, ipcRenderer } from 'electron';
import type { Bridge, Progress } from './types';

/** The only things the Setup window can reach. */
const bridge: Bridge = {
  info: () => ipcRenderer.invoke('info'),
  page: () => ipcRenderer.invoke('page'),
  install: (kind) => ipcRenderer.invoke('install', kind),
  remove: () => ipcRenderer.invoke('remove'),
  openSoftware: () => ipcRenderer.invoke('open'),
  showLog: () => ipcRenderer.invoke('log'),
  close: () => ipcRenderer.invoke('close'),
  onProgress: (listener) => { ipcRenderer.on('progress', (_event, p: Progress) => listener(p)); },
};
contextBridge.exposeInMainWorld('setup', bridge);
