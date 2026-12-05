import { CoverageEngine, population } from './engine.js';

/** @param {import('../../packages/plugin-api').PluginContext} ctx */
export async function activate(ctx) {
  const id = ctx.manifest.id, engine = new CoverageEngine();
  let session = null, record = null, units = [], savedAt = 0, dirty = false, disposed = false, queue = Promise.resolve(), mapOpen = false;
  let preferences = { markers: true, achievements: true };
  await ctx.settings.register({ id: 'preferences', title: '阅读进度', fields: [
    { id: 'markers', type: 'boolean', title: '显示逐页标记', default: true },
    { id: 'achievements', type: 'boolean', title: '读完时展示成就', default: true }
  ] }, values => { preferences = values; if (session) render(); });
  const command = name => id + '.' + name;
  const key = value => 'book:' + value.bookId + ':' + value.strategy;
  const count = value => Object.values(value?.pages ?? {}).filter(page => page.readAt).length;
  const complete = value => !!value && value.total > 0 && count(value) === value.total;
  const summaries = await ctx.storage.get('summaries') ?? {};
  function library(bookId, summary) { ctx.ui.set({ id: 'library-' + bookId, slot: 'library.book.meta', bookId, title: '阅读进度', label: `${summary.read} / ${summary.total} 已读`, value: summary.total ? summary.read / summary.total : 0 }); }
  for (const [bookId, summary] of Object.entries(summaries).slice(-100)) library(bookId, summary);
  function achievement() {
    if (!complete(record)) { ctx.ui.notify('读完后，成就会在这里出现'); return; }
    ctx.ui.set({ id: 'achievement', slot: 'modal', bookId: session.bookId, title: '读完了，真好。', achievement: true, nodes: [{ type: 'text', text: session.title, size: 'title' }, { type: 'text', text: `${record.total} 个阅读单元，每一处都有你的足迹。`, tone: 'muted' }, { type: 'text', text: record.completedAt?.slice(0, 10) ?? '', tone: 'muted' }] });
  }
  function map() {
    if (!session || !record) return;
    ctx.ui.set({ id: 'map', slot: 'panel', title: '阅读地图', bookId: session.bookId, nodes: [
      { type: 'text', text: session.title, size: 'title' },
      { type: 'progress', value: record.total ? count(record) / record.total : 0, label: `${count(record)} / ${record.total} 已读 · ${Math.round(record.total ? count(record) / record.total * 100 : 0)}%` },
      { type: 'actions', actions: [{ label: '继续未读', command: command('nextUnread'), primary: true }, { label: '读完成就', command: command('achievement') }] },
      { type: 'grid', items: units.map(unit => ({ label: unit.label, state: record.pages[unit.index]?.readAt ? 'read' : (record.pages[unit.index]?.ms ?? 0) > 0 ? 'partial' : 'unread', command: command('navigate'), args: { sessionId: session.sessionId, unit: unit.index } })) },
      { type: 'text', text: '已读 · 阅读中 · 未读', tone: 'muted' },
      { type: 'actions', actions: [{ label: '将当前位置重置为未读', command: command('resetCurrent') }] }
    ] });
  }
  function render(event) {
    if (!session || !record) return;
    const read = count(record), total = record.total;
    ctx.ui.set({ id: 'footer', slot: 'reader.footer', bookId: session.bookId, title: '阅读地图', command: command('openMap'), label: `${read} / ${total} 已读 · ${Math.round(total ? read / total * 100 : 0)}%`, value: total ? read / total : 0 });
    library(session.bookId, { read, total });
    for (let index = Math.max(0, session.currentUnit - 4); index < Math.min(total, session.currentUnit + 5); index++) {
      if (!preferences.markers) { ctx.ui.remove('unit-' + index); continue; }
      const page = record.pages[index];
      ctx.ui.set({ id: 'unit-' + index, slot: 'reader.page.corner', bookId: session.bookId, unit: index, title: page?.readAt ? '已读' : '未读', label: page?.readAt ? '✓ 已读' : '未读' });
    }
    if (mapOpen) map();
  }
  async function persist() {
    if (!session || !record || !dirty || disposed) return;
    const snapshot = record, captured = session;
    record = await ctx.storage.update(key(captured), current => {
      if (!current || current.total !== snapshot.total || current.strategy !== snapshot.strategy) current = { ...snapshot, pages: {} };
      const pages = { ...current.pages };
      for (const [index, incoming] of Object.entries(snapshot.pages)) {
        const old = pages[index];
        pages[index] = old?.readAt ? old : incoming.readAt || !old || old.basis !== incoming.basis ? incoming : { ...incoming, ms: Math.max(old.ms, incoming.ms), mask: (old.mask | incoming.mask) >>> 0 };
      }
      const merged = { ...current, ...snapshot, pages, celebratedAt: current.celebratedAt ?? snapshot.celebratedAt, completedAt: current.completedAt ?? snapshot.completedAt };
      if (complete(merged) && !merged.completedAt) merged.completedAt = new Date().toISOString();
      return merged;
    });
    dirty = false; savedAt = Date.now();
    const summary = { read: count(record), total: record.total };
    await ctx.storage.update('summaries', current => ({ ...(current ?? {}), [captured.bookId]: summary }));
    if (complete(record) && !record.celebratedAt) {
      const claim = Date.now() + ':' + Math.random();
      record = await ctx.storage.update(key(captured), current => current.celebratedAt ? current : { ...current, celebratedAt: claim });
      if (record.celebratedAt === claim && preferences.achievements) achievement();
    }
  }
  function enqueue(task) { const result = queue.then(() => { if (!disposed) return task(); }); queue = result.catch(error => ctx.ui.notify(String(error?.message ?? error))); return result; }
  async function switchSession(next) {
    if (session?.sessionId === next?.sessionId) return;
    await persist(); engine.reset();
    for (let index = Math.max(0, (session?.currentUnit ?? 0) - 4); index < Math.min(record?.total ?? 0, (session?.currentUnit ?? 0) + 5); index++) ctx.ui.remove('unit-' + index);
    ctx.ui.remove('footer'); ctx.ui.remove('map'); ctx.ui.remove('achievement'); mapOpen = false;
    session = next; record = null; units = []; dirty = false;
    if (!next) return;
    const structure = await ctx.reader.getStructure();
    if (!structure || structure.session.sessionId !== next.sessionId) { session = null; return; }
    session = structure.session; units = structure.units;
    const saved = await ctx.storage.get(key(session));
    record = saved?.version === 1 && saved.total === units.length ? saved : { version: 1, title: session.title, strategy: session.strategy, total: units.length, pages: {} };
    render();
  }
  function register(name, zh, en, aliases, handler) { ctx.commands.register({ id: command(name), titles: { 'zh-CN': zh, en }, aliases, enablement: 'document' }, (args, invocation) => enqueue(async () => { if (invocation?.sessionId && (await ctx.reader.getSession())?.sessionId !== invocation.sessionId) throw new Error('书籍已切换，请重新选择命令'); return handler(args); })); }
  async function prepare() { await switchSession(await ctx.reader.getSession()); if (!session || !record) throw new Error('先打开一本书'); }
  register('openMap', '阅读进度：打开阅读地图', 'Reading Progress: Open Reading Map', ['progress', 'reading map', '进度', '阅读地图'], async () => { await prepare(); mapOpen = true; map(); await ctx.ui.openPanel('map'); });
  register('nextUnread', '阅读进度：跳转未读', 'Reading Progress: Go to First Unread', ['unread', '未读'], async () => { await prepare(); const unit = units.find(unit => !record.pages[unit.index]?.readAt); if (unit) await ctx.reader.navigate({ sessionId: session.sessionId, unit: unit.index }); else achievement(); });
  register('navigate', '阅读进度：跳转单元', 'Reading Progress: Navigate to Unit', ['unit'], async target => { await prepare(); await ctx.reader.navigate(target); });
  register('achievement', '阅读进度：查看读完成就', 'Reading Progress: Show Achievement', ['achievement', '成就'], async () => { await prepare(); achievement(); });
  register('resetCurrent', '阅读进度：重置当前位置', 'Reading Progress: Reset Current Unit', ['reset read', '重置已读'], async () => {
    await prepare(); const index = session.currentUnit;
    record = await ctx.storage.update(key(session), current => { const pages = { ...(current?.pages ?? {}) }; delete pages[index]; return { ...record, pages, completedAt: null }; });
    engine.reset(); dirty = true; await persist(); render();
  });
  ctx.reader.observe(event => { void enqueue(async () => {
    await switchSession(event.session);
    if (!session || !record || !event.session || event.session.sessionId !== session.sessionId) return;
    const prior = session.currentUnit; session = { ...event.session, unitCount: record.total };
    if (prior !== session.currentUnit) for (let index = Math.max(0, prior - 4); index < Math.min(record.total, prior + 5); index++) ctx.ui.remove('unit-' + index);
    const result = engine.sample({ ...event, session }, record.pages);
    if (result.changed) { record = { ...record, pages: result.pages }; dirty = true; }
    if (dirty && (result.newlyRead.length || Date.now() - savedAt >= 5000)) await persist();
    render(event);
  }); });
  ctx.onDispose(() => { disposed = true; engine.reset(); });
}
