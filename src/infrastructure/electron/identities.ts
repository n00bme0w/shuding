import { BrowserWindow, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from 'electron';

type Identity = { role: 'workbench' | 'plugin-runtime' | 'document-runtime'; ownerId?: number; source: string };
const identities = new Map<number, Identity>();
export function registerIdentity(contents: WebContents, identity: Identity) {
  identities.set(contents.id, identity);
  contents.once('destroyed', () => identities.delete(contents.id));
}
function sameSource(url: string, source: string) {
  try { const value = new URL(url), expected = new URL(source); return expected.protocol === 'file:' ? value.protocol === 'file:' && value.pathname === expected.pathname : value.host === expected.host && value.protocol === expected.protocol; } catch { return false; }
}
export function assertIdentity(event: IpcMainInvokeEvent | IpcMainEvent, role: Identity['role']) {
  const identity = identities.get(event.sender.id);
  const frame = event.senderFrame;
  if (!identity || identity.role !== role || event.sender.isDestroyed() || !frame || frame !== event.sender.mainFrame || !sameSource(frame.url, identity.source)) throw new Error('Untrusted IPC sender');
  return event.sender;
}
export const isWorkbench = (contents: WebContents | null) => !!contents && identities.get(contents.id)?.role === 'workbench';
export const workbenchWindows = () => BrowserWindow.getAllWindows().filter(window => !window.isDestroyed() && isWorkbench(window.webContents));
