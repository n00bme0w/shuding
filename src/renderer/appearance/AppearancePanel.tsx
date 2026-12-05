import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { READER_FONT, UI_FONT, resolveAppearance, type ThemeControl } from '../../shared/appearance';
import { Icon } from '../ui/Icon';
import { appearanceAction, appearanceError, customizeTheme, resetCurrentTheme, saveThemeCss, updateAppearance, useAppearance } from './store';

function Row({ label, children, detail }: { label: string; children: ReactNode; detail?: string }) {
  return <label className="appearance-row"><span>{label}{detail ? <small>{detail}</small> : null}</span>{children}</label>;
}
function ColorInput({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  const [text, setText] = useState(value);
  const [invalid, setInvalid] = useState(false);
  const pickerColor = useMemo(() => {
    const canvas = document.createElement('canvas'); canvas.width = 1; canvas.height = 1;
    const context = canvas.getContext('2d');
    if (!context) return '#808080';
    context.fillStyle = value; context.fillRect(0, 0, 1, 1);
    return '#' + Array.from(context.getImageData(0, 0, 1, 1).data).slice(0, 3).map(v => v.toString(16).padStart(2, '0')).join('');
  }, [value]);
  useEffect(() => { setText(value); setInvalid(false); }, [value]);
  function commit() {
    const valid = CSS.supports('color', text) && !/var\(|url\(/i.test(text);
    setInvalid(!valid);
    if (valid && text !== value) onChange(text);
  }
  return <label className="appearance-color"><span>{label}</span><span className="color-editor">
    <span className="color-swatch" style={{ background: value }}>
      <input type="color" value={pickerColor} onChange={e => onChange(e.target.value)} aria-label={label + '拾色器'} />
    </span>
    <input value={text} aria-label={label} aria-invalid={invalid} spellCheck={false} onChange={e => { setText(e.target.value); setInvalid(false); }} onBlur={commit} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); commit(); } }} />
  </span>{invalid ? <small className="appearance-field-error">颜色格式无效</small> : null}</label>;
}
function CustomControl({ control, value, onChange }: { control: ThemeControl; value: string | number | boolean; onChange: (value: string | number | boolean) => void }) {
  if (control.type === 'color') return <ColorInput label={control.label} value={String(value)} onChange={onChange} />;
  if (control.type === 'toggle') return <Row label={control.label}><input type="checkbox" checked={Boolean(value)} onChange={e => onChange(e.target.checked)} /></Row>;
  if (control.type === 'select') return <Row label={control.label}><select value={String(value)} onChange={e => onChange(e.target.value)}>{control.options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select></Row>;
  return <Row label={control.label}><span className="range-editor"><input aria-label={control.label} type="range" min={control.min} max={control.max} step={control.step} value={Number(value)} onChange={e => onChange(Number(e.target.value))} /><output>{Number(Number(value).toFixed(2))}{control.unit}</output></span></Row>;
}
export function AppearancePanel() {
  const { snapshot, saving, error } = useAppearance();
  const p = snapshot.preferences;
  const theme = snapshot.themes.find(t => t.id === p.themeId) ?? snapshot.themes[0];
  const custom = p.themes[theme.id] ?? {};
  const { colors, effects } = resolveAppearance(p, theme);
  const [css, setCss] = useState(custom.css ?? '');
  const [cssError, setCssError] = useState('');
  const [cssSaving, setCssSaving] = useState(false);
  useEffect(() => { setCss(custom.css ?? ''); setCssError(''); }, [theme.id, custom.css]);
  const colorKeys = [ ['accent', '强调色'], ['accent-2', '流动色 Ⅱ'], ['accent-3', '流动色 Ⅲ'], ['canvas', '工作区'], ['panel', '面板'], ['ink', '界面文字'], ['paper', '电子书纸张'], ['reader-ink', '电子书文字'] ] as const;
  const updateEffect = (update: Partial<typeof effects>) => { void customizeTheme({ effects: { ...custom.effects, ...update } }); };
  const uiFonts = [{ value: UI_FONT, name: '系统字体' }, { value: '"Noto Sans CJK SC", "PingFang SC", sans-serif', name: '思源黑体 / 苹方' }, { value: '"SF Mono", "Cascadia Code", monospace', name: '等宽字体' }];
  const readerFonts = [{ value: READER_FONT, name: '衬线 / 宋体' }, { value: UI_FONT, name: '系统无衬线' }, { value: '"Noto Serif CJK SC", "Songti SC", serif', name: '思源宋体' }];
  return <div className="appearance-panel" role="tabpanel" id="settings-appearance" aria-labelledby="settings-tab-appearance">
    <div className="appearance-theme-header"><span>{theme.name}<small>{theme.description ?? theme.author ?? '本地主题'}</small></span><span className="appearance-save-status" role="status">{saving ? '保存中…' : error ? '保存失败' : '已保存'}</span></div>
    <div className="theme-gallery" aria-label="主题">
      {snapshot.themes.map(t => {
        const c = resolveAppearance(p, t).colors;
        return <button type="button" className="theme-choice" key={t.id} aria-pressed={t.id === p.themeId} onClick={() => void updateAppearance({ themeId: t.id }, true)} style={{ '--preview-canvas': c.canvas, '--preview-panel': c.panel, '--preview-sidebar': c.sidebar, '--preview-ink': c.ink, '--preview-accent': c.accent } as CSSProperties} title={t.description ?? t.name}>
          <span className="theme-miniature" aria-hidden="true"><span className="theme-mini-sidebar"><i /><i /><i /></span><span className="theme-mini-page"><i /><i /><i /></span><span className="theme-mini-accent" /></span>
          <span className="theme-choice-label">{t.name}{t.id === p.themeId ? <Icon name="check" size={13} /> : t.source === 'local' ? <small>自定</small> : null}</span>
        </button>;
      })}
    </div>
    <div className="theme-file-actions"><button type="button" onClick={() => void appearanceAction('importTheme')}>导入主题</button><button type="button" onClick={() => void appearanceAction('createTheme')}>新建主题</button><button type="button" onClick={() => void appearanceAction('openThemeDirectory')} title={snapshot.directory}>主题文件夹</button><button type="button" onClick={() => void appearanceAction('refreshThemes')} title="重新加载主题" aria-label="重新加载主题"><Icon name="refresh" size={14} /></button></div>
    {error ? <p className="appearance-error" role="alert">{error}</p> : null}
    {snapshot.issues.length ? <details className="theme-issues"><summary>{snapshot.issues.length} 项主题文件问题</summary>{snapshot.issues.map((issue, i) => <p key={i}>{issue}</p>)}</details> : null}
    <details className="appearance-section" open>
      <summary>颜色与效果</summary>
      <div className="appearance-colors">{colorKeys.map(([key, label]) => <ColorInput key={key} label={label} value={colors[key]} onChange={value => void customizeTheme({ colors: { ...custom.colors, [key]: value } })} />)}</div>
      <Row label="表面"><select value={effects.surface} onChange={e => updateEffect({ surface: e.target.value as typeof effects.surface })}><option value="plain">纯色</option><option value="glass">磨砂玻璃</option><option value="neon">荧光描边</option></select></Row>
      <Row label="背景"><select value={effects.canvas} onChange={e => updateEffect({ canvas: e.target.value as typeof effects.canvas })}><option value="plain">纯色</option><option value="grid">细网格</option><option value="aurora">极光</option></select></Row>
      <Row label="强调色"><select value={effects.accentFlow} onChange={e => updateEffect({ accentFlow: e.target.value as typeof effects.accentFlow })}><option value="static">静态</option><option value="spectrum">三色流动</option></select></Row>
      <Row label="效果强度"><span className="range-editor"><input aria-label="效果强度" type="range" min="0" max="1" step="0.05" value={effects.intensity} onChange={e => updateEffect({ intensity: Number(e.target.value) })} /><output>{Math.round(effects.intensity * 100)}%</output></span></Row>
      {effects.canvas === 'aurora' || effects.accentFlow === 'spectrum' ? <>
        <Row label="流动周期"><span className="range-editor"><input aria-label="流动周期" type="range" min="12" max="120" step="2" value={effects.speed} onChange={e => updateEffect({ speed: Number(e.target.value) })} /><output>{effects.speed}s</output></span></Row>
        <Row label="动态效果" detail="跟随系统的减少动态效果设置"><select value={effects.motion} onChange={e => updateEffect({ motion: e.target.value as typeof effects.motion })}><option value="system">跟随系统</option><option value="off">关闭</option></select></Row>
      </> : null}
    </details>
    <details className="appearance-section">
      <summary>字体与阅读</summary>
      <Row label="界面字体"><select value={p.uiFont} onChange={e => void updateAppearance({ uiFont: e.target.value })}>{uiFonts.map(f => <option key={f.value} value={f.value}>{f.name}</option>)}{!uiFonts.some(f => f.value === p.uiFont) ? <option value={p.uiFont}>{p.uiFont}</option> : null}</select></Row>
      <Row label="界面字号"><span className="range-editor"><input aria-label="界面字号" type="range" min="11" max="18" step="0.5" value={p.uiSize} onChange={e => void updateAppearance({ uiSize: Number(e.target.value) })} /><output>{p.uiSize}px</output></span></Row>
      <Row label="阅读字体"><select value={p.readerFont} onChange={e => void updateAppearance({ readerFont: e.target.value })}>{readerFonts.map(f => <option key={f.value} value={f.value}>{f.name}</option>)}{!readerFonts.some(f => f.value === p.readerFont) ? <option value={p.readerFont}>{p.readerFont}</option> : null}</select></Row>
      <Row label="阅读字号"><span className="range-editor"><input aria-label="阅读字号" type="range" min="14" max="28" step="1" value={p.readerSize} onChange={e => void updateAppearance({ readerSize: Number(e.target.value) })} /><output>{p.readerSize}px</output></span></Row>
      <Row label="阅读行距"><span className="range-editor"><input aria-label="阅读行距" type="range" min="1.3" max="2.4" step="0.02" value={p.readerLineHeight} onChange={e => void updateAppearance({ readerLineHeight: Number(e.target.value) })} /><output>{p.readerLineHeight.toFixed(2)}</output></span></Row>
      <Row label="PDF 纸张"><select value={p.pdfTone} onChange={e => void updateAppearance({ pdfTone: e.target.value as typeof p.pdfTone })}><option value="original">保留原色</option><option value="theme">跟随主题</option><option value="warm">暖纸</option><option value="night">夜间反色</option></select></Row>
      <Row label="界面圆角"><span className="range-editor"><input aria-label="界面圆角" type="range" min="0" max="24" value={p.radius} onChange={e => void updateAppearance({ radius: Number(e.target.value) })} /><output>{p.radius}px</output></span></Row>
    </details>
    {theme.controls?.length ? <details className="appearance-section" open><summary>主题选项</summary>{theme.controls.map(c => <CustomControl key={c.id} control={c} value={custom.controls?.[c.id] ?? c.default} onChange={value => void customizeTheme({ controls: { ...custom.controls, [c.id]: value } })} />)}</details> : null}
    <details className="appearance-section appearance-advanced"><summary>自定义 CSS</summary>
      <textarea spellCheck={false} aria-label="自定义 CSS" value={css} placeholder={':root {\n  --accent: #d4ff56;\n}\n\n/* 或为任意界面元素添加样式 */'} onChange={e => { setCss(e.target.value); setCssError(''); }} />
      <div className="appearance-css-actions"><small>保存在当前主题下</small><button type="button" disabled={cssSaving || css === (custom.css ?? '')} onClick={async () => { setCssSaving(true); try { await saveThemeCss(css); } catch (e) { setCssError(appearanceError(e)); } finally { setCssSaving(false); } }}>{cssSaving ? '应用中…' : '应用 CSS'}</button></div>
      {cssError ? <p className="appearance-error" role="alert">{cssError}</p> : null}
    </details>
    <div className="appearance-reset"><button type="button" onClick={() => void resetCurrentTheme()}>重置当前主题</button><button type="button" onClick={() => void appearanceAction('resetAppearance')}>恢复默认外观</button></div>
    <p className="appearance-recovery">恢复快捷键 <kbd>{navigator.platform.startsWith('Mac') ? '⌘' : 'Ctrl'} Alt Shift T</kbd></p>
  </div>;
}
