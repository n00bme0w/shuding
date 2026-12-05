import * as css from 'css-tree';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  BUILTIN_THEMES, DEFAULT_APPEARANCE, LIGHT_COLORS,
  type AppearancePreferences, type ThemeControl, type ThemeEffects, type ThemeManifest
} from '../../shared/appearance';

const ID = /^[a-z][a-z0-9-]{0,63}$/;
const VARIABLE = /^--[a-zA-Z][a-zA-Z0-9_-]{0,95}$/;
const MAX_CSS = 256 * 1024;
const choices = <const T extends string>(value: unknown, allowed: readonly T[], label: string): T => {
  if (typeof value !== 'string' || !allowed.includes(value as T)) throw new Error(label + '无效');
  return value as T;
};
const record = (value: unknown, label: string): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(label + '必须是对象');
  return value as Record<string, unknown>;
};
const string = (value: unknown, label: string, max = 160): string => {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error(label + '无效');
  return value;
};
const number = (value: unknown, min: number, max: number, label: string): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) throw new Error(label + '应在 ' + min + '–' + max + ' 之间');
  return value;
};
function tree(source: string, context: 'stylesheet' | 'value') {
  return css.parse(source, { context, parseCustomProperty: true, onParseError(error) { throw error; } });
}
function inspect(node: css.CssNode) {
  css.walk(node, (item) => {
    if (item.type === 'Raw') throw new Error('无法解析的 CSS：' + item.value.slice(0, 80));
    if (item.type === 'Atrule' && !['media', 'supports', 'layer', 'container', 'keyframes', '-webkit-keyframes', 'font-face', 'property', 'starting-style', 'scope', 'page'].includes(css.ident.decode(item.name).toLowerCase())) {
      throw new Error('不支持 @' + item.name + '；请在 theme.css 中直接编写样式');
    }
    if (item.type === 'Function' && ['expression', 'src', 'paint'].includes(css.ident.decode(item.name).toLowerCase())) throw new Error('不支持的 CSS 函数：' + item.name);
    if (item.type === 'Function' && ['image', 'image-set', '-webkit-image-set'].includes(css.ident.decode(item.name).toLowerCase())) {
      css.walk(item, child => {
        if (child.type === 'Function' && ['var', 'attr'].includes(css.ident.decode(child.name).toLowerCase())) throw new Error('image-set / image 中请直接使用本地 url()，避免间接资源引用');
      });
    }
    if (item.type === 'Declaration' && /^(behavior|-moz-binding)$/i.test(css.ident.decode(item.property))) throw new Error('不支持的 CSS 属性');
  });
}
export function validateCssValue(value: unknown, label = 'CSS 值') {
  const result = string(value, label, 2048);
  const parsed = tree(result, 'value');
  inspect(parsed);
  css.walk(parsed, (item) => {
    if (item.type === 'Url' || item.type === 'Function' && ['image', 'image-set', '-webkit-image-set'].includes(css.ident.decode(item.name).toLowerCase())) throw new Error(label + '中不能引用资源，请使用 theme.css');
  });
  return result;
}
function color(value: unknown) {
  const result = validateCssValue(value, '颜色');
  const parsed = tree(result, 'value');
  if (css.lexer.matchType('color', parsed).error) throw new Error('颜色无效：' + result);
  return result;
}
function colors(value: unknown): ThemeManifest['colors'] {
  const result: Record<string, string> = {};
  for (const [key, v] of Object.entries(record(value, 'colors'))) {
    if (!Object.hasOwn(LIGHT_COLORS, key)) throw new Error('未知的颜色变量：' + key);
    result[key] = color(v);
  }
  return result;
}
function effects(value: unknown): Partial<ThemeEffects> {
  const v = record(value, 'effects'), result: Partial<ThemeEffects> = {};
  for (const key of Object.keys(v)) if (!['surface', 'canvas', 'accentFlow', 'motion', 'intensity', 'speed'].includes(key)) throw new Error('未知的效果：' + key);
  if (v.surface !== undefined) result.surface = choices(v.surface, ['plain', 'glass', 'neon'], '表面效果');
  if (v.canvas !== undefined) result.canvas = choices(v.canvas, ['plain', 'grid', 'aurora'], '背景效果');
  if (v.accentFlow !== undefined) result.accentFlow = choices(v.accentFlow, ['static', 'spectrum'], '强调色效果');
  if (v.motion !== undefined) result.motion = choices(v.motion, ['system', 'off'], '动态效果');
  if (v.intensity !== undefined) result.intensity = number(v.intensity, 0, 1, '效果强度');
  if (v.speed !== undefined) result.speed = number(v.speed, 12, 120, '动画周期');
  return result;
}
function control(value: unknown): ThemeControl {
  const v = record(value, 'control');
  const base = { id: string(v.id, '控件 ID', 64), label: string(v.label, '控件名称', 80), variable: string(v.variable, '控件变量', 98) };
  if (!ID.test(base.id) || !VARIABLE.test(base.variable)) throw new Error('控件 ID 或 CSS 变量名无效');
  switch (v.type) {
    case 'color': return { ...base, type: 'color', default: color(v.default) };
    case 'range': {
      const min = number(v.min, -10000, 10000, '下限'), max = number(v.max, min + .0001, 10000, '上限');
      return { ...base, type: 'range', min, max, default: number(v.default, min, max, '默认值'), step: number(v.step, .0001, max - min, '步长'), unit: v.unit === undefined ? '' : choices(v.unit, ['', 'px', 'em', 'rem', '%', 's'], '单位') };
    }
    case 'select': {
      if (!Array.isArray(v.options) || v.options.length < 2 || v.options.length > 24) throw new Error('选项应为 2–24 项');
      const options = v.options.map((item) => { const o = record(item, '选项'); return { label: string(o.label, '选项名称', 80), value: validateCssValue(o.value) }; });
      const d = validateCssValue(v.default);
      if (!options.some(o => o.value === d)) throw new Error('默认值不在选项中');
      return { ...base, type: 'select', options, default: d };
    }
    case 'toggle':
      if (typeof v.default !== 'boolean') throw new Error('开关默认值必须为布尔值');
      return { ...base, type: 'toggle', default: v.default, on: validateCssValue(v.on), off: validateCssValue(v.off) };
    default: throw new Error('未知的控件类型');
  }
}
export function validateManifest(value: unknown): ThemeManifest {
  const v = record(value, '主题');
  if (v.schemaVersion !== 1) throw new Error('主题需要 schemaVersion: 1');
  const id = string(v.id, '主题 ID', 64);
  if (!ID.test(id) || BUILTIN_THEMES.some(t => t.id === id)) throw new Error('主题 ID 无效或与内置主题重复');
  const result: ThemeManifest = { schemaVersion: 1, id, name: string(v.name, '主题名称', 80), mode: choices(v.mode, ['light', 'dark'], '明暗模式') };
  if (v.author !== undefined) result.author = string(v.author, '作者');
  if (v.description !== undefined) result.description = string(v.description, '主题说明', 400);
  if (v.colors !== undefined) result.colors = colors(v.colors);
  if (v.effects !== undefined) result.effects = effects(v.effects);
  if (v.styles !== undefined) result.styles = string(v.styles, '样式路径', 200);
  if (v.variables !== undefined) {
    const entries = Object.entries(record(v.variables, 'variables'));
    if (entries.length > 128) throw new Error('自定义变量不能超过 128 个');
    result.variables = Object.fromEntries(entries.map(([key, v]) => {
      if (!VARIABLE.test(key)) throw new Error('CSS 变量名无效：' + key);
      return [key, validateCssValue(v)];
    }));
  }
  if (v.controls !== undefined) {
    if (!Array.isArray(v.controls) || v.controls.length > 32) throw new Error('控件不能超过 32 个');
    result.controls = v.controls.map(control);
    if (new Set(result.controls.map(c => c.id)).size !== result.controls.length) throw new Error('控件 ID 重复');
    if (new Set(result.controls.map(c => c.variable)).size !== result.controls.length) throw new Error('控件变量重复');
  }
  return result;
}

export function validatePreferences(value: unknown): AppearancePreferences {
  const v = record(value, '外观设置');
  if (v.version !== 1) throw new Error('不支持的外观设置版本');
  const themeId = string(v.themeId, '主题 ID', 64);
  if (!ID.test(themeId)) throw new Error('主题 ID 无效');
  const result: AppearancePreferences = {
    version: 1, themeId, uiFont: validateCssValue(v.uiFont, '界面字体'), uiSize: number(v.uiSize, 11, 18, '界面字号'),
    readerFont: validateCssValue(v.readerFont, '阅读字体'), readerSize: number(v.readerSize, 14, 28, '阅读字号'),
    readerLineHeight: number(v.readerLineHeight, 1.3, 2.4, '阅读行距'), radius: number(v.radius, 0, 24, '圆角'),
    pdfTone: choices(v.pdfTone, ['original', 'warm', 'night', 'theme'], 'PDF 纸张'), themes: {}
  };
  const entries = Object.entries(record(v.themes ?? {}, '主题自定义设置'));
  if (entries.length > 128) throw new Error('主题设置过多');
  for (const [id, data] of entries) {
    if (!ID.test(id)) throw new Error('主题 ID 无效');
    const item = record(data, '主题自定义设置');
    const custom: AppearancePreferences['themes'][string] = {};
    if (item.colors !== undefined) custom.colors = colors(item.colors);
    if (item.effects !== undefined) custom.effects = effects(item.effects);
    if (item.css !== undefined) { if (typeof item.css !== 'string' || item.css.length > MAX_CSS) throw new Error('CSS 过长'); custom.css = item.css; }
    if (item.controls !== undefined) {
      const controls = Object.entries(record(item.controls, '控件值'));
      if (controls.length > 32) throw new Error('控件值过多');
      custom.controls = Object.fromEntries(controls.map(([key, val]) => {
        if (!ID.test(key) || !['string', 'number', 'boolean'].includes(typeof val)) throw new Error('控件值无效');
        if (typeof val === 'string') validateCssValue(val);
        if (typeof val === 'number') number(val, -10000, 10000, '控件值');
        return [key, val as string | number | boolean];
      }));
    }
    result.themes[id] = custom;
  }
  return result;
}
export function normalizeControls(preferences: AppearancePreferences, manifests: ThemeManifest[]) {
  // An author can change a control's type/range while the app is running.
  // Discard only stale values, retaining the user's other customizations.
  for (const [id, custom] of Object.entries(preferences.themes)) {
    const manifest = manifests.find(t => t.id === id);
    if (!manifest || !custom.controls) continue;
    for (const [key, value] of Object.entries(custom.controls)) {
      const c = manifest.controls?.find(c => c.id === key);
      if (!c || c.type === 'toggle' && typeof value !== 'boolean'
        || c.type === 'range' && (typeof value !== 'number' || value < c.min || value > c.max)
        || c.type === 'select' && !c.options.some(o => o.value === value)
        || c.type === 'color' && (typeof value !== 'string' || (() => { try { color(value); return false; } catch { return true; } })())) delete custom.controls[key];
    }
  }
  return preferences;
}

export async function containedPath(root: string, relative: string) {
  if (path.isAbsolute(relative) || relative.includes('\0') || /[?#]/.test(relative)) throw new Error('主题资源必须是主题目录内的相对路径');
  const [realRoot, target] = await Promise.all([fs.realpath(root), fs.realpath(path.resolve(root, relative))]);
  const rel = path.relative(realRoot, target);
  if (!rel || rel.startsWith('..' + path.sep) || rel === '..' || path.isAbsolute(rel)) throw new Error('主题资源不能越过主题目录');
  return target;
}
const MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.avif': 'image/avif', '.svg': 'image/svg+xml', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf' };
export async function compileCss(source: string, directory?: string, assets?: Set<string>) {
  if (source.length > MAX_CSS) throw new Error('CSS 不能超过 256 KB');
  const parsed = tree(source, 'stylesheet');
  inspect(parsed);
  const urls: { value: string }[] = [];
  css.walk(parsed, function (item) {
    if (item.type === 'Url') urls.push(item);
    if (item.type === 'String' && this.function && ['image', 'image-set', '-webkit-image-set'].includes(css.ident.decode(this.function.name).toLowerCase())) urls.push(item);
  });
  let size = 0;
  for (const node of urls) {
    const url = node.value.trim();
    if (url.startsWith('#')) continue;
    if (/^data:(image\/(png|jpeg|webp|gif|avif)|font\/(woff2?|ttf|otf));base64,[a-z\d+/=]+$/i.test(url)) { size += url.length; if (size > 8 * 1024 * 1024) throw new Error('主题资源总量超过 8 MB'); continue; }
    if (!directory || /^[a-z][a-z\d+.-]*:|^[/\\]/i.test(url)) throw new Error('主题只支持本地图片和字体：' + url.slice(0, 80));
    const target = await containedPath(directory, url);
    const mime = MIME[path.extname(target).toLowerCase()];
    if (!mime) throw new Error('不支持的主题资源：' + url);
    const stat = await fs.stat(target);
    if (!stat.isFile() || stat.size > 4 * 1024 * 1024) throw new Error('单个主题资源不能超过 4 MB');
    const data = await fs.readFile(target); size += data.length;
    if (size > 8 * 1024 * 1024) throw new Error('主题资源总量超过 8 MB');
    if (mime === 'image/svg+xml' && /<!DOCTYPE|<script|<foreignObject|(?:href|src)\s*=\s*["'](?!#)|url\(\s*["']?(?!#)/i.test(data.toString('utf8'))) throw new Error('SVG 只能包含独立图形');
    assets?.add(target);
    node.value = 'data:' + mime + ';base64,' + data.toString('base64');
  }
  return css.generate(parsed);
}

export const freshAppearance = (): AppearancePreferences => structuredClone(DEFAULT_APPEARANCE);
