import { useEffect, useRef } from 'react';
import { useWorkbench } from '../react';
import { DisposableScope } from '../../platform/lifecycle/scope';
import type { CommandContext, CommandDefinition } from '../../platform/commands/contracts';
import { beginThemePreview, getAppearanceSnapshot } from '../../renderer/appearance/store';

type Actions = {
  context: CommandContext; openDocument(): Promise<void>; openRecentDocument(id: string): Promise<void>;
  recentDocuments: { id: string; name: string }[];
  focus(enabled: boolean): Promise<void>; focusEnabled: boolean; openAI(): Promise<void>;
  toggleSplit(): void; jump(page: number): void; screenshot(): void; recognize(): Promise<unknown>; zoom(direction: -1 | 1): void;
};
export function useWorkspaceCommands(actions: Actions) {
  const workbench = useWorkbench(), latest = useRef(actions); latest.current = actions;
  useEffect(() => {
    const scope = new DisposableScope();
    scope.add(workbench.commands.bindContext(() => latest.current.context));
    function register(id: string, zh: string, en: string, aliases: string[], handler: () => unknown, enablement?: CommandDefinition['enablement'], shortcut?: string) {
      scope.add(workbench.commands.register({ id, titles: { 'zh-CN': zh, en }, aliases, owner: '书钉', enablement, shortcut }, handler));
    }
    register('document.open', '打开书籍', 'Open Book', ['open', 'file', '打开', '文件'], () => latest.current.openDocument());
    register('document.recent', '打开最近阅读', 'Open Recent Book', ['recent', 'history', '最近'], async () => {
      const item = await workbench.pick({ title: '最近阅读', items: latest.current.recentDocuments.map(book => ({ id: book.id, title: book.name })) });
      if (item && typeof item !== 'string') await latest.current.openRecentDocument(item.id);
    });
    register('workbench.settings.open', '打开设置', 'Open Settings', ['settings', 'preferences', 'prefs', '设置', '偏好'], () => workbench.openSettings());
    register('workbench.extensions.open', '管理插件', 'Manage Plugins', ['plugins', 'extensions', '插件', '扩展'], () => workbench.openSettings('extensions'));
    register('workbench.extensions.install', '安装本地插件', 'Install Local Plugin', ['install plugin', 'install extension', '安装插件'], () => window.shuding.installPlugin());
    register('workbench.extensions.directory', '打开插件目录', 'Open Plugins Folder', ['plugins folder', 'extensions directory', '插件目录'], () => window.shuding.openPluginDirectory());
    register('workbench.extensions.reload', '重新加载插件', 'Reload Plugin', ['reload plugin', 'reload extension', '重载插件'], async () => {
      const plugins = await window.shuding.listPlugins();
      const item = await workbench.pick({ title: '重新加载插件', items: plugins.map(plugin => ({ id: plugin.id, title: plugin.name, description: plugin.id })) });
      if (item && typeof item !== 'string') await window.shuding.reloadPlugin(item.id);
    });
    register('workbench.notes.open', '打开笔记', 'Open Notes', ['notes', 'note', '笔记'], () => workbench.openPanel('note'));
    register('workbench.annotations.open', '打开标注', 'Open Annotations', ['highlights', '标注', '高亮'], () => workbench.openPanel('annotations'));
    register('workbench.reading-index.open', '打开阅读索引', 'Open Reading Index', ['index', 'links', 'bookmarks', '索引', '返回位置'], () => workbench.openPanel('reading-index'), 'document');
    register('workbench.ai.open', '打开 AI 对话', 'Open AI Chat', ['assistant', 'chat', 'ai', '问答'], () => latest.current.openAI(), 'pdf');
    register('workbench.panel.close', '关闭工作面板', 'Close Panel', ['close panel', '关闭面板'], () => workbench.hidePanel());
    register('reader.focus.enter', '进入专注模式', 'Enter Focus Mode', ['focus', '专注', 'fcs'], () => latest.current.focus(true), 'document');
    register('reader.focus.exit', '退出专注模式', 'Exit Focus Mode', ['exit focus', '退出专注'], () => latest.current.focus(false), 'document');
    register('reader.focus.toggle', '切换专注模式', 'Toggle Focus Mode', ['toggle focus', '专注切换'], () => latest.current.focus(!latest.current.focusEnabled), 'document', 'Ctrl ⇧ Enter');
    register('reader.split.toggle', '切换分屏', 'Toggle Split View', ['split', '分屏'], () => latest.current.toggleSplit(), 'pdf', 'Ctrl ⇧ P');
    register('reader.page.go', '跳转到页码', 'Go to Page', ['page', 'goto', '跳页', '页码'], async () => {
      const context = latest.current.context;
      const value = await workbench.pick({ title: '跳转到页码', value: String((context.pageIndex ?? 0) + 1), placeholder: '1 – ' + context.pageCount, validate: value => /^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= (context.pageCount ?? 0) ? '' : '输入有效页码' });
      if (typeof value !== 'string') return;
      if (latest.current.context.sessionId !== context.sessionId) throw new Error('书籍已切换，请重新跳转');
      latest.current.jump(Number(value));
    }, 'pdf');
    register('reader.screenshot', '截取书页', 'Capture Screenshot', ['screenshot', 'capture', '截图'], () => latest.current.screenshot(), 'pdf', 'Ctrl ⇧ F');
    register('reader.ocr', '识别本页文字', 'Recognize Page Text', ['ocr', 'scan', '扫描', '文字识别'], () => latest.current.recognize(), 'pdf');
    register('reader.knowledge.prepare', '准备本书内容', 'Prepare Book Content', ['ocr book', 'prepare book', '全书识别', '全文索引', 'rag'], () => window.shuding.prepareBookKnowledge(latest.current.context.bookId!), 'document');
    register('reader.knowledge.pause', '暂停本书内容准备', 'Pause Book Preparation', ['pause ocr', 'pause indexing', '暂停识别'], () => window.shuding.pauseBookKnowledge(latest.current.context.bookId!), 'document');
    register('reader.zoom.in', '放大', 'Zoom In', ['zoom in', '放大'], () => latest.current.zoom(1), 'document');
    register('reader.zoom.out', '缩小', 'Zoom Out', ['zoom out', '缩小'], () => latest.current.zoom(-1), 'document');
    register('appearance.theme.select', '切换主题', 'Select Color Theme', ['theme', 'appearance', '主题', '外观'], async () => {
      const preview = await beginThemePreview();
      try {
        const item = await workbench.pick({ title: '切换主题', items: getAppearanceSnapshot().themes.map(theme => ({ id: theme.id, title: theme.name, description: theme.id })), preview: item => preview.preview(item.id) });
        if (item && typeof item !== 'string') await preview.commit(item.id);
      } finally { preview.dispose(); }
    });
    return () => scope.dispose();
  }, [workbench]);
}
