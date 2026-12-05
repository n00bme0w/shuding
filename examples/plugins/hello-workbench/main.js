// @ts-check
/** @param {import('../../../packages/plugin-api').PluginContext} ctx */
export async function activate(ctx) {
  const id = ctx.manifest.id;
  const launches = await ctx.storage.update('launches', previous => typeof previous === 'number' ? previous + 1 : 1);
  let greeting = '你好，书钉';

  function render() {
    ctx.ui.set({
      id: 'welcome', slot: 'panel', title: 'Hello Workbench',
      nodes: [
        { type: 'text', text: greeting, size: 'title' },
        { type: 'text', text: `插件已启动 ${launches} 次。`, tone: 'muted' },
        { type: 'actions', actions: [
          { label: '打个招呼', command: id + '.greet', primary: true },
          { label: '插件设置', command: id + '.settings' }
        ] }
      ]
    });
  }

  await ctx.settings.register({
    id: 'general', title: 'Hello Workbench',
    fields: [{ id: 'greeting', type: 'string', title: '问候语', default: greeting }]
  }, values => { greeting = String(values.greeting); render(); });

  ctx.commands.register({
    id: id + '.open', titles: { 'zh-CN': '示例：打开欢迎面板', en: 'Example: Open Welcome Panel' },
    aliases: ['hello', 'welcome', '示例', '欢迎']
  }, () => ctx.ui.openPanel('welcome'));
  ctx.commands.register({
    id: id + '.greet', titles: { 'zh-CN': '示例：打个招呼', en: 'Example: Say Hello' }, aliases: ['greet', '问好']
  }, () => ctx.ui.notify(greeting));
  ctx.commands.register({
    id: id + '.settings', titles: { 'zh-CN': '示例：打开设置', en: 'Example: Open Settings' }, aliases: ['hello settings']
  }, () => ctx.ui.openSettings('general'));
}
