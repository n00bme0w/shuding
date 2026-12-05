// Only this small trusted page sees the runtime preload. Extension code lives in a Worker.
export const hostHtml = '<!doctype html><meta charset="utf-8"><script src="/_host.js"></script>';
export const hostScript = `
const worker = new Worker('/_worker.js', { type: 'module' });
window.extensionBridge.subscribe(message => worker.postMessage(message));
worker.onmessage = event => window.extensionBridge.send(event.data);
worker.onerror = event => window.extensionBridge.send({ type: 'fatal', error: event.message });
window.extensionBridge.send({ type: 'boot' });
`;
export const workerScript = String.raw`
let serial = 0, disposed = false;
const pending = new Map(), commands = new Map(), observers = new Set(), cleanup = new Set(), registrations = new Set(), uiHandles = new Map(), uiValues = new Map(), settings = new Map();
let manifest;
function rpc(method, args = null) {
  if (disposed) return Promise.reject(new Error('Extension disposed'));
  const requestId = ++serial;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(requestId); reject(new Error('Extension host timeout: ' + method)); }, 30000);
    pending.set(requestId, { resolve, reject, timer });
    postMessage({ type: 'request', requestId, method, args });
  });
}
function register(method, args) {
  if (disposed) return;
  const promise = rpc(method, args); registrations.add(promise);
  promise.then(() => registrations.delete(promise), error => { registrations.delete(promise); postMessage({ type: 'fatal', error: error.message }); });
}
function disposable(fn) { let active = true; const item = { dispose() { if (!active) return; active = false; cleanup.delete(item.dispose); fn(); } }; cleanup.add(item.dispose); return item; }
function api() {
  return Object.freeze({
    manifest: Object.freeze(manifest),
    commands: { register(command, handler) {
      if (commands.has(command.id)) throw new Error('Duplicate command');
      commands.set(command.id, handler); register('commands.register', command);
      return disposable(() => { commands.delete(command.id); register('commands.remove', command.id); });
    } },
    reader: {
      getSession: () => rpc('reader.getSession'), getStructure: () => rpc('reader.getStructure'),
      navigate: target => rpc('reader.navigate', target),
      observe(listener) { observers.add(listener); if (observers.size === 1) register('reader.observe'); return disposable(() => { observers.delete(listener); if (!observers.size) register('reader.unobserve'); }); }
    },
    storage: {
      async get(key) { return (await rpc('storage.get', key)).value; },
      async set(key, value) { await rpc('storage.set', { key, value }); },
      async update(key, reducer) {
        for (let attempt = 0; attempt < 12; attempt++) {
          const current = await rpc('storage.get', key), value = reducer(current.value);
          if (await rpc('storage.compareSet', { key, revision: current.revision, value })) return value;
        }
        throw new Error('Storage changed too frequently');
      }
    },
    settings: {
      async register(definition, onChange) {
        if (settings.has(definition.id)) throw new Error('Duplicate settings page');
        const saved = await rpc('settings.get', definition.id);
        const values = Object.fromEntries(definition.fields.map(field => [field.id, saved?.[field.id] ?? field.default]));
        const result = await rpc('settings.register', { definition, values });
        settings.set(definition.id, { definition, values: result.values, onChange });
        onChange?.(result.values);
        return disposable(() => { settings.delete(definition.id); register('settings.remove', definition.id); });
      },
      get: id => rpc('settings.get', id)
    },
    ui: {
      set(contribution) { const value = JSON.stringify(contribution); if (uiValues.get(contribution.id) !== value) { uiValues.set(contribution.id, value); register('ui.set', contribution); } if (!uiHandles.has(contribution.id)) uiHandles.set(contribution.id, disposable(() => { uiHandles.delete(contribution.id); uiValues.delete(contribution.id); register('ui.remove', contribution.id); })); return uiHandles.get(contribution.id); },
      remove(id) { if (uiHandles.has(id)) uiHandles.get(id).dispose(); else register('ui.remove', id); },
      openPanel: id => rpc('ui.openPanel', id), openSettings: id => rpc('ui.openSettings', id), notify: message => register('ui.notify', message)
    },
    onDispose(fn) { cleanup.add(fn); }
  });
}
onmessage = async event => {
  const message = event.data;
  if (message.type === 'response') {
    const entry = pending.get(message.requestId); if (!entry) return;
    pending.delete(message.requestId); clearTimeout(entry.timer);
    if (message.error) entry.reject(new Error(message.error)); else entry.resolve(message.value); return;
  }
  if (message.type === 'init') {
    try { manifest = message.manifest; const module = await import(message.entry); if (typeof module.activate !== 'function') throw new Error('Missing activate(ctx) export'); const result = await module.activate(api()); if (typeof result === 'function') cleanup.add(result); await Promise.all([...registrations]); postMessage({ type: 'ready' }); }
    catch (error) { postMessage({ type: 'fatal', error: String(error?.message ?? error) }); }
  }
  if (message.type === 'event' && message.name === 'reader.observation') for (const listener of observers) { try { const result = listener(message.value); Promise.resolve(result).catch(error => postMessage({ type: 'diagnostic', error: String(error) })); } catch (error) { postMessage({ type: 'diagnostic', error: String(error) }); } }
  if (message.type === 'event' && message.name === 'ui.dismiss') uiValues.delete(message.value);
  if (message.type === 'event' && message.name === 'settings.change') {
    const entry = settings.get(message.value.id); if (!entry) return;
    entry.queue = (entry.queue ?? Promise.resolve()).then(async () => {
      const next = { ...entry.values, [message.value.field]: message.value.value };
      const result = await rpc('settings.validate', { definition: entry.definition, values: next });
      await rpc('settings.write', { id: entry.definition.id, values: result.values });
      await rpc('settings.register', result);
      entry.values = result.values; await entry.onChange?.(entry.values);
    }).catch(error => postMessage({ type: 'diagnostic', error: String(error) }));
  }
  if (message.type === 'invoke') {
    try { const handler = commands.get(message.command); if (!handler) throw new Error('Command unavailable'); const value = await handler(message.args, message.context ?? {}); postMessage({ type: 'invocation', invocationId: message.invocationId, value: value ?? null }); }
    catch (error) { postMessage({ type: 'invocation', invocationId: message.invocationId, error: String(error?.message ?? error) }); }
  }
  if (message.type === 'dispose') { disposed = true; for (const fn of [...cleanup].reverse()) { try { Promise.resolve(fn()).catch(() => {}); } catch {} } cleanup.clear(); for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(new Error('Extension disposed')); } pending.clear(); postMessage({ type: 'disposed' }); close(); }
};
`;
