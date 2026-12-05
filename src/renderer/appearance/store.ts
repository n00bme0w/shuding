import { useSyncExternalStore } from 'react';
import {
  BUILTIN_THEMES, DEFAULT_APPEARANCE, resolveAppearance,
  type AppearancePreferences, type AppearanceSnapshot, type ThemeCustomization
} from '../../shared/appearance';

const CACHE_KEY = 'shuding.appearance.v1';
let state: AppearanceSnapshot = { preferences: structuredClone(DEFAULT_APPEARANCE), themes: BUILTIN_THEMES, directory: '', issues: [], revision: -1, resetGeneration: 0 };
const listeners = new Set<() => void>();
let saving = false;
let error = '';
let started = false;
let writeId = 0;
let queue = Promise.resolve();
let timer: ReturnType<typeof setTimeout> | null = null;
let savedPreferences = state.preferences;
let uiState = { snapshot: state, saving, error };
let previewThemeId: string | null = null;
let previewSerial = 0;
export const getAppearanceSnapshot = () => state;
export async function beginThemePreview() {
  await flushAppearance();
  const serial = ++previewSerial;
  let ended = false;
  return {
    preview(themeId: string) { if (!ended && serial === previewSerial) { previewThemeId = themeId; apply(state); } },
    async commit(themeId: string) { if (ended || serial !== previewSerial) return; ended = true; previewThemeId = null; await updateAppearance({ themeId }, true); },
    dispose() { if (ended || serial !== previewSerial) return; ended = true; previewThemeId = null; apply(state); }
  };
}
export function appearanceError(value: unknown) {
  return (value instanceof Error ? value.message : String(value)).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
}
function notify() { uiState = { snapshot: state, saving, error }; for (const listener of listeners) listener(); }
function apply(snapshot: AppearanceSnapshot) {
  if (previewThemeId) snapshot = { ...snapshot, preferences: { ...snapshot.preferences, themeId: previewThemeId } };
  const theme = snapshot.themes.find(t => t.id === snapshot.preferences.themeId) ?? BUILTIN_THEMES[0];
  const { variables, effects, css } = resolveAppearance(snapshot.preferences, theme);
  const root = document.documentElement;
  root.dataset.theme = theme.id;
  root.dataset.themeMode = theme.mode;
  root.dataset.surface = effects.surface;
  root.dataset.canvas = effects.canvas;
  root.dataset.accentFlow = effects.accentFlow;
  root.dataset.themeMotion = effects.motion;
  root.dataset.pdfTone = snapshot.preferences.pdfTone === 'theme' ? (theme.mode === 'dark' ? 'night' : theme.id === 'sepia' ? 'warm' : 'original') : snapshot.preferences.pdfTone;
  let base = document.getElementById('shuding-theme-tokens') as HTMLStyleElement | null;
  let custom = document.getElementById('shuding-theme-css') as HTMLStyleElement | null;
  if (!base) { base = document.createElement('style'); base.id = 'shuding-theme-tokens'; document.head.append(base); }
  if (!custom) { custom = document.createElement('style'); custom.id = 'shuding-theme-css'; document.head.append(custom); }
  base.textContent = ':root{color-scheme:' + theme.mode + ';' + Object.entries(variables).map(([key, value]) => key + ':' + value + ';').join('') + '}';
  custom.textContent = css;
  // EPUB iframes read resolved root tokens without rebuilding their book instance.
  window.dispatchEvent(new Event('shuding:appearance'));
}
function accept(snapshot: AppearanceSnapshot) {
  if (snapshot.revision < state.revision) return;
  if (snapshot.resetGeneration !== state.resetGeneration) {
    ++writeId;
    if (timer) clearTimeout(timer);
    timer = null; saving = false; error = '';
  }
  if (saving) {
    // A save response or file watcher may arrive while newer local changes are queued.
    state = { ...snapshot, preferences: state.preferences };
  } else { state = snapshot; savedPreferences = snapshot.preferences; }
  apply(state); notify();
  cache();
}
function cache() { try { localStorage.setItem(CACHE_KEY, JSON.stringify(state)); } catch { /* Private/full storage does not block themes. */ } }

export function initializeAppearance() {
  if (started) return; started = true;
  try {
    const cached = JSON.parse(localStorage.getItem(CACHE_KEY) ?? 'null') as AppearanceSnapshot | null;
    if (cached?.preferences?.version === 1 && Array.isArray(cached.themes) && cached.themes.some(t => t.id === cached.preferences.themeId)) {
      state = { ...cached, revision: -1, resetGeneration: 0 }; savedPreferences = state.preferences;
    }
  } catch { /* A damaged cache is replaced by the authoritative main-process state. */ }
  apply(state); notify();
  if (!window.shuding?.getAppearance) return;
  window.shuding.subscribeAppearance(accept);
  void window.shuding.getAppearance().then(accept).catch(e => { error = appearanceError(e); notify(); });
  window.addEventListener('pagehide', flushAppearance);
}
export function useAppearance() {
  return useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => uiState);
}
function persist(id: number, preferences: AppearancePreferences) {
  const generation = state.resetGeneration;
  queue = queue.then(async () => {
    if (id !== writeId) return;
    try {
      if (!window.shuding?.saveAppearance) throw new Error('桌面主题服务不可用');
      const next = await window.shuding.saveAppearance(preferences, generation);
      savedPreferences = next.preferences;
      if (id === writeId) { saving = false; error = ''; accept(next); }
    } catch (e) {
      if (id === writeId) {
        saving = false; error = appearanceError(e);
        state = { ...state, preferences: savedPreferences }; apply(state); notify();
      }
    }
  });
  return queue;
}
export function flushAppearance() {
  if (timer) { clearTimeout(timer); timer = null; return persist(writeId, state.preferences); }
  return queue;
}
export function updateAppearance(update: Partial<AppearancePreferences>, immediate = false) {
  const next = { ...state.preferences, ...update };
  const id = ++writeId;
  if (timer) clearTimeout(timer);
  state = { ...state, preferences: next }; saving = true; error = ''; apply(state); notify();
  if (immediate) { timer = null; return persist(id, next); }
  timer = setTimeout(() => { timer = null; void persist(id, next); }, 240);
  return Promise.resolve();
}
export function customizeTheme(update: Partial<ThemeCustomization>) {
  const p = state.preferences, current = p.themes[p.themeId] ?? {};
  return updateAppearance({ themes: { ...p.themes, [p.themeId]: { ...current, ...update } } });
}
// Freeform CSS is validated by the main process before it ever reaches the page.
export async function saveThemeCss(css: string) {
  await flushAppearance();
  const p = state.preferences;
  const next = { ...p, themes: { ...p.themes, [p.themeId]: { ...p.themes[p.themeId], css } } };
  if (!window.shuding?.saveAppearance) throw new Error('桌面主题服务不可用');
  const result = await window.shuding.saveAppearance(next, state.resetGeneration);
  accept(result);
}
export async function appearanceAction(action: 'refreshThemes' | 'resetAppearance' | 'importTheme' | 'createTheme' | 'openThemeDirectory') {
  await flushAppearance();
  try {
    const result = await window.shuding[action]();
    if (result) accept(result);
    error = ''; notify();
  } catch (e) { error = appearanceError(e); notify(); }
}
export function resetCurrentTheme() {
  const p = state.preferences, themes = { ...p.themes }; delete themes[p.themeId];
  return updateAppearance({ themes });
}
