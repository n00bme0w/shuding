import fs from 'node:fs/promises';
import { watch, type FSWatcher } from 'node:fs';
import path from 'node:path';
import { setTimeout, clearTimeout } from 'node:timers';
import {
  BUILTIN_THEMES, type AppearancePreferences, type AppearanceSnapshot, type InstalledTheme
} from '../../shared/appearance';
import { compileCss, containedPath, freshAppearance, normalizeControls, validateManifest, validatePreferences } from './validate';

type LocalTheme = { theme: InstalledTheme; directory: string; files: Set<string> };
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

export function createAppearanceService(root: string, onChange: (snapshot: AppearanceSnapshot) => void = () => {}) {
  const directory = path.join(root, 'themes');
  const preferencePath = path.join(root, 'appearance.json');
  let preferences = freshAppearance();
  let local: LocalTheme[] = [];
  let issues: string[] = [];
  let preferenceIssue: string | null = null;
  let revision = 0;
  let resetGeneration = 0;
  let lastDisk = '';
  let watchers: FSWatcher[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  let pending = Promise.resolve();
  const serial = <T>(operation: () => Promise<T>) => {
    const result = pending.then(operation);
    pending = result.then(() => {}, () => {});
    return result;
  };
  const themes = () => [...structuredClone(BUILTIN_THEMES), ...local.map(l => structuredClone(l.theme))];
  const snapshot = (): AppearanceSnapshot => ({ preferences: structuredClone(preferences), themes: themes(), directory, issues: [...(preferenceIssue ? [preferenceIssue] : []), ...issues], revision, resetGeneration });
  const emit = () => { revision++; const value = snapshot(); if (!disposed) onChange(value); return value; };
  async function readTheme(folder: string): Promise<LocalTheme> {
    folder = await fs.realpath(folder);
    const manifestPath = await containedPath(folder, 'manifest.json');
    if ((await fs.stat(manifestPath)).size > 64 * 1024) throw new Error('manifest.json 不能超过 64 KB');
    const manifest = validateManifest(JSON.parse(await fs.readFile(manifestPath, 'utf8')));
    const files = new Set([manifestPath]);
    let css = '';
    if (manifest.styles) {
      const cssPath = await containedPath(folder, manifest.styles);
      if ((await fs.stat(cssPath)).size > 256 * 1024) throw new Error('CSS 不能超过 256 KB');
      files.add(cssPath);
      // Resource paths are relative to the CSS file; they must also remain in the theme folder.
      const source = await fs.readFile(cssPath, 'utf8');
      const assets = new Set<string>();
      css = await compileCss(source, path.dirname(cssPath), assets);
      for (const asset of assets) { await containedPath(folder, path.relative(folder, asset)); files.add(asset); }
    }
    return { directory: folder, theme: { ...manifest, source: 'local', css }, files };
  }
  async function scan() {
    const previous = new Map(local.map(l => [l.directory, l]));
    const next: LocalTheme[] = [];
    const errors: string[] = [];
    const folders = (await fs.readdir(directory, { withFileTypes: true })).filter(e => e.isDirectory() && !e.name.startsWith('.')).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of folders.slice(0, 128)) {
      const folder = path.join(directory, entry.name);
      try {
        const item = await readTheme(folder);
        if (next.some(l => l.theme.id === item.theme.id)) throw new Error('主题 ID 重复：' + item.theme.id);
        next.push(item);
      } catch (error) {
        const old = previous.get(folder);
        if (old && !next.some(l => l.theme.id === old.theme.id)) next.push(old);
        errors.push(entry.name + '：' + message(error) + (old ? '（继续使用上次有效版本）' : ''));
      }
    }
    local = next; issues = errors;
  }
  async function cleanPreferences(input: unknown) {
    const value = normalizeControls(validatePreferences(input), themes());
    if (!themes().some(t => t.id === value.themeId)) throw new Error('主题不存在：' + value.themeId);
    // Snippets deliberately contain no file URLs; keep source human-editable on disk.
    for (const custom of Object.values(value.themes)) if (custom.css) await compileCss(custom.css);
    return value;
  }
  async function readPreferences() {
    try {
      if ((await fs.stat(preferencePath)).size > 2 * 1024 * 1024) throw new Error('外观设置文件过大');
      const source = await fs.readFile(preferencePath, 'utf8');
      if (source === lastDisk) return;
      const input = JSON.parse(source);
      // A deleted theme should leave the application usable on next launch.
      if (input && typeof input === 'object' && typeof input.themeId === 'string' && !themes().some(t => t.id === input.themeId)) input.themeId = 'paper';
      preferences = await cleanPreferences(input);
      lastDisk = source; preferenceIssue = null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') preferenceIssue = 'appearance.json：' + message(error) + '（继续使用有效设置）';
    }
  }
  async function persist() {
    const text = JSON.stringify(preferences, null, 2) + '\n';
    const temporary = preferencePath + '.tmp';
    await fs.writeFile(temporary, text, { mode: 0o600 });
    await fs.rename(temporary, preferencePath);
    lastDisk = text; preferenceIssue = null;
  }
  const schedule = () => {
    if (disposed) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; void refresh().catch(error => { preferenceIssue = message(error); emit(); }); }, 220);
    timer.unref();
  };
  function installWatchers() {
    for (const watcher of watchers) watcher.close(); watchers = [];
    const directories = new Set([directory, ...local.flatMap(l => [l.directory, ...[...l.files].map(f => path.dirname(f))])]);
    // Watch malformed/new folders too, so fixing their manifest takes effect automatically.
    const install = (target: string, callback: (name: string | null) => void) => {
      try { const watcher = watch(target, (_event, name) => callback(name)); watcher.on('error', schedule); watchers.push(watcher); } catch { /* Manual refresh remains available. */ }
    };
    for (const target of directories) install(target, schedule);
    install(root, name => { if (name === 'appearance.json') schedule(); });
    void fs.readdir(directory, { withFileTypes: true }).then(entries => {
      if (disposed) return;
      for (const entry of entries) if (entry.isDirectory() && !directories.has(path.join(directory, entry.name))) install(path.join(directory, entry.name), schedule);
    }).catch(() => {});
  }
  function refresh() {
    return serial(async () => {
      await scan(); await readPreferences();
      if (!themes().some(t => t.id === preferences.themeId)) { preferences.themeId = 'paper'; await persist(); }
      normalizeControls(preferences, themes());
      installWatchers(); return emit();
    });
  }
  const ready = serial(async () => {
    await fs.mkdir(directory, { recursive: true });
    await scan(); await readPreferences();
    try { await fs.access(preferencePath); } catch { await persist(); }
    installWatchers(); return snapshot();
  });
  return {
    ready,
    directory,
    get: async () => { await pending; return snapshot(); },
    refresh,
    save: (input: AppearancePreferences, expectedGeneration = resetGeneration) => serial(async () => {
      if (expectedGeneration !== resetGeneration) throw new Error('外观已恢复默认，请重新修改');
      const next = await cleanPreferences(input);
      const before = preferences; preferences = next;
      try { await persist(); } catch (error) { preferences = before; throw error; }
      return emit();
    }),
    reset: () => serial(async () => {
      const before = preferences; preferences = freshAppearance();
      try { await persist(); } catch (error) { preferences = before; throw error; }
      resetGeneration++; return emit();
    }),
    import: (manifestPath: string) => serial(async () => {
      if (path.basename(manifestPath) !== 'manifest.json') throw new Error('请选择主题目录中的 manifest.json');
      const source = await readTheme(path.dirname(manifestPath));
      const destination = path.join(directory, source.theme.id);
      try { await fs.access(destination); throw new Error('同名主题已经存在，请修改原文件或更换主题 ID'); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      if (local.some(l => l.theme.id === source.theme.id)) throw new Error('同名主题已经存在');
      const staging = path.join(directory, '.' + source.theme.id + '-import');
      await fs.rm(staging, { recursive: true, force: true });
      try {
        for (const file of source.files) {
          const target = path.join(staging, path.relative(source.directory, file));
          await fs.mkdir(path.dirname(target), { recursive: true }); await fs.copyFile(file, target);
        }
        await fs.rename(staging, destination);
      } catch (error) { await fs.rm(staging, { recursive: true, force: true }); throw error; }
      await scan(); installWatchers();
      preferences.themeId = source.theme.id; await persist(); return emit();
    }),
    create: () => serial(async () => {
      let id = 'my-theme', n = 1;
      const occupied = new Set((await fs.readdir(directory)));
      while (occupied.has(id) || themes().some(t => t.id === id)) id = 'my-theme-' + (++n);
      const folder = path.join(directory, id);
      await fs.mkdir(folder);
      const manifest = {
        schemaVersion: 1, id, name: '我的主题', mode: 'dark', styles: 'theme.css',
        colors: { accent: '#c6fa72', 'accent-ink': '#20300f', 'accent-soft': '#2c3d24' },
        effects: { surface: 'neon', canvas: 'grid', intensity: 0.45 },
        controls: [{ id: 'glow', label: '光晕半径', type: 'range', variable: '--theme-glow', default: 20, min: 0, max: 48, step: 1, unit: 'px' }]
      };
      await fs.writeFile(path.join(folder, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
      await fs.writeFile(path.join(folder, 'theme.css'), '/* Save this file to reload your theme. All app tokens are available here. */\n.sidebar-brand { filter: drop-shadow(0 0 var(--theme-glow, 20px) var(--accent)); }\n');
      await scan(); installWatchers(); preferences.themeId = id; await persist();
      return { snapshot: emit(), path: folder };
    }),
    dispose: () => { disposed = true; if (timer) clearTimeout(timer); for (const watcher of watchers) watcher.close(); watchers = []; }
  };
}
