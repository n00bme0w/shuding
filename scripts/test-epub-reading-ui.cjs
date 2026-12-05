// Run after npm run build: xvfb-run -a node scripts/test-epub-reading-ui.cjs
const { app, BrowserWindow, contextBridge } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'shuding-epub-ui-'));
const fixturePath = path.join(temporary, 'fixture.epub');
app.setPath('userData', temporary);
app.commandLine.appendSwitch('no-sandbox');
app.commandLine.appendSwitch('disable-gpu');
if (process.platform === 'linux') app.commandLine.appendSwitch('ozone-platform', 'x11');
app.commandLine.appendSwitch('force-device-scale-factor', '1');

const preloadPath = path.join(temporary, 'preload.cjs');
fs.writeFileSync(preloadPath, `
  const { contextBridge } = require('electron');
  const fs = require('node:fs');
  const data = fs.readFileSync(${JSON.stringify(fixturePath)});
  const buffer = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
  const focusListeners = new Set(); let focus = false;
  const readingStates = new Map();
  const positionMock = require(require('node:path').join(process.cwd(), 'scripts/helpers/mock-reading-position.cjs')).createMockReadingPosition(readingStates);
  let readingWrites = 0;
  const saveReading = input => { readingWrites++; return positionMock.savePosition(input); };
  contextBridge.exposeInMainWorld('shuding', {
    ...require(require('node:path').join(process.cwd(), 'scripts/helpers/mock-appearance.cjs')).createMockAppearance(require('node:path').dirname(${JSON.stringify(fixturePath)})),
    ...positionMock.api,
    getReaderFocus: async () => ({enabled:focus,fullscreen:focus}),
    setReaderFocus: async value => { focus = value; const state = {enabled:focus,fullscreen:focus}; focusListeners.forEach(listener => listener(state)); return state; },
    subscribeReaderFocus: listener => { focusListeners.add(listener); return () => focusListeners.delete(listener); },
    version: 'test', openDocument: async () => ({id:'epub', fingerprint:'epub-test', name:'fixture.epub', kind:'epub', data:buffer}),
    listRecentDocuments: async () => [], loadAnchors: async () => [], loadNotes: async () => [],
    getReadingState: async key => readingStates.get(key) ?? null, saveReadingState: async input => saveReading(input),
    stageReadingState: input => { saveReading(input); }, subscribeReadingErrors: () => () => {},
    __reading: () => readingStates.get('epub-test'),
    __readingWrites: () => readingWrites,
    getBookIndexStatus: async () => 'missing', getAiSettings: async () => ({baseUrl:'',modelId:'',hasApiKey:false,keyStorageAvailable:true}),
    listConversationSessions: async () => [], subscribeVoiceEvents: () => () => {}, subscribeConversationEvents: () => () => {},
    openConversation: async context => ({conversationId:'test',status:'idle',context,messages:[],contextAnchors:[],pendingProposal:null})
  });
`);

app.whenReady().then(async () => {
  const zip = new (require('jszip'))();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file('META-INF/container.xml', '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
  zip.file('book.opf', '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">shuding-test</dc:identifier><dc:title>Reading fixture</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">2026-11-14T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/><item id="two" href="two.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="one"/><itemref idref="two"/></spine></package>');
  zip.file('nav.xhtml', '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><ol><li><a href="one.xhtml">First chapter</a></li><li><a href="two.xhtml">Second chapter</a></li></ol></nav></body></html>');
  for (const [index, name] of ['one', 'two'].entries()) zip.file(`${name}.xhtml`, `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Chapter ${index + 1}</title></head><body><h1>Chapter ${index + 1}</h1>${Array.from({length:18}, (_, paragraph) => `<p>Paragraph ${paragraph + 1}. Reading carefully helps us understand the argument. A quiet workspace makes it easier to follow the definitions and compare the examples. The text should remain at the same reading position when focus mode changes.</p>`).join('')}</body></html>`);
  fs.writeFileSync(fixturePath, await zip.generateAsync({ type: 'nodebuffer' }));
  const win = new BrowserWindow({ width: 1440, height: 960, show: true, webPreferences: { preload: preloadPath, contextIsolation: true, sandbox: false } });
  win.setContentSize(1440, 960);
  const errors = [];
  win.webContents.on('console-message', event => { process.stderr.write(`[renderer ${event.level}] ${event.message}\n`); });
  win.webContents.on('render-process-gone', (_event, details) => { errors.push(`renderer gone: ${JSON.stringify(details)}`); });
  win.webContents.on('did-fail-load', (_event, code, description) => { errors.push(`load failed: ${code} ${description}`); });
  win.webContents.on('console-message', event => { if (event.level === 'error') errors.push(event.message); });
  const evaluate = code => win.webContents.executeJavaScript(code, true);
  const waitFor = async code => {
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      if (await evaluate(code)) return;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error(`Timed out waiting for: ${code}\n${await evaluate(`JSON.stringify({text:document.body.innerText.slice(0,1500), reader:document.querySelector('.epub-reader')?.outerHTML.slice(0,1500), surface:document.querySelector('.page-surface')?.innerHTML.slice(0,1800), errors:window.__epubErrors})`)}`);
  };
  try {
    await win.loadFile(path.join(__dirname, '../out/renderer/index.html'));
    await evaluate(`(() => { [...document.querySelectorAll('button')].find(button => button.textContent.includes('打开书籍')).click(); })()`);
    await waitFor(`document.querySelector('.epub-container iframe') !== null`);
    await waitFor(`[...document.querySelectorAll('.epub-container iframe')].some(frame => frame.contentDocument?.body?.innerText.trim().length > 40)`);
    const metrics = await evaluate(`(() => {
      const host = document.querySelector('.epub-reader');
      const iframe = host.querySelector('iframe');
      const rect = host.getBoundingClientRect();
      const body = iframe.contentDocument.body;
      const surface = document.querySelector('.page-surface').getBoundingClientRect();
      return { host: {width:rect.width,height:rect.height}, surface:{width:surface.width,height:surface.height}, frames:host.querySelectorAll('iframe').length,
        bodyBg:getComputedStyle(body).backgroundColor, htmlBg:getComputedStyle(iframe.contentDocument.documentElement).backgroundColor,
        bodyWidth:body.getBoundingClientRect().width,
        text:[...host.querySelectorAll('iframe')].map(frame=>frame.contentDocument?.body?.innerText.trim().slice(0,80) ?? '') };
    })()`);
    console.log(JSON.stringify(metrics, null, 2));
    await win.webContents.capturePage().then(image => fs.writeFileSync(path.join(temporary, 'epub-reader.png'), image.toPNG()));
    assert.ok(metrics.host.width >= metrics.surface.width - 20 && metrics.host.height >= metrics.surface.height - 20, 'EPUB surface should fill the reader area');
    assert.ok(metrics.frames >= 1, 'continuous rendering displays the first section');
    assert.ok(metrics.text.some(text => text.length > 40), 'at least one chapter should display readable text');
    assert.equal(metrics.bodyBg, 'rgb(255, 255, 255)', 'EPUB paper should be white');
    const previousScrollTop = await evaluate(`document.querySelector('.epub-reader .epub-container')?.scrollTop ?? 0`);
    await evaluate(`document.querySelector('button[aria-label="下一视图"]').click()`);
    await waitFor(`(document.querySelector('.epub-reader .epub-container')?.scrollTop ?? 0) > ${previousScrollTop + 100}`);
    await waitFor(`window.shuding.__reading()?.location?.cfi?.startsWith('epubcfi(')`);
    assert.equal(await evaluate(`document.querySelector('.reading-progress-footer,.page-read-marker,.reading-achievement')`), null);
    await evaluate(`(() => { const c = document.querySelector('.epub-reader .epub-container'); c.scrollTop = c.scrollHeight - c.clientHeight - 60; c.dispatchEvent(new Event('scroll')); })()`);
    await waitFor(`document.querySelectorAll('.epub-container iframe').length >= 2`);
    await evaluate(`document.querySelector('.epub-reader .epub-container').scrollTop = 350`);
    await new Promise(resolve => setTimeout(resolve, 350));
    await evaluate(`window.__epubHost = document.querySelector('.epub-reader'); document.querySelector('.focus-enter').click()`);
    await waitFor(`document.querySelector('.shell.focus-mode') !== null`);
    assert.equal(await evaluate(`document.querySelector('.epub-reader') === window.__epubHost`), true, 'focus keeps the EPUB reader mounted');
    await waitFor(`document.querySelector('.epub-reader .epub-container').getBoundingClientRect().width >= document.querySelector('.page-surface').clientWidth - 20`);
    await new Promise(resolve => setTimeout(resolve, 350));
    const focusScroll = await evaluate(`document.querySelector('.epub-reader .epub-container').scrollTop`);
    await evaluate(`document.querySelector('.focus-bar button[aria-label="下一页"]').click()`);
    await waitFor(`document.querySelector('.epub-reader .epub-container').scrollTop > ${focusScroll + 100}`);
    await evaluate(`(() => { const w = document.querySelector('.epub-container iframe').contentWindow; w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key:'Escape', bubbles:true, cancelable:true })); })()`);
    await waitFor(`document.querySelector('.shell.focus-mode') === null`);
    assert.equal(await evaluate(`document.querySelector('.epub-reader') === window.__epubHost`), true);
    await new Promise(resolve => setTimeout(resolve, 400));
    const saved = await evaluate(`window.shuding.__reading()`);
    assert.ok(saved.location.cfi);
    const writes = await evaluate(`window.shuding.__readingWrites()`);
    await evaluate(`document.querySelector('.library-open-button').click()`);
    await waitFor(`document.querySelector('.epub-reader') !== window.__epubHost && document.querySelector('.epub-container iframe') !== null`);
    await waitFor(`window.shuding.__readingWrites() > ${writes} && window.shuding.__reading()?.location?.spineIndex === ${saved.location.spineIndex}`);
    assert.equal(await evaluate(`document.querySelector('.reading-achievement')`), null);
    const beforeTheme = await evaluate(`window.shuding.__reading()`);
    const beforeFont = await evaluate(`parseFloat(getComputedStyle(document.querySelector('.epub-container iframe').contentDocument.body).fontSize)`);
    await evaluate(`window.__themedEpubHost=document.querySelector('.epub-reader');(async()=>{const s=await window.shuding.getAppearance();await window.shuding.saveAppearance({...s.preferences,themeId:'midnight'});})()`);
    await waitFor(`getComputedStyle(document.querySelector('.epub-container iframe').contentDocument.body).backgroundColor==='rgb(28, 36, 48)'`);
    assert.equal(await evaluate(`document.querySelector('.epub-reader')===window.__themedEpubHost`), true, 'theme changes retain the EPUB reader');
    await evaluate(`(async()=>{const s=await window.shuding.getAppearance();await window.shuding.saveAppearance({...s.preferences,readerSize:24,readerLineHeight:2});})()`);
    await waitFor(`Math.abs(parseFloat(getComputedStyle(document.querySelector('.epub-container iframe').contentDocument.body).fontSize)-${beforeFont * 24 / 18})<.1`);
    await waitFor(`getComputedStyle(document.querySelector('.epub-container iframe').contentDocument.body).lineHeight!=='normal' && window.shuding.__reading()?.location?.spineIndex===${beforeTheme.location.spineIndex}`);
    await new Promise(resolve=>setTimeout(resolve,500));
    assert.ok(await evaluate(`document.querySelector('.epub-reader .epub-container').scrollTop > 0`), 'reflow retains a nonzero reading position');
    console.log('EPUB appearance passed: existing and future iframe theme injection, dark paper/ink, actual font scaling, line height, retained instance/location and no progress tracking.');
    console.log('EPUB UI passed: generated book, continuous reading, native view sizing, focus navigation, iframe Escape, and retained reader instance.');
    assert.equal(errors.length, 0, errors.join('\n'));
  } catch (error) {
    console.error(error);
    console.error(errors.join('\n'));
    app.exit(1);
    return;
  }
  app.exit(0);
});
