import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInThisContext } from 'node:vm';
import ts from 'typescript';

const source = readFileSync(new URL('../src/main/reader/focus.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const exports = {};
runInThisContext(`(function(exports) { ${compiled}\n})`)(exports);
const { createReaderFocusController } = exports;

class Window extends EventEmitter {
  fullscreen = false;
  destroyed = false;
  calls = [];
  fail = false;
  isFullScreen() { return this.fullscreen; }
  isDestroyed() { return this.destroyed; }
  setFullScreen(value) {
    this.calls.push(value);
    if (!this.fail) queueMicrotask(() => { this.fullscreen = value; this.emit(value ? 'enter-full-screen' : 'leave-full-screen'); });
  }
}

test('focus enters native fullscreen and restores a normal window on exit', async () => {
  const window = new Window();
  const updates = [];
  const focus = createReaderFocusController(window, (state) => updates.push(state));
  assert.deepEqual(await focus.setEnabled(true), { enabled: true, fullscreen: true });
  assert.deepEqual(await focus.setEnabled(false), { enabled: false, fullscreen: false });
  assert.deepEqual(window.calls, [true, false]);
  assert.equal(updates.length, 2);
  focus.dispose();
  assert.equal(window.listenerCount('leave-full-screen'), 0);
});

test('leaving focus preserves fullscreen when the window was already fullscreen', async () => {
  const window = new Window();
  window.fullscreen = true;
  const focus = createReaderFocusController(window, () => {});
  await focus.setEnabled(true);
  assert.deepEqual(await focus.setEnabled(false), { enabled: false, fullscreen: true });
  assert.deepEqual(window.calls, []);
  focus.dispose();
});

test('rapid enter/exit requests serialize native transitions', async () => {
  const window = new Window();
  const focus = createReaderFocusController(window, () => {});
  await Promise.all([focus.setEnabled(true), focus.setEnabled(false), focus.setEnabled(true)]);
  assert.deepEqual(window.calls, [true, false, true]);
  assert.deepEqual(focus.getState(), { enabled: true, fullscreen: true });
  focus.dispose();
});

test('an OS fullscreen exit ends focus and the next entry remembers the new window state', async () => {
  const window = new Window();
  const updates = [];
  const focus = createReaderFocusController(window, (state) => updates.push(state));
  await focus.setEnabled(true);
  window.fullscreen = false;
  window.emit('leave-full-screen');
  assert.deepEqual(updates.at(-1), { enabled: false, fullscreen: false });
  await focus.setEnabled(true);
  await focus.setEnabled(false);
  assert.equal(window.fullscreen, false);
  focus.dispose();
});

test('failed fullscreen transitions keep focus off and allow retry without leaking listeners', async () => {
  const window = new Window();
  window.fail = true;
  const focus = createReaderFocusController(window, () => {}, 10);
  await assert.rejects(focus.setEnabled(true), /全屏切换未完成/);
  assert.deepEqual(focus.getState(), { enabled: false, fullscreen: false });
  assert.equal(window.listenerCount('enter-full-screen'), 0);
  assert.equal(window.listenerCount('closed'), 0);
  window.fail = false;
  await focus.setEnabled(true);
  assert.equal(focus.getState().enabled, true);
  focus.dispose();
});
