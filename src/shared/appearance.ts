export const THEME_VERSION = 1;
export type ThemeMode = 'light' | 'dark';
export type ThemeEffects = {
  surface: 'plain' | 'glass' | 'neon';
  canvas: 'plain' | 'grid' | 'aurora';
  accentFlow: 'static' | 'spectrum';
  motion: 'system' | 'off';
  intensity: number;
  speed: number;
};
export type ThemeControl = {
  id: string;
  label: string;
  variable: string;
} & (
  | { type: 'color'; default: string }
  | { type: 'range'; default: number; min: number; max: number; step: number; unit?: '' | 'px' | 'em' | 'rem' | '%' | 's' }
  | { type: 'select'; default: string; options: { label: string; value: string }[] }
  | { type: 'toggle'; default: boolean; on: string; off: string }
);
export type ThemeManifest = {
  schemaVersion: 1;
  id: string;
  name: string;
  author?: string;
  description?: string;
  mode: ThemeMode;
  colors?: Partial<Record<keyof typeof LIGHT_COLORS, string>>;
  variables?: Record<string, string>;
  effects?: Partial<ThemeEffects>;
  styles?: string;
  controls?: ThemeControl[];
};
export type InstalledTheme = ThemeManifest & { source: 'builtin' | 'local'; css: string };
export type ThemeCustomization = {
  colors?: ThemeManifest['colors'];
  effects?: Partial<ThemeEffects>;
  controls?: Record<string, string | number | boolean>;
  css?: string;
};
export type AppearancePreferences = {
  version: 1;
  themeId: string;
  uiFont: string;
  uiSize: number;
  readerFont: string;
  readerSize: number;
  readerLineHeight: number;
  radius: number;
  pdfTone: 'original' | 'warm' | 'night' | 'theme';
  themes: Record<string, ThemeCustomization>;
};
export type AppearanceSnapshot = {
  preferences: AppearancePreferences;
  themes: InstalledTheme[];
  directory: string;
  issues: string[];
  revision: number;
  resetGeneration: number;
};

export const UI_FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", sans-serif';
export const READER_FONT = 'Georgia, "Noto Serif CJK SC", "Songti SC", serif';
export const LIGHT_COLORS = {
  ink: '#20242a', muted: '#68717c', faint: '#929daa', line: '#dfe3e8',
  panel: '#ffffff', 'panel-alt': '#f7f8fa', canvas: '#eef1f4', sidebar: '#f7f8fa',
  accent: '#315f8c', 'accent-soft': '#eaf1f8', 'accent-ink': '#ffffff',
  'accent-2': '#6f78bc', 'accent-3': '#309d92',
  danger: '#b34a42', 'danger-soft': '#fcf1f0', 'danger-ink': '#ffffff', success: '#38684a', 'success-soft': '#edf5ef',
  warning: '#9a5e17', 'warning-soft': '#fff8e9', quote: '#89341f',
  paper: '#ffffff', 'reader-ink': '#292620', highlight: '#f4cc4e',
  'shadow-color': '#1b222a', 'overlay-color': '#20242a', 'selection-toolbar': '#273343', 'selection-toolbar-ink': '#ffffff'
};
export const DARK_COLORS: typeof LIGHT_COLORS = {
  ink: '#e3e7ed', muted: '#a0aab7', faint: '#738195', line: '#303a48',
  panel: '#1b222d', 'panel-alt': '#202a37', canvas: '#111721', sidebar: '#161d27',
  accent: '#8cbae8', 'accent-soft': '#253a50', 'accent-ink': '#102337',
  'accent-2': '#b6a6f2', 'accent-3': '#6ad6c2',
  danger: '#f2a49a', 'danger-soft': '#412c30', 'danger-ink': '#381916', success: '#91caa8', 'success-soft': '#20392f',
  warning: '#e7be75', 'warning-soft': '#3c3326', quote: '#e5ad8d',
  paper: '#1c2430', 'reader-ink': '#dce0e6', highlight: '#b9a04c',
  'shadow-color': '#03080f', 'overlay-color': '#02060c', 'selection-toolbar': '#e2e8ef', 'selection-toolbar-ink': '#1b2734'
};
export const DEFAULT_EFFECTS: ThemeEffects = { surface: 'plain', canvas: 'plain', accentFlow: 'static', motion: 'system', intensity: 0.5, speed: 36 };
export const DEFAULT_APPEARANCE: AppearancePreferences = {
  version: 1, themeId: 'paper', uiFont: UI_FONT, uiSize: 13, readerFont: READER_FONT,
  readerSize: 18, readerLineHeight: 1.82, radius: 10, pdfTone: 'original', themes: {}
};
export const BUILTIN_THEMES: InstalledTheme[] = [
  { schemaVersion: 1, id: 'paper', name: '纸白', description: '清晰、安静的日常阅读', mode: 'light', source: 'builtin', css: '' },
  { schemaVersion: 1, id: 'sepia', name: '暖砂', description: '温暖的纸张与墨色', mode: 'light', source: 'builtin', css: '', colors: {
    ink: '#39342b', muted: '#807565', faint: '#a49a8b', panel: '#faf6ed', 'panel-alt': '#f0eadf',
    canvas: '#e8e0d3', sidebar: '#f3ede2', line: '#ddd3c3', accent: '#89633e', 'accent-soft': '#eee4d6',
    'accent-2': '#ab8861', 'accent-3': '#78866a', paper: '#fcf7ec', 'reader-ink': '#393225'
  } },
  { schemaVersion: 1, id: 'midnight', name: '夜航', description: '低亮度，清晰的层次', mode: 'dark', source: 'builtin', css: '' },
  { schemaVersion: 1, id: 'neon', name: '荧光', description: '炭黑底色，酸橙色的光', mode: 'dark', source: 'builtin', css: '', colors: {
    ink: '#e7ede5', muted: '#a1ad9c', faint: '#74806f', canvas: '#11150f', sidebar: '#171c14',
    panel: '#1d2419', 'panel-alt': '#252d20', line: '#384331', accent: '#d4ff56',
    'accent-soft': '#303d1e', 'accent-ink': '#1c2808', 'accent-2': '#70ffc5', 'accent-3': '#f6adfa',
    paper: '#1c231a', 'reader-ink': '#e1e7db'
  }, effects: { surface: 'neon', canvas: 'grid', intensity: 0.55 } },
  { schemaVersion: 1, id: 'aurora', name: '极光', description: '缓慢流动的色彩，稳定的书页', mode: 'dark', source: 'builtin', css: '', colors: {
    canvas: '#111720', sidebar: '#171e2a', panel: '#1c2635', 'panel-alt': '#242e40',
    accent: '#8fe7d3', 'accent-ink': '#12332c', 'accent-soft': '#233e40', 'accent-2': '#c6a0f6',
    'accent-3': '#7dbbf4', paper: '#1c2532'
  }, effects: { surface: 'glass', canvas: 'aurora', accentFlow: 'spectrum', intensity: 0.48, speed: 40 } }
];

export function resolveAppearance(preferences: AppearancePreferences, theme: InstalledTheme) {
  const custom = preferences.themes[theme.id] ?? {};
  const colors = { ...(theme.mode === 'dark' ? DARK_COLORS : LIGHT_COLORS), ...theme.colors, ...custom.colors };
  const effects = { ...DEFAULT_EFFECTS, ...theme.effects, ...custom.effects };
  const variables: Record<string, string> = {
    ...Object.fromEntries(Object.entries(colors).map(([key, value]) => ['--' + key, value])),
    '--ui-font': preferences.uiFont, '--ui-size': preferences.uiSize + 'px',
    '--reader-font': preferences.readerFont, '--reader-size': preferences.readerSize + 'px',
    '--reader-line-height': String(preferences.readerLineHeight), '--radius': preferences.radius + 'px',
    '--effect-intensity': String(effects.intensity), '--effect-speed': effects.speed + 's', ...theme.variables
  };
  for (const control of theme.controls ?? []) {
    const value = custom.controls?.[control.id] ?? control.default;
    variables[control.variable] = control.type === 'range' ? String(value) + (control.unit ?? '') : control.type === 'toggle' ? (value ? control.on : control.off) : String(value);
  }
  return { colors, effects, variables, css: [theme.css, custom.css ?? ''].filter(Boolean).join('\n') };
}
