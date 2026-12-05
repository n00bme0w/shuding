import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs/promises';
import os from 'node:os';
import vm from 'node:vm';
import { CoverageEngine, requiredTime, population } from '../plugins/reading-progress/engine.js';
const require = createRequire(import.meta.url), load = require('./helpers/load-typescript.cjs').createTsLoader();
const { CommandService } = load(path.resolve('src/platform/commands/service.ts'));
const { searchCommands } = load(path.resolve('src/platform/commands/search.ts'));
const { WorkbenchService } = load(path.resolve('src/workbench/service.ts'));
const { PluginStorage } = load(path.resolve('src/extensions/main/storage.ts'));
const { validateManifest, validateContribution, validateCommand, validateSettings } = load(path.resolve('src/extensions/validation.ts'));
const { workerScript } = load(path.resolve('src/extensions/main/bootstrap.ts'));
const { VoiceSessionService } = load(path.resolve('src/features/voice/session.ts'));
const { decodeCodexOutput, codexExecution } = load(path.resolve('src/infrastructure/processes/codex.ts'));
test('voice lease keeps one owner through startup and final transcription', async () => {
  let listener, releaseStart, stops = 0; const events = [];
  const service = new VoiceSessionService({ start: callback => { listener = callback; return new Promise(resolve => { releaseStart = resolve; }); }, push() {}, stop() { stops++; } });
  try {
    const starting = service.start(1, event => events.push(event));
    await assert.rejects(service.start(2, () => {}), /另一窗口/);
    assert.throws(() => service.push(2, new ArrayBuffer(4)), /不属于/);
    service.closeOwner(1); assert.equal(stops, 0, 'close during startup waits for the engine');
    releaseStart(); await starting; assert.equal(stops, 1);
    await assert.rejects(service.start(2, () => {}), /另一窗口/);
    listener({ type: 'final', text: 'private' }); assert.deepEqual(events, [], 'closed window receives no late transcript');
    const next = service.start(2, () => {}); releaseStart(); await next;
  } finally { service.dispose(); }
});
test('execution adapter validates cancellation before starting a process and decodes the last CLI answer', async () => {
  const output = [{ type: 'item.completed', item: { type: 'agent_message', text: 'first' } }, { type: 'item.completed', item: { type: 'agent_message', text: 'last' } }].map(JSON.stringify).join('\n');
  assert.equal(decodeCodexOutput(output), 'last');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'shuding-cancel-execution-'));
  try { await assert.rejects(codexExecution.run({ taskId: 'test', scope: 'test', workspacePath: await fs.realpath(directory), goal: 'never execute', isCancelled: () => true }), /取消/); } finally { await fs.rm(directory, { recursive: true, force: true }); }
});
const catalog = [
  { id: 'workbench.settings.open', titles: { 'zh-CN': '打开设置', en: 'Open Settings' }, aliases: ['settings', 'prefs', 'preferences', '设置'] },
  { id: 'reader.focus.toggle', titles: { 'zh-CN': '切换专注模式', en: 'Toggle Focus Mode' }, aliases: ['focus', '专注', 'fcs'] },
  { id: 'appearance.theme.select', titles: { 'zh-CN': '切换主题', en: 'Select Color Theme' }, aliases: ['theme', 'appearance', '主题'] },
  { id: 'workbench.notes.open', titles: { 'zh-CN': '打开笔记', en: 'Open Notes' }, aliases: ['note', 'notes', '笔记'] }
];
test('command search accepts Chinese, English, fuzzy, mixed language and full width input', () => {
  for (const [index, inputs] of [[0, ['设置', 'settings', 'set', 'prefs']], [1, ['focus', '专注', 'toggle focus', 'fcs', 'focus 专注']], [2, ['主题', 'theme', 'appearance', 'THEME', 'ＴＨＥＭＥ']], [3, ['笔记', 'note', 'notes']]]) {
    for (const query of inputs) assert.equal(searchCommands(catalog, query)[0]?.command.id, catalog[index].id, query);
  }
  assert.deepEqual(searchCommands(catalog, 'unfindable'), []);
  assert.equal(searchCommands(catalog, 'settings', [catalog[1].id])[0].command.id, catalog[0].id);
  assert.deepEqual(searchCommands(catalog, ''), searchCommands([...catalog].reverse(), ''));
});
test('command registration is owned and duplicate IDs cannot replace an existing handler', async () => {
  const service = new CommandService(); let calls = 0;
  const entry = service.register(catalog[0], () => calls++);
  assert.throws(() => service.register(catalog[0], () => { throw Error('replaced'); }), /Duplicate/);
  assert.equal((await service.execute(catalog[0].id)).status, 'ok'); assert.equal(calls, 1);
  entry.dispose(); assert.equal((await service.execute(catalog[0].id)).status, 'unavailable');
});
test('command execution checks context, cancellation and stale reader sessions', async () => {
  const service = new CommandService(); let context = {}; service.bindContext(() => context);
  service.register({ ...catalog[1], enablement: 'pdf' }, () => 'done');
  assert.equal((await service.execute(catalog[1].id)).status, 'unavailable');
  context = { bookId: 'a', sessionId: 'a1', kind: 'pdf' }; const captured = service.getContext();
  context = { bookId: 'a', sessionId: 'a2', kind: 'pdf' };
  assert.equal((await service.execute(catalog[1].id, null, captured)).status, 'stale');
  const controller = new AbortController(); controller.abort();
  assert.equal((await service.execute(catalog[1].id, null, context, controller.signal)).status, 'cancelled');
});
test('panels support idempotent open, toggle and owner disposal', () => {
  const service = new WorkbenchService(), panel = service.registerPanel({ id: 'test', title: 'Test', owner: 'plugin' });
  service.openPanel('test'); service.openPanel('test'); assert.equal(service.state.getSnapshot().panelId, 'test');
  service.togglePanel('test'); assert.equal(service.state.getSnapshot().panelId, null);
  service.openPanel('test'); panel.dispose(); assert.equal(service.state.getSnapshot().panelId, null); assert.equal(service.state.getSnapshot().panels.length, 0); service.dispose();
});
const observation = (timestamp, patch = {}) => ({ timestamp, active: true, idleMs: 0, session: { bookId: 'a', sessionId: 'a1', unitCount: 10 }, regions: [{ unit: 9, viewId: 'main', x: 0, y: 0, width: 1, height: 1, characters: 30, basis: 'native' }], ...patch });
test('reading plugin never infers preceding pages from visiting the last page', () => {
  const engine = new CoverageEngine(); let pages = {};
  for (let time = 0; time <= 9000; time += 1000) pages = engine.sample(observation(time), pages).pages;
  assert.equal(Object.keys(pages).length, 1); assert.ok(pages[9].readAt); assert.equal(population(pages[9].mask), 32);
});
test('first samples, background time, idle, timer gaps and fast jumps earn no time', () => {
  const engine = new CoverageEngine(); let pages = engine.sample(observation(0), {}).pages; assert.deepEqual(pages, {});
  pages = engine.sample(observation(1000, { active: false }), pages).pages;
  pages = engine.sample(observation(2000), pages).pages; assert.deepEqual(pages, {});
  pages = engine.sample(observation(10000), pages).pages; assert.deepEqual(pages, {});
  pages = engine.sample(observation(11000, { idleMs: 121000 }), pages).pages; assert.deepEqual(pages, {});
  engine.sample(observation(12000), pages);
  pages = engine.sample(observation(13000, { regions: [{ ...observation(0).regions[0], unit: 1 }] }), pages).pages;
  assert.equal(pages[1].ms, 0); assert.equal(pages[1].mask, 0);
});
test('split views deduplicate a page and share elapsed time across distinct pages', () => {
  const base = observation(0), region = base.regions[0]; const engine = new CoverageEngine();
  const regions = [region, { ...region, viewId: 'pinned' }]; engine.sample({ ...base, regions }, {});
  const result = engine.sample(observation(1000, { regions }), {}).pages; assert.equal(result[9].ms, 1000);
  engine.reset(); const distinct = [region, { ...region, unit: 0 }]; engine.sample(observation(0, { regions: distinct }), {});
  const shared = engine.sample(observation(1000, { regions: distinct }), {}).pages; assert.equal(shared[0].ms + shared[9].ms, 1000);
});
test('coverage and enough time are both required; partial basis resets while read pages stay read', () => {
  const engine = new CoverageEngine(); let pages = {};
  for (let time = 0; time <= 10000; time += 1000) pages = engine.sample(observation(time, { regions: [{ ...observation(0).regions[0], height: .4 }] }), pages).pages;
  assert.equal(pages[9].readAt, undefined);
  pages = engine.sample(observation(11000, { regions: [{ ...observation(0).regions[0], basis: 'ocr' }] }), pages).pages;
  assert.equal(pages[9].basis, 'ocr'); assert.equal(pages[9].ms, 0);
  const read = { ...pages[9], readAt: '2026-11-21' };
  assert.equal(engine.sample(observation(12000), { 9: read }).pages[9], read);
  assert.equal(requiredTime(undefined), 20000); assert.equal(requiredTime(0), 8000); assert.equal(requiredTime(99999), 90000);
});
test('plugin package and native UI validation reject path escapes, unknown capabilities and core commands', () => {
  const manifest = { apiVersion: 1, id: 'org.test.demo', name: 'Demo', version: '1.0.0', main: 'main.js', capabilities: ['commands'] };
  assert.equal(validateManifest(manifest).id, manifest.id);
  for (const main of ['../main.js', '/main.js', 'a/../../main.js']) assert.throws(() => validateManifest({ ...manifest, main }));
  assert.throws(() => validateManifest({ ...manifest, capabilities: ['process'] }));
  assert.throws(() => validateContribution({ id: 'test', slot: 'panel', title: 'test', nodes: [{ type: 'actions', actions: [{ label: 'Run', command: 'document.open' }] }] }, manifest.id));
});
test('plugin commands are sanitized and malformed settings cannot pollute object keys', () => {
  const command = { id: 'org.test.demo.open', titles: { 'zh-CN': '打开', en: 'Open' } };
  assert.deepEqual(validateCommand({ ...command, keywords: 42, shortcut: {} }, 'org.test.demo'), { ...command, aliases: undefined, enablement: undefined });
  assert.throws(() => validateCommand({ ...command, id: 'document.open' }, 'org.test.demo'));
  assert.throws(() => validateCommand({ ...command, aliases: [null] }, 'org.test.demo'));
  const definition = { id: 'general', title: 'General', fields: [{ id: 'enabled', title: 'Enabled', type: 'boolean', default: true }] };
  assert.deepEqual(validateSettings({ definition, values: { enabled: 'invalid' } }).values, { enabled: true });
  for (const id of ['__proto__', 'constructor', 'prototype', 123]) assert.throws(() => validateSettings({ definition: { ...definition, fields: [{ ...definition.fields[0], id }] } }));
  assert.throws(() => validateSettings({ definition: { ...definition, fields: [null] } }));
});
test('plugin worker runs disposal hooks in reverse order, suppresses late registrations and acknowledges shutdown', async () => {
  const messages = [], hooks = []; let closed = false;
  const runtime = vm.createContext({ setTimeout, clearTimeout, postMessage: value => messages.push(value), close: () => { closed = true; } });
  new vm.Script(workerScript).runInContext(runtime);
  const api = new vm.Script('api()').runInContext(runtime);
  api.onDispose(() => hooks.push('first'));
  api.onDispose(() => { hooks.push('second'); api.ui.notify('already revoked'); });
  await runtime.onmessage({ data: { type: 'dispose' } });
  assert.deepEqual(hooks, ['second', 'first']); assert.equal(closed, true);
  assert.deepEqual(messages.map(message => message.type), ['disposed']);
});
test('deduplicated plugin UI can reopen an identical dismissed modal', async () => {
  const messages = [];
  const runtime = vm.createContext({ setTimeout, clearTimeout, postMessage: value => messages.push(value), close() {} });
  new vm.Script(workerScript).runInContext(runtime);
  const api = new vm.Script('api()').runInContext(runtime);
  const item = { id: 'achievement', slot: 'modal', title: 'Finished' };
  api.ui.set(item); api.ui.set(item); assert.equal(messages.length, 1);
  await runtime.onmessage({ data: { type: 'response', requestId: messages[0].requestId, value: null } });
  await runtime.onmessage({ data: { type: 'event', name: 'ui.dismiss', value: 'achievement' } });
  api.ui.set(item); assert.equal(messages.length, 2);
  await runtime.onmessage({ data: { type: 'response', requestId: messages[1].requestId, value: null } });
  await runtime.onmessage({ data: { type: 'dispose' } });
});
test('plugin storage is namespaced, atomic and supports cross-runtime compare-and-set', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'shuding-plugin-storage-'));
  try {
    const storage = new PluginStorage(directory);
    await storage.access('org.test.one', 'storage.set', { key: 'counter', value: 1 });
    assert.equal((await storage.access('org.test.two', 'storage.get', 'counter')).value, null);
    const results = await Promise.all([2, 3].map(value => storage.access('org.test.one', 'storage.compareSet', { key: 'counter', value, revision: 1 })));
    assert.deepEqual(results, [true, false]);
    assert.deepEqual(await storage.access('org.test.one', 'storage.get', 'counter'), { revision: 2, value: 2 });
    await assert.rejects(storage.access('org.test.one', 'storage.get', '../secret'));
    assert.deepEqual((await fs.readdir(path.join(directory, 'org.test.one'))).filter(name => name.endsWith('.tmp')), []);
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});
