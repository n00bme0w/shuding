// Build first. Runs the real OCR service, SQLite cache and bundled Node worker
// inside Electron. First execution downloads Chinese/English language data.
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createRequire } = require('node:module');
const vm = require('node:vm');
const ts = require('typescript');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'shuding-ocr-runtime-'));
app.setPath('userData', temporary);
app.commandLine.appendSwitch('no-sandbox');
app.commandLine.appendSwitch('disable-gpu');
app.commandLine.appendSwitch('disable-dev-shm-usage');
if (process.platform === 'linux') app.commandLine.appendSwitch('ozone-platform', 'x11');

const moduleCache = new Map();
function loadSource(relative, overrides = {}) {
  let filename = path.resolve(__dirname, relative);
  if (!fs.existsSync(filename) && filename.endsWith('.ts') && fs.existsSync(filename.slice(0, -3) + '/index.ts')) filename = filename.slice(0, -3) + '/index.ts';
  if (moduleCache.has(filename)) return moduleCache.get(filename);
  const nativeRequire = createRequire(filename);
  const source = fs.readFileSync(filename, 'utf8').replaceAll('import.meta.url', JSON.stringify(pathToFileURL(path.resolve(__dirname, '../out/main/index.js')).href));
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  const exports = {}; moduleCache.set(filename, exports);
  vm.runInThisContext(`(function(require, exports) { ${compiled}\n})`, { filename })((id) => overrides[id] ?? (id.startsWith('.') ? loadSource(path.relative(__dirname, path.resolve(path.dirname(filename), id + '.ts')), overrides) : nativeRequire(id)), exports);
  return exports;
}

app.whenReady().then(async () => {
  const window = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
  const db = loadSource('../src/db/store.ts');
  const service = loadSource('../src/main/ocr/service.ts', { '../../db/store': db });
  let exitCode = 0;
  try {
    await window.loadURL('about:blank');
    const png = await window.webContents.executeJavaScript(`(() => {
      const canvas = document.createElement('canvas'); canvas.width = 1500; canvas.height = 1000;
      const c = canvas.getContext('2d'); c.fillStyle = '#fff'; c.fillRect(0, 0, 1500, 1000); c.fillStyle = '#111';
      c.font = '48px "DejaVu Sans"'; c.fillText('Numerical Analysis', 100, 150); c.fillText('The bisection method finds a root.', 100, 250);
      c.font = '48px "Noto Sans CJK SC"'; c.fillText('数值分析与二分法', 100, 370); c.fillText('输入区间，输出近似解。', 100, 450);
      c.font = '32px "DejaVu Sans"'; c.fillText('x = (a + b) / 2', 100, 550);
      return canvas.toDataURL('image/png').split(',')[1];
    })()`);
    const bytes = Buffer.from(png, 'base64');
    const input = { documentFingerprint: 'real-scanned-fixture', pageIndex: 0, requestId: 'real-ocr', image: Uint8Array.from(bytes).buffer };
    const progress = [];
    const page = await service.recognizePage(input, 1, (event) => { progress.push(event); });
    assert.match(page.text, /Numerical Analysis/i);
    assert.match(page.text, /bisection method/i);
    assert.match(page.text, /数值分析/);
    assert.ok(page.words.length > 15);
    for (const word of page.words) assert.ok(word.rect.x >= 0 && word.rect.y >= 0 && word.rect.x + word.rect.width <= 1.00001 && word.rect.y + word.rect.height <= 1.00001);
    assert.ok(progress.some((event) => event.phase === 'recognizing'));
    assert.deepEqual(db.getOcrPage(input), page);
    const persisted = new (require('better-sqlite3'))(path.join(temporary, 'shuding.sqlite3'), { readonly: true });
    assert.equal(persisted.prepare('select count(*) as n from ocrPages').get().n, 1);
    persisted.close();
    const writable = new (require('better-sqlite3'))(path.join(temporary, 'shuding.sqlite3'));
    writable.exec("create trigger reject_test_page before insert on documentPages when new.pageIndex=77 begin select raise(abort,'simulated index failure'); end");
    assert.throws(()=>db.saveOcrPage({...page,pageIndex:77}),/simulated index failure/);
    assert.equal(db.getOcrPage({...input,pageIndex:77}),null,'failed source/index update rolls back the OCR cache atomically');
    writable.exec('drop trigger reject_test_page');writable.close();
    const second = await service.recognizePage({ ...input, requestId: 'cached-ocr' }, 1, () => { throw new Error('Cache hit must not schedule recognition'); });
    assert.deepEqual(second, page);
    const cancelled = service.recognizePage({ ...input, pageIndex: 1, requestId: 'cancel-ocr' }, 1, () => {});
    service.cancelOcr(1, 'cancel-ocr');
    await assert.rejects(cancelled, /已取消/);
    assert.equal(db.getOcrPage({ ...input, pageIndex: 1 }), null);
    const activeCancelled = service.recognizePage({ ...input, pageIndex: 2, requestId: 'cancel-active-ocr' }, 1, (event) => {
      if (event.phase === 'recognizing') service.cancelOcr(1, 'cancel-active-ocr');
    });
    await assert.rejects(activeCancelled, /已取消/);
    assert.equal(db.getOcrPage({ ...input, pageIndex: 2 }), null);
    const retry = await service.recognizePage({ ...input, pageIndex: 2, requestId: 'retry-active-ocr' }, 1, () => {});
    assert.match(retry.text, /Numerical Analysis/);
    assert.throws(() => service.validateOcrImage({ ...input, image: new ArrayBuffer(24) }), /PNG/);
    const badSize = Buffer.from(bytes); badSize.writeUInt32BE(6000, 16);
    assert.throws(() => service.validateOcrImage({ ...input, image: Uint8Array.from(badSize).buffer }), /尺寸/);
    fs.mkdirSync('/tmp/shuding-focus-ocr', { recursive: true });
    fs.writeFileSync('/tmp/shuding-focus-ocr/real-scan.png', bytes);
    fs.writeFileSync('/tmp/shuding-focus-ocr/real-ocr.json', JSON.stringify(page, null, 2));
    console.log(`Real OCR passed: Chinese/English, ${page.words.length} word boxes, SQLite persistence, cache reuse, cancellation, image limits. Recognized text: ${page.text}`);
  } catch (error) { exitCode = 1; console.error(error); }
  finally { service.stopOcr(); window.destroy(); fs.rmSync(temporary, { recursive: true, force: true }); app.exit(exitCode); }
});
