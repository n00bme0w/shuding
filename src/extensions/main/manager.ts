import { app, BrowserWindow, dialog, ipcMain, session, shell, type Session, type WebContents } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { PluginInfo, PluginManifest, CommandInvocation } from '../../../packages/plugin-api';
import type { ExtensionEvent, ExtensionMessage, ExtensionResponse } from '../contracts';
import { assertIdentity, registerIdentity, workbenchWindows } from '../../infrastructure/electron/identities';
import { assertPayload, identifier, requiredCapability, validateManifest } from '../validation';
import { PluginStorage } from './storage';
import { hostHtml, hostScript, workerScript } from './bootstrap';

type Package = { manifest: PluginManifest; directory: string; bundled: boolean; enabled: boolean; error?: string };
type Runtime = { id: string; plugin: Package; owner: WebContents; window: BrowserWindow; session: Session; status: 'starting' | 'running' | 'error'; requests: Set<number>; invocations: Map<string, { resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>; budget: { start: number; count: number }; timeout?: ReturnType<typeof setTimeout> };
const scheme = 'shuding-extension';
const preloadDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../preload');

export class ExtensionManager {
  private packages = new Map<string, Package>();
  private runtimes = new Map<string, Runtime>();
  private owners = new Map<number, WebContents>();
  private attachments = new Map<number, string>();
  private operations = new Map<string, Promise<unknown>>();
  private stopping = new Map<number, { promise: Promise<void>; finish(): void }>();
  private forwarded = new Map<string, { runtime: Runtime; requestId: number; timer: ReturnType<typeof setTimeout> }>();
  private storage: PluginStorage;
  private preferences: Record<string, boolean> = {};
  private configQueue: Promise<unknown> = Promise.resolve();
  private closing = false;
  constructor(private directory: string) { this.storage = new PluginStorage(path.join(directory, 'data')); }
  async initialize() {
    await fs.mkdir(path.join(this.directory, 'installed'), { recursive: true });
    try { this.preferences = JSON.parse(await fs.readFile(path.join(this.directory, 'enabled.json'), 'utf8')); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('Plugin preferences unreadable; all plugins start disabled.'); }
    await this.discover(path.join(app.getAppPath(), 'plugins'), true);
    await this.discover(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../plugins'), true);
    await this.discover(path.join(this.directory, 'installed'), false);
    ipcMain.on('extensions:runtime', (event, message: unknown) => { try { assertIdentity(event, 'plugin-runtime'); void this.runtimeMessage(event.sender, message).catch(error => this.failSender(event.sender, error)); } catch { /* no reply to an unauthenticated sender */ } });
  }
  private async discover(root: string, bundled: boolean) {
    for (const name of await fs.readdir(root).catch(() => [])) {
      try {
        const directory = path.join(root, name), manifest = validateManifest(JSON.parse(await fs.readFile(path.join(directory, 'manifest.json'), 'utf8')));
        if (this.packages.has(manifest.id)) continue;
        await this.validatePackage(directory, manifest);
        this.packages.set(manifest.id, { directory, manifest, bundled, enabled: this.preferences[manifest.id] === true });
      } catch (error) { console.warn('Skipped invalid plugin', name, error instanceof Error ? error.message : error); }
    }
  }
  private async validatePackage(directory: string, manifest: PluginManifest) {
    const root = await fs.realpath(directory), entry = await fs.realpath(path.join(root, manifest.main));
    if (!entry.startsWith(root + path.sep) || !(await fs.stat(entry)).isFile()) throw new Error('插件入口不在安装目录内');
    let files = 0, bytes = 0;
    const walk = async (dir: string, depth: number) => {
      if (depth > 8) throw new Error('插件目录层级过深');
      for (const item of await fs.readdir(dir, { withFileTypes: true })) {
        if (item.isSymbolicLink()) throw new Error('插件包不允许符号链接');
        if (item.isDirectory()) { if (!['node_modules', '.git'].includes(item.name)) await walk(path.join(dir, item.name), depth + 1); }
        else if (item.isFile()) { files++; bytes += (await fs.stat(path.join(dir, item.name))).size; if (files > 400 || bytes > 20_000_000) throw new Error('插件包过大（限 400 个文件 / 20 MB）'); }
      }
    };
    await walk(root, 0);
  }
  list(ownerId?: number): PluginInfo[] {
    return [...this.packages.values()].map(plugin => {
      const runtime = [...this.runtimes.values()].find(item => item.plugin === plugin && (ownerId === undefined || item.owner.id === ownerId));
      return { ...plugin.manifest, bundled: plugin.bundled, enabled: plugin.enabled, status: runtime?.status ?? (plugin.enabled && plugin.error ? 'error' : 'disabled'), error: plugin.error };
    });
  }
  attach(owner: WebContents, attachment: string) {
    if (typeof attachment !== 'string' || attachment.length > 100) throw new Error('Invalid workbench attachment');
    if (this.attachments.get(owner.id) === attachment) return this.list(owner.id);
    this.attachments.set(owner.id, attachment);
    for (const runtime of [...this.runtimes.values()]) if (runtime.owner === owner) this.stop(runtime);
    const existing = this.owners.has(owner.id);
    this.owners.set(owner.id, owner);
    if (!existing) owner.once('destroyed', () => { this.owners.delete(owner.id); this.attachments.delete(owner.id); for (const runtime of [...this.runtimes.values()]) if (runtime.owner === owner) this.stop(runtime); });
    for (const plugin of this.packages.values()) if (plugin.enabled) void this.start(plugin, owner).catch(error => { plugin.error = String(error); this.broadcast(); });
    return this.list(owner.id);
  }
  private emit(owner: WebContents, event: ExtensionEvent) { if (!owner.isDestroyed()) owner.send('extensions:event', event); }
  private broadcast() { for (const owner of this.owners.values()) this.emit(owner, { type: 'plugins', plugins: this.list(owner.id) }); }
  setEnabled(id: string, enabled: boolean) {
    const task = (this.operations.get(id) ?? Promise.resolve()).catch(() => {}).then(() => this.applyEnabled(id, enabled));
    this.operations.set(id, task);
    void task.finally(() => { if (this.operations.get(id) === task) this.operations.delete(id); }).catch(() => {});
    return task;
  }
  private async applyEnabled(id: string, enabled: boolean) {
    const plugin = this.packages.get(id); if (!plugin || typeof enabled !== 'boolean') throw new Error('插件不存在');
    plugin.enabled = enabled; plugin.error = undefined; this.preferences[id] = enabled;
    await this.savePreferences();
    await Promise.all([...this.runtimes.values()].filter(runtime => runtime.plugin === plugin).map(runtime => this.stop(runtime)));
    await this.storage.flush();
    if (enabled) for (const owner of this.owners.values()) await this.start(plugin, owner);
    this.broadcast(); return this.list();
  }
  private savePreferences() {
    const json = JSON.stringify(this.preferences);
    this.configQueue = this.configQueue.catch(() => {}).then(async () => { const target = path.join(this.directory, 'enabled.json'), temporary = target + '.tmp'; await fs.writeFile(temporary, json); await fs.rename(temporary, target); });
    return this.configQueue;
  }
  async install(owner: BrowserWindow) {
    const result = await dialog.showOpenDialog(owner, { title: '选择插件目录', properties: ['openDirectory'] });
    if (result.canceled || !result.filePaths[0]) return null;
    const source = await fs.realpath(result.filePaths[0]), manifest = validateManifest(JSON.parse(await fs.readFile(path.join(source, 'manifest.json'), 'utf8')));
    if (this.packages.has(manifest.id)) throw new Error('同名插件已安装；请先移除旧版本');
    await this.validatePackage(source, manifest);
    const destination = path.join(this.directory, 'installed', manifest.id);
    await fs.cp(source, destination, { recursive: true, filter: file => !['node_modules', '.git'].includes(path.basename(file)) });
    try { await this.validatePackage(destination, manifest); } catch (error) { await fs.rm(destination, { recursive: true, force: true }); throw error; }
    this.packages.set(manifest.id, { manifest, directory: destination, bundled: false, enabled: false }); this.broadcast(); return manifest.id;
  }
  async remove(id: string) {
    const plugin = this.packages.get(id); if (!plugin || plugin.bundled) throw new Error('内置插件可以停用，不能移除');
    await this.setEnabled(id, false); this.packages.delete(id); await fs.rm(plugin.directory, { recursive: true, force: true }); this.broadcast();
  }
  async openDirectory(id?: string) {
    const directory = id === undefined ? path.join(this.directory, 'installed') : this.packages.get(id)?.directory;
    if (!directory) throw new Error('插件不存在');
    const error = await shell.openPath(directory); if (error) throw new Error(error);
  }
  async reload(id: string) {
    const plugin = this.packages.get(id); if (!plugin) throw new Error('插件不存在');
    const manifest = validateManifest(JSON.parse(await fs.readFile(path.join(plugin.directory, 'manifest.json'), 'utf8')));
    if (manifest.id !== id || JSON.stringify([...manifest.capabilities].sort()) !== JSON.stringify([...plugin.manifest.capabilities].sort())) throw new Error('插件身份或权限发生变化，请重新安装');
    await this.validatePackage(plugin.directory, manifest); plugin.manifest = manifest;
    return this.setEnabled(id, plugin.enabled);
  }
  private async start(plugin: Package, owner: WebContents) {
    if (this.closing || !plugin.enabled || owner.isDestroyed()) return;
    if ([...this.runtimes.values()].some(item => item.plugin === plugin && item.owner === owner)) return;
    const id = randomUUID(), host = 'p' + createHash('sha256').update(id).digest('hex').slice(0, 30);
    const origin = scheme + '://' + host;
    const isolated = session.fromPartition('extension-' + id, { cache: false });
    isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    isolated.setPermissionCheckHandler(() => false);
    isolated.on('will-download', event => event.preventDefault());
    isolated.webRequest.onBeforeRequest((details, callback) => { callback({ cancel: !details.url.startsWith(origin + '/') }); });
    const csp = "default-src 'none'; script-src " + origin + "; worker-src " + origin + "; connect-src 'none'; img-src 'none'; style-src 'none'; object-src 'none'; base-uri 'none'; frame-src 'none'; form-action 'none'";
    await isolated.protocol.handle(scheme, async request => {
      try {
        const url = new URL(request.url); if (url.host !== host || request.method !== 'GET') return new Response(null, { status: 403 });
        let body: string; let contentType = 'text/javascript';
        if (url.pathname === '/_host.html') { body = hostHtml; contentType = 'text/html'; }
        else if (url.pathname === '/_host.js') body = hostScript;
        else if (url.pathname === '/_worker.js') body = workerScript;
        else {
          const relative = decodeURIComponent(url.pathname).slice(1);
          if (!/^[\w./-]+\.m?js$/.test(relative) || relative.split('/').includes('..')) return new Response(null, { status: 403 });
          const root = await fs.realpath(plugin.directory), file = await fs.realpath(path.join(root, relative));
          if (!file.startsWith(root + path.sep) || (await fs.stat(file)).size > 2_000_000) return new Response(null, { status: 403 });
          body = await fs.readFile(file, 'utf8');
        }
        return new Response(body, { headers: { 'Content-Type': contentType, 'Content-Security-Policy': csp, 'X-Content-Type-Options': 'nosniff' } });
      } catch { return new Response(null, { status: 404 }); }
    });
    if (this.closing || !plugin.enabled || owner.isDestroyed() || [...this.runtimes.values()].some(item => item.plugin === plugin && item.owner === owner)) { isolated.protocol.unhandle(scheme); isolated.webRequest.onBeforeRequest(null); return; }
    const window = new BrowserWindow({ show: false, webPreferences: { session: isolated, preload: path.join(preloadDirectory, 'extension.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, backgroundThrottling: false, devTools: false, spellcheck: false } });
    const runtime: Runtime = { id, owner, plugin, window, session: isolated, status: 'starting', requests: new Set(), invocations: new Map(), budget: { start: Date.now(), count: 0 } };
    this.runtimes.set(id, runtime); registerIdentity(window.webContents, { role: 'plugin-runtime', ownerId: owner.id, source: origin });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', event => event.preventDefault());
    window.webContents.on('will-attach-webview', event => event.preventDefault());
    window.webContents.on('render-process-gone', (_event, details) => { if (this.runtimes.has(id)) this.failSender(window.webContents, new Error('插件运行进程退出：' + details.reason)); });
    window.on('closed', () => { if (this.runtimes.has(id)) this.stop(runtime); });
    runtime.timeout = setTimeout(() => this.failSender(window.webContents, new Error('插件启动超时')), 15000);
    try { await window.loadURL(origin + '/_host.html'); this.broadcast(); }
    catch (error) { this.failSender(window.webContents, error); throw error; }
  }
  private async runtimeMessage(sender: WebContents, input: unknown) {
    const closing = this.stopping.get(sender.id);
    if (closing) { if ((input as { type?: unknown })?.type === 'disposed') closing.finish(); return; }
    const runtime = [...this.runtimes.values()].find(item => item.window.webContents === sender); if (!runtime) return;
    assertPayload(input); const message = input as Record<string, unknown>;
    if (Date.now() - runtime.budget.start > 1000) runtime.budget = { start: Date.now(), count: 0 };
    if (++runtime.budget.count > 1000) throw new Error('插件请求过于频繁');
    if (message.type === 'boot') { sender.send('extensions:runtime-message', { type: 'init', manifest: runtime.plugin.manifest, entry: './' + runtime.plugin.manifest.main }); return; }
    if (message.type === 'ready') { clearTimeout(runtime.timeout); runtime.status = 'running'; this.broadcast(); return; }
    if (message.type === 'fatal') throw new Error(String(message.error).slice(0, 500));
    if (message.type === 'diagnostic') { runtime.plugin.error = String(message.error).slice(0, 500); this.broadcast(); return; }
    if (message.type === 'invocation') {
      const call = runtime.invocations.get(String(message.invocationId)); if (!call) return;
      runtime.invocations.delete(String(message.invocationId)); clearTimeout(call.timer);
      if (message.error) call.reject(new Error(String(message.error))); else call.resolve(message.value); return;
    }
    if (message.type !== 'request' || !Number.isSafeInteger(message.requestId) || typeof message.method !== 'string') throw new Error('无效插件消息');
    const requestId = message.requestId as number, method = message.method;
    if (runtime.requests.size >= 80 || runtime.requests.has(requestId)) throw new Error('插件并发请求过多');
    const capability = requiredCapability(method);
    if (!capability || !runtime.plugin.manifest.capabilities.includes(capability)) { this.reply(runtime, requestId, undefined, '插件未获准使用该能力'); return; }
    runtime.requests.add(requestId);
    if (method === 'settings.get' || method === 'settings.write') {
      try {
        const input = message.args as { id?: string; values?: unknown }, id = method === 'settings.get' ? message.args : input?.id;
        if (typeof id !== 'string' || !/^[\w.-]{1,80}$/.test(id)) throw new Error('无效插件设置键');
        const result = await this.storage.access(runtime.plugin.manifest.id, method === 'settings.get' ? 'storage.get' : 'storage.set', method === 'settings.get' ? 'settings:' + id : { key: 'settings:' + id, value: input.values });
        this.reply(runtime, requestId, method === 'settings.get' ? (result as { value: unknown }).value ?? {} : result);
      } catch (error) { this.reply(runtime, requestId, undefined, String(error)); }
      return;
    }
    if (method.startsWith('storage.')) {
      try { const value = await this.storage.access(runtime.plugin.manifest.id, method, message.args); this.reply(runtime, requestId, value); }
      catch (error) { this.reply(runtime, requestId, undefined, error instanceof Error ? error.message : String(error)); }
      return;
    }
    const key = runtime.id + ':' + requestId;
    const timer = setTimeout(() => { this.forwarded.delete(key); this.reply(runtime, requestId, undefined, '工作台响应超时'); }, 30000);
    this.forwarded.set(key, { runtime, requestId, timer });
    this.emit(runtime.owner, { type: 'request', request: { runtimeId: runtime.id, requestId, pluginId: runtime.plugin.manifest.id, method, args: message.args } });
  }
  private reply(runtime: Runtime, requestId: number, value?: unknown, error?: string) { runtime.requests.delete(requestId); if (this.runtimes.has(runtime.id) && !runtime.window.isDestroyed()) runtime.window.webContents.send('extensions:runtime-message', { type: 'response', requestId, value: value ?? null, error }); }
  respond(owner: WebContents, response: ExtensionResponse) {
    assertPayload(response); const key = response.runtimeId + ':' + response.requestId, pending = this.forwarded.get(key);
    if (!pending || pending.runtime.owner !== owner) return;
    this.forwarded.delete(key); clearTimeout(pending.timer); this.reply(pending.runtime, pending.requestId, response.value, response.error);
  }
  send(owner: WebContents, message: ExtensionMessage) {
    assertPayload(message);
    if (message.type === 'response') { this.respond(owner, message.response); return; }
    const runtime = this.runtimes.get(message.runtimeId); if (!runtime || runtime.owner !== owner) return;
    let value = message.value;
    if (!['reader.observation', 'settings.change', 'ui.dismiss'].includes(message.name)) return;
    if (message.name === 'ui.dismiss' && (typeof value !== 'string' || !/^[\w.-]{1,100}$/.test(value))) return;
    const window = BrowserWindow.fromWebContents(owner);
    if (message.name === 'reader.observation' && (!window?.isFocused() || !window.isVisible() || window.isMinimized())) value = { ...(value as object), active: false, regions: [] };
    runtime.window.webContents.send('extensions:runtime-message', { type: 'event', name: message.name, value });
  }
  invoke(owner: WebContents, runtimeId: string, command: string, args: unknown, context?: CommandInvocation) {
    const runtime = this.runtimes.get(runtimeId);
    if (!runtime || runtime.owner !== owner || !command.startsWith(runtime.plugin.manifest.id + '.')) throw new Error('插件命令不可用');
    assertPayload(args ?? null);
    return new Promise((resolve, reject) => { const invocationId = randomUUID(); const timer = setTimeout(() => { runtime.invocations.delete(invocationId); reject(new Error('插件命令执行超时')); }, 30000); runtime.invocations.set(invocationId, { resolve, reject, timer }); runtime.window.webContents.send('extensions:runtime-message', { type: 'invoke', invocationId, command, args, context: runtime.plugin.manifest.capabilities.includes('reader.observe') ? context : {} }); });
  }
  private failSender(sender: WebContents, error: unknown) {
    const runtime = [...this.runtimes.values()].find(item => !item.window.isDestroyed() && item.window.webContents === sender); if (!runtime) return;
    runtime.plugin.error = error instanceof Error ? error.message : String(error); this.stop(runtime); this.broadcast();
  }
  private stop(runtime: Runtime): Promise<void> {
    if (!this.runtimes.delete(runtime.id)) return Promise.resolve();
    clearTimeout(runtime.timeout);
    for (const [key, pending] of this.forwarded) if (pending.runtime === runtime) { clearTimeout(pending.timer); this.forwarded.delete(key); }
    for (const call of runtime.invocations.values()) { clearTimeout(call.timer); call.reject(new Error('插件已停用')); }
    runtime.invocations.clear(); this.emit(runtime.owner, { type: 'remove', runtimeId: runtime.id });
    if (runtime.window.isDestroyed()) { runtime.session.protocol.unhandle(scheme); runtime.session.webRequest.onBeforeRequest(null); return Promise.resolve(); }
    const senderId = runtime.window.webContents.id;
    let resolve!: () => void, timer: ReturnType<typeof setTimeout>;
    const promise = new Promise<void>(done => { resolve = done; });
    const finish = () => {
      if (!this.stopping.delete(senderId)) return;
      clearTimeout(timer);
      if (!runtime.window.isDestroyed()) runtime.window.destroy();
      runtime.session.protocol.unhandle(scheme); runtime.session.webRequest.onBeforeRequest(null);
      resolve();
    };
    this.stopping.set(senderId, { promise, finish });
    // Authority is already revoked. Cleanup is synchronous and best effort; a
    // blocked worker cannot delay disable, reload or application shutdown.
    timer = setTimeout(finish, 150);
    try { runtime.window.webContents.send('extensions:runtime-message', { type: 'dispose' }); } catch { finish(); }
    return promise;
  }
  closeRuntimes() { this.closing = true; for (const runtime of [...this.runtimes.values()]) this.stop(runtime); }
  async flush() { await Promise.allSettled([...this.operations.values()]); await Promise.all([...this.stopping.values()].map(item => item.promise)); await Promise.all([this.storage.flush(), this.configQueue]); }
}
