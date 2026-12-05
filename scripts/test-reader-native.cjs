// Run after build with Electron (use xvfb-run on headless Linux).
// Exercises the production main process, preload and native BrowserWindow API.
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'shuding-native-reader-'));
app.setPath('userData', temporary);
app.commandLine.appendSwitch('no-sandbox');
app.commandLine.appendSwitch('disable-gpu');
if (process.platform === 'linux') app.commandLine.appendSwitch('ozone-platform', 'x11');
const waitFor = async (read, label) => {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) { if (await read()) return; await new Promise((resolve) => setTimeout(resolve, 100)); }
  throw new Error(`Timed out: ${label}`);
};

(async () => {
  let exitCode = 0;
  try {
    await import(pathToFileURL(path.resolve(__dirname, '../out/main/index.js')));
    await app.whenReady();
    await waitFor(() => BrowserWindow.getAllWindows().length > 0, 'production window');
    const window = BrowserWindow.getAllWindows()[0];
    const evaluate = (code) => window.webContents.executeJavaScript(code, true);
    await waitFor(() => evaluate(`!!window.shuding && !!document.querySelector('.shell')`).catch(() => false), 'production bridge and renderer');
    const bounds = window.getBounds();
    assert.deepEqual(await evaluate(`window.shuding.getReaderFocus()`), { enabled: false, fullscreen: false });
    assert.deepEqual(await evaluate(`window.shuding.setReaderFocus(true)`), { enabled: true, fullscreen: true });
    assert.equal(window.isFullScreen(), true);
    await waitFor(() => evaluate(`!!document.querySelector('.shell.focus-mode')`), 'focus layout from real IPC');
    assert.deepEqual(await evaluate(`window.shuding.setReaderFocus(false)`), { enabled: false, fullscreen: false });
    assert.equal(window.isFullScreen(), false);
    assert.deepEqual(window.getBounds(), bounds, 'native exit restores the normal window bounds');
    await evaluate(`window.shuding.setReaderFocus(true)`);
    window.setFullScreen(false);
    await waitFor(() => evaluate(`document.querySelector('.shell.focus-mode') === null`), 'OS fullscreen exit restores reading chrome');
    window.setFullScreen(true);
    await waitFor(() => window.isFullScreen(), 'preexisting fullscreen');
    await evaluate(`window.shuding.setReaderFocus(true)`);
    assert.deepEqual(await evaluate(`window.shuding.setReaderFocus(false)`), { enabled: false, fullscreen: true });
    assert.equal(window.isFullScreen(), true);
    assert.equal(await evaluate(`window.shuding.getOcrPage({documentFingerprint:'fixture',pageIndex:0})`), null);
    await assert.rejects(evaluate(`window.shuding.recognizePage({documentFingerprint:'fixture',pageIndex:0,requestId:'bad-image',image:new ArrayBuffer(24)})`), /PNG/);
    await assert.rejects(evaluate(`window.shuding.indexDocumentChunks([])`), /未提取到文字/);
    assert.equal(await evaluate(`window.shuding.getBookIndexStatus('fixture')`), 'missing');
    window.setFullScreen(false);
    const reading = { documentFingerprint: 'native-position', scale: 1.5, currentPage: 2, scrollTop: 1000, pageOffset: 0.2, pageCount: 2, location: { kind: 'pdf', pageIndex: 1, pageOffset: 0.2 } };
    const state = await evaluate(`window.shuding.saveReadingState(${JSON.stringify({...reading,progress:1,readCount:2,completedAt:'legacy'})})`);
    assert.equal(state.currentPage,2);
    assert.equal(Object.hasOwn(state,'progress'),false);
    assert.equal(Object.hasOwn(state,'readCount'),false);
    assert.equal(Object.hasOwn(state,'completedAt'),false);
    assert.equal(await evaluate(`['getReadingCoverage','registerReadingCatalog','observeReading','resetReadingPage','acknowledgeReadingAchievement','setReadingCompletion'].every(key=>typeof window.shuding[key]==='undefined')`),true,'removed progress APIs are not exposed');
    await assert.rejects(evaluate(`window.shuding.saveReadingState(${JSON.stringify({...reading,scrollTop:-1})})`),/无效的阅读位置/);
    const latest={...reading,currentPage:1,scrollTop:123,pageOffset:.1,location:{kind:'pdf',pageIndex:0,pageOffset:.1}};
    await evaluate(`window.shuding.stageReadingState(${JSON.stringify(latest)})`);
    await evaluate(`window.shuding.getReaderFocus()`);
    const closed=new Promise(resolve => window.once('closed',resolve)); window.close(); await closed;
    const disk=new (require('better-sqlite3'))(path.join(temporary,'shuding.sqlite3'),{readonly:true});
    const persisted=disk.prepare('select currentPage,scrollTop,progress,completedAt from readingStates where documentFingerprint = ?').get('native-position');
    assert.equal(persisted.currentPage,1); assert.equal(persisted.scrollTop,123); assert.equal(persisted.progress,null); assert.equal(persisted.completedAt,null);
    assert.equal(disk.prepare('select count(*) as n from readingPages').get().n,0,'no automatic reading records are generated');
    disk.close();
    console.log('Native resume passed: bookmarks only, removed progress APIs, no tracking records and close flush.');
    console.log('Native reader passed: production Electron/preload IPC, native fullscreen entry, window bounds restoration, OS exit, preexisting fullscreen, and OCR bridge validation.');
  } catch (error) { exitCode = 1; console.error(error); }
  finally { for (const window of BrowserWindow.getAllWindows()) window.destroy(); fs.rmSync(temporary, { recursive: true, force: true }); app.exit(exitCode); }
})();
