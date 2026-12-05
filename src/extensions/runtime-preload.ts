import { contextBridge, ipcRenderer } from 'electron';
contextBridge.exposeInMainWorld('extensionBridge', {
  send: (message: unknown) => ipcRenderer.send('extensions:runtime', message),
  subscribe: (listener: (message: unknown) => void) => {
    const wrapped = (_event: unknown, message: unknown) => listener(message);
    ipcRenderer.on('extensions:runtime-message', wrapped);
    return () => ipcRenderer.removeListener('extensions:runtime-message', wrapped);
  }
});
