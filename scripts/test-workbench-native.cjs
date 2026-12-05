// Production Electron / preload / renderer / sandbox worker integration.
const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'shuding-workbench-native-'));
app.setPath('userData', temporary);
app.commandLine.appendSwitch('no-sandbox');
app.commandLine.appendSwitch('disable-gpu');
app.commandLine.appendSwitch('disable-dev-shm-usage');
if (process.platform === 'linux') app.commandLine.appendSwitch('ozone-platform', 'x11');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(read, label, duration = 15000) { const deadline = Date.now() + duration; while (Date.now() < deadline) { if (await read()) return; await wait(100); } throw new Error('Timed out: ' + label); }
const pluginId = 'org.shuding.reading-progress';
const probeId = 'org.test.probe';
let probeCleanups = 0;
ipcMain.on('extensions:runtime', (_event, message) => { if (message?.type === 'cleanup-probe') probeCleanups++; });
const probeDirectory = path.join(temporary, 'extensions', 'installed', probeId);
fs.mkdirSync(probeDirectory, { recursive: true });
fs.writeFileSync(path.join(probeDirectory, 'manifest.json'), JSON.stringify({ apiVersion: 1, id: probeId, name: 'API Probe', version: '1.0.0', main: 'main.js', capabilities: ['commands', 'storage', 'ui'] }));
fs.writeFileSync(path.join(probeDirectory, 'main.js'), `export async function activate(ctx) {
  ctx.onDispose(() => postMessage({type:'cleanup-probe'}));
  let blocked = false, denied = false;
  try { await fetch('http://127.0.0.1:9/forbidden'); } catch { blocked = true; }
  try { await ctx.reader.getSession(); } catch { denied = true; }
  await ctx.storage.set('probe', {node:typeof process, require:typeof require, window:typeof window, blocked, denied});
  ctx.commands.register({id:'${probeId}.inspect', titles:{'zh-CN':'检查插件边界',en:'Inspect Plugin Boundary'}}, () => ctx.storage.get('probe'));
}`);
const inspectorId = 'org.test.reader';
const inspectorDirectory = path.join(temporary, 'extensions', 'installed', inspectorId);
fs.mkdirSync(inspectorDirectory, { recursive: true });
fs.writeFileSync(path.join(inspectorDirectory, 'manifest.json'), JSON.stringify({apiVersion:1,id:inspectorId,name:'Reader API Probe',version:'1.0.0',main:'main.js',capabilities:['commands','reader.observe']}));
fs.writeFileSync(path.join(inspectorDirectory, 'main.js'), `export async function activate(ctx) { let latest; ctx.reader.observe(value=>{latest=value;}); for(const name of ['session','structure','observation']) ctx.commands.register({id:'${inspectorId}.'+name,titles:{'zh-CN':'Reader '+name,en:'Reader '+name}},()=>name==='session'?ctx.reader.getSession():name==='structure'?ctx.reader.getStructure():latest); }`);
function pdf() {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R 6 0 R] /Count 2 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 420 560] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  const stream = text => { const content = 'BT /F1 16 Tf 40 490 Td (' + text + ') Tj ET'; return '<< /Length ' + Buffer.byteLength(content) + ' >>\nstream\n' + content + '\nendstream'; };
  objects.push(stream('Reading the first page.'), '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 420 560] /Resources << /Font << /F1 4 0 R >> >> /Contents 7 0 R >>', stream('Reading the final page.'));
  let data = '%PDF-1.4\n'; const offsets = [0]; for (const [i, item] of objects.entries()) { offsets.push(Buffer.byteLength(data)); data += (i + 1) + ' 0 obj\n' + item + '\nendobj\n'; }
  const xref = Buffer.byteLength(data); data += 'xref\n0 8\n0000000000 65535 f \n' + offsets.slice(1).map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('') + 'trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF'; return data;
}
const fixture = path.join(temporary, 'Reading.pdf'); fs.writeFileSync(fixture, pdf());
let selectedPath = fixture;
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selectedPath] });
const openedDirectories = [];
shell.openPath = async directory => { openedDirectories.push(directory); return ''; };

(async () => {
  let code = 0;
  try {
    await import(pathToFileURL(path.resolve('out/main/index.js')));
    await app.whenReady();
    await waitFor(() => BrowserWindow.getAllWindows().some(w => w.isVisible()), 'workbench window');
    const win = BrowserWindow.getAllWindows().find(w => w.isVisible());
    win.setContentSize(1360, 960); win.focus();
    const evaluate = source => win.webContents.executeJavaScript(source, true);
    const ready = source => waitFor(() => evaluate(source).catch(() => false), source);
    const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
    const setValue = (selector, value) => evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    const key = (keyCode, modifiers = []) => { win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers }); win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers }); };
    const capture = async file => { await wait(280); await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))'); fs.writeFileSync(file, (await win.webContents.capturePage()).toPNG()); };
    await ready(`!!document.querySelector('.shell') && !!window.shuding?.listPlugins`);
    await ready(`document.querySelector('.sidebar-command-button') !== null`);
    assert.equal((await evaluate('window.shuding.listPlugins()')).find(p => p.id === pluginId)?.enabled, false);
    assert.equal(await evaluate(`document.querySelector('[data-extension-slot]') === null`), true);
    key('I', ['control']); await ready(`!!document.querySelector('.command-palette')`);
    for (const query of ['settings', 'prefs', '设置']) { await setValue('.command-palette input', query); await ready(`document.querySelector('.command-option strong')?.textContent === '打开设置'`); }
    await capture('/tmp/shuding-command-palette.png');
    assert.equal(await evaluate(`document.querySelector('.command-palette input').value`), '设置');
    // Composition Enter must not execute.
    await evaluate(`document.querySelector('.command-palette input').dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));`);
    key('Enter'); await wait(150); assert.equal(await evaluate(`!!document.querySelector('.command-palette')`), true);
    await evaluate(`document.querySelector('.command-palette input').dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));`);
    key('Escape'); await ready(`!document.querySelector('.command-palette')`);
    async function runCommand(query) { key('I',['control']); await ready(`!!document.querySelector('.command-palette')`); await setValue('.command-palette input',query); await ready(`document.querySelector('.command-option') !== null`); key('Enter'); }
    await runCommand('theme'); await ready(`document.querySelector('.command-step')?.textContent.includes('切换主题')`);
    const originalTheme=(await evaluate('window.shuding.getAppearance()')).preferences.themeId;
    key('ArrowDown'); await wait(100); assert.equal((await evaluate('window.shuding.getAppearance()')).preferences.themeId,originalTheme,'preview never saves');
    key('Escape'); await ready(`document.documentElement.dataset.theme===${JSON.stringify(originalTheme)}`);
    await runCommand('notes'); await ready(`document.querySelector('.drawer-header h2')?.textContent==='笔记'`);
    await runCommand('notes'); await ready(`document.querySelector('.drawer-header h2')?.textContent==='笔记'`);
    key('Escape');
    // Production plugin runtime, capability checks and public SDK.
    await evaluate(`window.shuding.setPluginEnabled('${probeId}',true)`);
    await waitFor(async () => (await evaluate('window.shuding.listPlugins()')).find(p => p.id === probeId)?.status === 'running', 'probe runtime');
    const runtimes = BrowserWindow.getAllWindows().filter(w => w.webContents.getURL().endsWith('/_host.html')); assert.equal(runtimes.length, 1);
    assert.equal(await runtimes[0].webContents.executeJavaScript('typeof window.shuding'), 'undefined');
    key('I', ['control']); await ready(`!!document.querySelector('.command-palette')`);
    await setValue('.command-palette input', 'Inspect Plugin Boundary');
    await ready(`document.querySelector('.command-option strong')?.textContent === '检查插件边界'`);
    // Invoke through the same trusted route used by CommandService, not eval inside the Worker.
    const runtimeId = await evaluate(`new Promise(resolve=>{const off=window.shuding.subscribeExtensions(e=>{if(e.type==='request'&&e.request.pluginId==='${probeId}'){off();resolve(e.request.runtimeId);}});window.shuding.reloadPlugin('${probeId}');})`);
    await waitFor(async () => (await evaluate('window.shuding.listPlugins()')).find(p => p.id === probeId)?.status === 'running', 'reloaded probe');
    assert.deepEqual(await evaluate(`window.shuding.invokeExtensionCommand('${runtimeId}','${probeId}.inspect',null)`), { node: 'undefined', require: 'undefined', window: 'undefined', blocked: true, denied: true });
    await assert.rejects(evaluate(`window.shuding.invokeExtensionCommand('${runtimeId}','document.open',null)`), /不可用/);
    key('Escape');
    await evaluate(`window.shuding.setPluginEnabled('${probeId}',false)`);
    assert.equal(probeCleanups, 2, 'reload and disable each deliver onDispose before forced cleanup');
    await ready(`!Array.from(document.querySelectorAll('.command-option')).some(e=>e.textContent.includes('检查插件边界'))`);
    // Install and run the shipped authoring example through the public UI path.
    selectedPath = path.resolve('examples/plugins/hello-workbench');
    const helloId = await evaluate('window.shuding.installPlugin()'); assert.equal(helloId, 'org.example.hello-workbench');
    selectedPath = fixture;
    assert.equal((await evaluate('window.shuding.listPlugins()')).find(p => p.id === helloId).enabled, false);
    await evaluate(`window.shuding.setPluginEnabled('${helloId}',true)`);
    await waitFor(async () => (await evaluate('window.shuding.listPlugins()')).find(p => p.id === helloId)?.status === 'running', 'installed SDK example');
    await runCommand('hello'); await ready(`document.querySelector('.extension-panel')?.textContent.includes('你好，书钉')`);
    await evaluate(`window.shuding.openPluginDirectory('${helloId}')`);
    assert.equal(openedDirectories.at(-1), path.join(temporary, 'extensions', 'installed', helloId));
    await evaluate(`window.shuding.removePlugin('${helloId}')`); await ready(`!document.querySelector('.extension-panel')`);
    assert.equal(fs.existsSync(path.join(temporary, 'extensions', 'installed', helloId)), false);
    assert.equal(fs.existsSync(path.join(temporary, 'extensions', 'data', helloId)), true, 'removing code preserves private data');
    await click('.library-open-button'); await ready(`document.querySelector('.page-frame[data-rendered="true"]') !== null`);
    await evaluate(`window.shuding.setPluginEnabled('${pluginId}',true)`);
    await waitFor(async () => { const plugins = await evaluate('window.shuding.listPlugins()'); const plugin = plugins.find(p => p.id === pluginId); if (plugin?.error) throw new Error(plugin.error); return plugin?.status === 'running'; }, 'reading progress runtime');
    await ready(`!!document.querySelector('[data-extension-slot="reader.footer"]')`);
    await runCommand('settings'); await ready(`!!document.querySelector('.settings-modal')`);
    await evaluate(`document.getElementById('settings-tab-extensions').click()`);
    await capture('/tmp/shuding-plugins-settings.png');
    win.setContentSize(640, 800); await wait(200);
    assert.equal(await evaluate(`(()=>{const element=document.querySelector('.extension-settings');return element.scrollWidth<=element.clientWidth+1;})()`), true, 'plugin settings fit a narrow window');
    await capture('/tmp/shuding-plugins-settings-narrow.png');
    win.setContentSize(1360, 960);
    await evaluate(`document.getElementById('settings-tab-${pluginId}.preferences').click()`);
    await ready(`!!document.querySelector('input[aria-label="显示逐页标记"]')`);
    await click('input[aria-label="显示逐页标记"]'); await wait(200);
    assert.equal(await evaluate(`document.querySelector('input[aria-label="显示逐页标记"]').checked`),false);
    await click('.settings-modal .drawer-close');
    await ready(`!document.querySelector('[data-extension-slot="reader.page.corner"]')`);
    await runCommand('settings'); await ready(`!!document.querySelector('.settings-modal')`);
    await evaluate(`document.getElementById('settings-tab-${pluginId}.preferences').click()`);
    await click('input[aria-label="显示逐页标记"]'); await wait(200); await click('.settings-modal .drawer-close');
    // Visiting the last page must not mark any page read.
    await setValue('input[aria-label="当前页码"]', '2'); key('Enter');
    await wait(1200); assert.match(await evaluate(`document.querySelector('[data-extension-slot="reader.footer"]').textContent`), /0 \/ 2/);
    // Fit the full page and read both units through real observation samples.
    await evaluate(`(()=>{const e=document.querySelector('select[aria-label="缩放与适应"]');e.value='page';e.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    win.focus();
    await waitFor(async () => /1 \/ 2/.test(await evaluate(`document.querySelector('[data-extension-slot="reader.footer"]').textContent`)), 'final page independently read', 22000);
    await setValue('input[aria-label="当前页码"]', '1'); key('Enter'); win.focus();
    await waitFor(() => evaluate(`!!document.querySelector('.extension-achievement')`), 'automatic completion achievement', 22000);
    assert.match(await evaluate(`document.querySelector('.extension-achievement').textContent`), /读完了/);
    await capture('/tmp/shuding-reading-achievement.png');
    await click('.extension-modal-close'); await wait(1000);
    await runCommand('achievement'); await ready(`!!document.querySelector('.extension-achievement')`);
    await click('.extension-modal-close');
    assert.match(await evaluate(`document.querySelector('[data-extension-slot="reader.footer"]').textContent`), /2 \/ 2/);
    await click('[data-extension-slot="reader.footer"] button');
    await ready(`!!document.querySelector('.extension-grid-cell.read')`);
    assert.equal(await evaluate(`document.querySelectorAll('.extension-grid-cell.read').length`), 2);
    await capture('/tmp/shuding-reading-map.png');
    await evaluate(`window.shuding.setPluginEnabled('${pluginId}',false)`);
    await ready(`!document.querySelector('[data-extension-slot]') && !document.querySelector('.extension-panel')`);
    assert.equal(BrowserWindow.getAllWindows().filter(w=>w.webContents.getURL().endsWith('/_host.html')).length, 0, 'disabling removes plugin runtime');
    const dataDir = path.join(temporary, 'extensions', 'data', pluginId), before = fs.readdirSync(dataDir).map(name => [name, fs.statSync(path.join(dataDir, name)).mtimeMs]);
    await wait(1300); assert.deepEqual(fs.readdirSync(dataDir).map(name => [name, fs.statSync(path.join(dataDir, name)).mtimeMs]), before, 'disabled plugin performs no storage writes');
    await evaluate(`window.shuding.setPluginEnabled('${pluginId}',true)`); await ready(`!!document.querySelector('[data-extension-slot="reader.footer"]')`); await wait(1000);
    assert.equal(await evaluate(`!!document.querySelector('.extension-achievement')`), false, 'completion is not celebrated twice');
    assert.match(await evaluate(`document.querySelector('[data-extension-slot="reader.footer"]').textContent`), /2 \/ 2/);
    await evaluate(`window.shuding.setPluginEnabled('${pluginId}',false)`);
    await evaluate(`window.shuding.setPluginEnabled('${pluginId}',true)`); await ready(`!!document.querySelector('[data-extension-slot="reader.footer"]')`);
    win.webContents.reload(); await ready(`!!document.querySelector('.shell')`);
    await waitFor(async()=> (await evaluate('window.shuding.listPlugins()')).find(p=>p.id===pluginId)?.status==='running','plugin reattached after workbench reload');
    await click('.library-open-button'); await ready(`!!document.querySelector('[data-extension-slot="reader.footer"]')`);
    assert.match(await evaluate(`document.querySelector('[data-extension-slot="reader.footer"]').textContent`), /2 \/ 2/);
    await evaluate(`Promise.all([window.shuding.setPluginEnabled('${pluginId}',false),window.shuding.setPluginEnabled('${pluginId}',true),window.shuding.setPluginEnabled('${pluginId}',false)])`);
    assert.equal(BrowserWindow.getAllWindows().filter(w=>w.webContents.getURL().endsWith('/_host.html')).length,0,'rapid enable/disable leaves no orphan plugin host');
    // Native EPUB adapter: textless cover, stable CFI segmentation, visibility and iframe shortcuts.
    const epub=path.join(temporary,'Stable.epub');fs.writeFileSync(epub,await require('./helpers/create-epub-fixture.cjs')()); selectedPath=epub;
    await click('.library-open-button'); await ready(`!!document.querySelector('.epub-container iframe')`);
    const inspectorRuntime=await evaluate(`new Promise(resolve=>{const off=window.shuding.subscribeExtensions(e=>{if(e.type==='request'&&e.request.pluginId==='${inspectorId}'){off();resolve(e.request.runtimeId);}});window.shuding.setPluginEnabled('${inspectorId}',true);})`);
    await waitFor(async()=> (await evaluate('window.shuding.listPlugins()')).find(p=>p.id===inspectorId)?.status==='running','EPUB inspector');
    const inspect=name=>evaluate(`window.shuding.invokeExtensionCommand('${inspectorRuntime}','${inspectorId}.'+${JSON.stringify(name)},null)`);
    const structure=await inspect('structure'); assert.equal(structure.session.kind,'epub'); assert.ok(structure.units.length>=4); assert.equal(structure.units[0].characters,0,'textless cover remains a reading unit');
    assert.equal(new Set(structure.units.map(u=>u.target)).size,structure.units.length);
    win.focus(); await waitFor(async()=> (await inspect('observation'))?.regions.length>0,'EPUB visible ranges');
    await evaluate(`(()=>{const iframe=document.querySelector('.epub-container iframe');iframe.contentWindow.focus();iframe.contentDocument.body.tabIndex=0;iframe.contentDocument.body.focus();})()`);
    key('I',['control']);await ready(`!!document.querySelector('.command-palette')`);key('Escape');
    await evaluate(`window.shuding.setPluginEnabled('${pluginId}',true)`); await ready(`!!document.querySelector('[data-extension-slot="reader.footer"]')`);
    const beforeUnits=structure.units.map(u=>u.target);
    win.setContentSize(1000,800);await wait(300);assert.deepEqual((await inspect('structure')).units.map(u=>u.target),beforeUnits,'font-independent CFI units survive resize');
    await evaluate(`window.shuding.setPluginEnabled('${pluginId}',false)`);await evaluate(`window.shuding.setPluginEnabled('${inspectorId}',false)`);
    // A window with the normal preload but without a registered workbench identity is rejected.
    const rogue = new BrowserWindow({ show: false, webPreferences: { preload: path.resolve('out/preload/index.cjs'), sandbox: false, contextIsolation: true } });
    await rogue.loadFile(path.resolve('out/renderer/index.html'));
    await assert.rejects(rogue.webContents.executeJavaScript('window.shuding.getAiSettings()'), /Untrusted/); rogue.destroy();
    console.log('Workbench native passed: bilingual Ctrl+I, IME, sandbox SDK, denied network/capabilities, namespace checks, reload, independent pages, automatic achievement, durable storage, at-most-once celebration, and complete unload.');
  } catch (error) { code = 1; console.error(error); }
  finally { for (const win of BrowserWindow.getAllWindows()) { if (win.isDestroyed()) continue; const closed = new Promise(resolve => win.once('closed', resolve)); win.close(); await closed; } fs.rmSync(temporary, { recursive: true, force: true }); app.exit(code); }
})();
