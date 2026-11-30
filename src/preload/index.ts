import { contextBridge, ipcRenderer, webUtils } from 'electron';

/** The only things the screens can reach outside their own page. */
const bridge = {
  call: (method: string, args: unknown[]) => ipcRenderer.invoke('api', method, args),
  onProgress: (listener: (data: { done: number; total: number; label: string }) => void) => {
    const handler = (_event: unknown, data: { done: number; total: number; label: string }) => listener(data);
    ipcRenderer.on('progress', handler);
    return () => { ipcRenderer.removeListener('progress', handler); };
  },
  /** Where a file dropped onto the window is stored, so it can be attached. */
  pathForFile: (file: File) => webUtils.getPathForFile(file),
};
contextBridge.exposeInMainWorld('sps', bridge);

export type Bridge = typeof bridge;
