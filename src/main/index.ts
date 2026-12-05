import { app, BrowserWindow, protocol, session } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  recoverInterruptedBookIndexes,
  saveReadingState
} from '../db/store';
import { ExtensionManager } from '../extensions/main/manager';
import { isWorkbench, registerIdentity, workbenchWindows } from '../infrastructure/electron/identities';
import { resolveAppearance, type AppearanceSnapshot } from '../shared/appearance';
import {
  checkpointConversations,
  removeConversationOwner
} from './ai/service';
import { createAppearanceService } from './appearance/service';
import { stopVoiceService } from './asr/service';
import { voiceSessions } from './asr/session';
import { stopEmbeddingService } from './embedding/service';
import { registerWorkbenchIpc } from './ipc/workbench';
import { stopDocumentKnowledge } from './knowledge/service';
import { cancelOcr, stopOcr } from './ocr/service';
import { createReaderFocusController } from './reader/focus';
import { createReadingStateWriter } from './reader/position';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

if (process.platform === 'linux' && !process.argv.some((argument) => argument.startsWith('--password-store='))) {
  app.commandLine.appendSwitch('password-store', 'gnome-libsecret');
}

protocol.registerSchemesAsPrivileged([{ scheme: 'shuding-extension', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
let extensions: ExtensionManager;
const readerFocus = new Map<number, ReturnType<typeof createReaderFocusController>>();
let appearance: ReturnType<typeof createAppearanceService>;
let windowBackground = '#eef1f4';
function broadcastAppearance(snapshot: AppearanceSnapshot) {
  const theme = snapshot.themes.find(t => t.id === snapshot.preferences.themeId) ?? snapshot.themes[0];
  const canvas = resolveAppearance(snapshot.preferences, theme).colors.canvas;
  // BrowserWindow requires a concrete color; CSS can use richer color functions.
  if (/^#[a-f\d]{6}$/i.test(canvas)) windowBackground = canvas;
  for (const win of workbenchWindows()) {
    win.setBackgroundColor(windowBackground);
    if (!win.webContents.isDestroyed()) win.webContents.send('appearance:changed', snapshot);
  }
}
const readingWriter = createReadingStateWriter(saveReadingState, (owner, error) => {
  const window = BrowserWindow.getAllWindows().find((item) => item.webContents.id === owner);
  if (window && !window.webContents.isDestroyed()) window.webContents.send('reader:state-error', error.message);
});

function createWindow() {
  process.env.FONTCONFIG_FILE = path.join(process.cwd(), 'fontconfig', 'fonts.conf');
  const win = new BrowserWindow({
    width: 1440,
    height: 960,
    backgroundColor: windowBackground,
    title: '书钉',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.cjs'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  registerIdentity(win.webContents, { role: 'workbench', source: process.env.VITE_DEV_SERVER_URL ?? new URL('../renderer/index.html', import.meta.url).href });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
  const owner = win.webContents.id;
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && (input.control || input.meta) && !input.alt && !input.shift && input.code === 'KeyI' && !input.isAutoRepeat) {
      event.preventDefault(); win.webContents.send('workbench:action', 'commands.open'); return;
    }
    if (input.type === 'keyDown' && (input.control || input.meta) && input.alt && input.shift && input.key.toLowerCase() === 't') {
      event.preventDefault(); void appearance.reset().catch(console.error);
    }
  });
  const focus = createReaderFocusController(win, (state) => {
    if (!win.webContents.isDestroyed()) win.webContents.send('reader:focus-changed', state);
  });
  readerFocus.set(owner, focus);
  win.on('close', () => readingWriter.flush(owner));
  win.on('closed', () => { focus.dispose(); readerFocus.delete(owner); cancelOcr(owner); voiceSessions.closeOwner(owner); if (process.platform !== 'darwin') setImmediate(() => { if (workbenchWindows().length === 0) app.quit(); }); });

  if (process.env.VITE_DEV_SERVER_URL) {
    void win.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    void win.loadFile(path.join(__dirname, '../renderer/index.html'));
  }
  win.webContents.once('destroyed', () => removeConversationOwner(win.webContents.id));
}

app.whenReady().then(async () => {
  // SpeechRecognition requests microphone access from Chromium's renderer. Only
  // grant it to our own application window, never to an arbitrary web origin.
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    callback(permission === 'media' && isWorkbench(webContents));
  });
  recoverInterruptedBookIndexes();
  appearance = createAppearanceService(app.getPath('userData'), broadcastAppearance);
  broadcastAppearance(await appearance.ready);
  extensions = new ExtensionManager(path.join(app.getPath('userData'), 'extensions'));
  await extensions.initialize();
  registerWorkbenchIpc({ readerFocus, readingWriter, appearance, extensions });
  createWindow();

  app.on('activate', () => {
    if (workbenchWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    void stopEmbeddingService().finally(() => app.quit());
  }
});

let quitReady = false;
let flushingPlugins = false;
app.on('before-quit', event => {
  stopDocumentKnowledge();
  if (extensions && !quitReady) {
    event.preventDefault();
    if (!flushingPlugins) {
      flushingPlugins = true; extensions.closeRuntimes();
      void extensions.flush().catch(console.error).finally(() => { quitReady = true; app.quit(); });
    }
    return;
  }
  extensions?.closeRuntimes();
  appearance?.dispose();
  readingWriter.flush();
  checkpointConversations();
  voiceSessions.dispose();
  stopVoiceService();
  stopOcr();
  void stopEmbeddingService();
});
