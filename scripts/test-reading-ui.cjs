// Run after npm run build. On headless Linux: xvfb-run -a npm run test:ui.
// Use npm run test:ui:tools to exercise animated tool cards at multiple window sizes.
// The production renderer runs against a fixture PDF and an isolated mock bridge.
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const toolLayoutOnly = process.argv.includes('--tool-layout');
const appDesignOnly = process.argv.includes('--app-design');
const focusOcrOnly = process.argv.includes('--focus-ocr');
const positionOnly = process.argv.includes('--position');
const reducedMotion = process.argv.includes('--reduced-motion');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'shuding-reading-ui-'));
app.setPath('userData', temporary);
app.commandLine.appendSwitch('no-sandbox');
app.commandLine.appendSwitch('disable-gpu');
// Honor xvfb-run even when launched from a Wayland desktop. Otherwise Chromium
// may attach to the real compositor, which can resize/focus visible fixtures.
if (process.platform === 'linux') app.commandLine.appendSwitch('ozone-platform', 'x11');
app.commandLine.appendSwitch('force-device-scale-factor', '1');
if (reducedMotion) app.commandLine.appendSwitch('force-prefers-reduced-motion');

function createPdf() {
  const stream = (text) => `<< /Length ${Buffer.byteLength(text)} >>\nstream\n${text}\nendstream`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 6 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 420 560] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    stream('BT /F1 16 Tf 40 490 Td (An exact supporting sentence.) Tj 0 -28 Td (Another sentence to ask about.) Tj ET'),
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 420 560] /Resources << /Font << /F1 4 0 R >> >> /Contents 7 0 R >>',
    stream('BT /F1 16 Tf 40 490 Td (A useful definition on the next page.) Tj 0 -28 Td (The terrestrial animals live on land.) Tj 0 -28 Td (The terrestrial planets have solid surfaces.) Tj ET')
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((object, index) => { offsets.push(Buffer.byteLength(pdf)); pdf += `${index + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.slice(1).map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return pdf;
}

function createMixedPdf(png) {
  const { nativeImage } = require('electron');
  const image = nativeImage.createFromBuffer(Buffer.from(png, 'base64'));
  const { width, height } = image.getSize();
  const bitmap = image.toBitmap();
  const rgb = Buffer.alloc(width * height * 3);
  for (let i = 0; i < width * height; i += 1) { rgb[i * 3] = bitmap[i * 4 + 2]; rgb[i * 3 + 1] = bitmap[i * 4 + 1]; rgb[i * 3 + 2] = bitmap[i * 4]; }
  const compressed = require('node:zlib').deflateSync(rgb);
  const stream = (body) => `<< /Length ${Buffer.byteLength(body)} >>\nstream\n${body}\nendstream`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 6 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 420 560] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    stream('BT /F1 16 Tf 40 490 Td (A native text page.) Tj ET'),
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 420 560] /Resources << /XObject << /Im1 8 0 R >> >> /Contents 7 0 R >>',
    stream('q 420 0 0 560 0 0 cm /Im1 Do Q'),
    Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${compressed.length} >>\nstream\n`), compressed, Buffer.from('\nendstream')])
  ];
  const parts = [Buffer.from('%PDF-1.4\n')];
  const offsets = [0];
  let length = parts[0].length;
  objects.forEach((object, index) => { offsets.push(length); const part = Buffer.concat([Buffer.from(`${index + 1} 0 obj\n`), Buffer.from(object), Buffer.from('\nendobj\n')]); parts.push(part); length += part.length; });
  parts.push(Buffer.from(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.slice(1).map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF`));
  return Buffer.concat(parts);
}

function installMockBridge(pdfPath, scanPath, ocrFixture, positionMode = false, themeId = 'paper') {
  const { contextBridge } = require('electron');
  const fs = require('node:fs');
  const sessions = new Map();
  const listeners = new Set();
  const voices = new Set();
  const activity = new Map();
  const resumeDelays = new Map();
  const readingStates = new Map();
  const readingDelays = new Map();
  const visitedBooks = new Map();
  const positionMock = require(require('node:path').join(process.cwd(), 'scripts/helpers/mock-reading-position.cjs')).createMockReadingPosition(readingStates);
  let secondBook = false;
  const saveReading = (input) => {
    return positionMock.savePosition(input);
  };
  const state = { sends: [], highlights: [], notes: [], opened: 0, openCalls: [], settingsSaves: [], documentOpens: 0, focusCalls: [], ocrCalls: [], ocrCancelled: [], indexedChunks: [] };
  const focusListeners = new Set();
  const ocrListeners = new Set();
  const ocrCache = new Map();
  const ocrJobs = new Map();
  let scan = false;
  let ocrBehavior = 'success';
  let fullscreen = false;
  let focus = false;
  let priorFullscreen = false;
  const focusState = () => ({ enabled: focus, fullscreen });
  const emitFocus = () => focusListeners.forEach((listener) => listener(focusState()));
  let recentMissing = false;
  let settings = { baseUrl: 'https://example.test', modelId: 'mock', hasApiKey: true, keyStorageAvailable: true };
  const openedDocument = () => {
    const document = { id: secondBook ? 'second' : 'book', fingerprint: secondBook ? 'fixture-second' : scan ? 'fixture-scan' : 'fixture-book', name: secondBook ? 'Another fixture.pdf' : scan ? 'Scanned fixture.pdf' : 'Reading fixture.pdf', kind: 'pdf', data: Uint8Array.from(fs.readFileSync(scan ? scanPath : pdfPath)).buffer };
    visitedBooks.set(document.fingerprint, { ...document, data: undefined, openedAt: new Date().toISOString() });
    return document;
  };
  let toolLayoutScenario = false;
  let toolScenarioAborted = false;
  let toolLayoutStep = null;
  const emit = (event) => listeners.forEach((listener) => listener(event));
  const now = () => new Date().toISOString();
  const layoutCheckpoint = (phase) => new Promise((resolve) => { toolLayoutStep = { phase, resolve }; });
  const api = {
    ...require(require('node:path').join(process.cwd(), 'scripts/helpers/mock-appearance.cjs')).createMockAppearance(require('node:path').dirname(pdfPath), themeId),
    ...positionMock.api,
    version: 'test',
    listRecentDocuments: async () => {
      const rows = positionMode ? [...visitedBooks.values()].reverse() : state.documentOpens ? [{ id: 'book', fingerprint: 'fixture-book', name: 'Reading fixture.pdf', openedAt: now(), unavailable: recentMissing }] : [];
      return rows;
    },
    openDocument: async () => { state.documentOpens += 1; return openedDocument(); },
    openRecentDocument: async (id) => { if (positionMode) secondBook = id === 'second'; return recentMissing ? null : openedDocument(); },
    loadAnchors: async () => state.highlights,
    loadNotes: async () => state.notes,
    getReadingState: async (key) => { const value = readingStates.get(key) ?? null; await new Promise(resolve => setTimeout(resolve, readingDelays.get(key) ?? 0)); return value; },
    saveReadingState: async (input) => saveReading(input),
    stageReadingState: (input) => { saveReading(input); },
    subscribeReadingErrors: () => () => {},
    getReaderFocus: async () => focusState(),
    setReaderFocus: async (enabled) => {
      state.focusCalls.push(enabled);
      if (enabled && !focus) { priorFullscreen = fullscreen; fullscreen = true; }
      if (!enabled && focus) fullscreen = priorFullscreen;
      focus = enabled; emitFocus(); return focusState();
    },
    subscribeReaderFocus: (listener) => { focusListeners.add(listener); return () => focusListeners.delete(listener); },
    getOcrPage: async ({ documentFingerprint, pageIndex }) => ocrCache.get(`${documentFingerprint}:${pageIndex}`) ?? null,
    recognizePage: async (input) => {
      state.ocrCalls.push({ pageIndex: input.pageIndex, documentFingerprint: input.documentFingerprint });
      if (ocrBehavior === 'fail') throw new Error('测试：识别资源下载失败');
      ocrListeners.forEach((listener) => listener({ ...input, image: undefined, phase: 'recognizing', progress: 0.5 }));
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => { ocrJobs.delete(input.requestId); resolve(); }, ocrBehavior === 'slow' ? 1500 : 150);
        ocrJobs.set(input.requestId, () => { clearTimeout(timer); ocrJobs.delete(input.requestId); reject(new Error('文字识别已取消')); });
      });
      const result = { ...ocrFixture, documentFingerprint: input.documentFingerprint, pageIndex: input.pageIndex };
      ocrCache.set(`${input.documentFingerprint}:${input.pageIndex}`, result);
      return result;
    },
    cancelOcr: async (requestId) => { state.ocrCancelled.push(requestId); ocrJobs.get(requestId)?.(); },
    subscribeOcrProgress: (listener) => { ocrListeners.add(listener); return () => ocrListeners.delete(listener); },
    setBookIndexConsent: async () => {},
    resetBookIndexStatus: async () => {},
    indexDocumentChunks: async (chunks) => { state.indexedChunks.push(...chunks); },
    getBookIndexStatus: async () => 'ready',
    getAiSettings: async () => settings,
    saveAiSettings: async (input) => { state.settingsSaves.push(input); settings = { ...settings, baseUrl: input.baseUrl, modelId: input.modelId }; return settings; },
    saveAnchor: async (input) => { const anchor = { ...input, id: `highlight-${state.highlights.length}`, createdAt: now(), updatedAt: now() }; state.highlights.push(anchor); return anchor; },
    saveNote: async (input) => { const note = { ...input, id: `note-${state.notes.length}`, createdAt: now(), updatedAt: now() }; state.notes.push(note); return note; },
    deleteNote: async (id) => { state.notes = state.notes.filter((note) => note.id !== id); },
    subscribeVoiceEvents: (listener) => { voices.add(listener); return () => voices.delete(listener); },
    subscribeConversationEvents: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    listConversationSessions: async () => [...sessions.values()].filter((session) => session.messages.some((message) => message.role === 'user')).sort((a, b) => activity.get(b.conversationId) - activity.get(a.conversationId)).map((session) => ({ conversationId: session.conversationId, documentFingerprint: 'fixture-book', contextKind: 'document', quote: '', title: session.messages.find((message) => message.role === 'user')?.content ?? '新的阅读讨论', pageIndex: 0, status: session.status, lastUsedAt: new Date(activity.get(session.conversationId)).toISOString() })),
    openConversation: async (context) => {
      state.openCalls.push(context);
      const draft = [...sessions.values()].find((session) => session.messages.length === 0);
      if (draft) return draft;
      if (!context.fresh && sessions.size) return [...sessions.values()].at(-1);
      const snapshot = { conversationId: `chat-${++state.opened}`, status: 'idle', context, messages: [], contextAnchors: [], pendingProposal: null };
      sessions.set(snapshot.conversationId, snapshot);
      return snapshot;
    },
    resumeConversation: async ({ conversationId }) => {
      const snapshot = sessions.get(conversationId);
      await new Promise((resolve) => setTimeout(resolve, resumeDelays.get(conversationId) ?? 0));
      return snapshot;
    },
    deleteConversationSession: async (id) => sessions.delete(id),
    sendConversationMessage: async (input) => {
      state.sends.push(input);
      const session = sessions.get(input.conversationId);
      activity.set(input.conversationId, Date.now());
      session.messages.push({ id: `user-${state.sends.length}`, role: 'user', content: input.content, createdAt: now() });
      session.messages.push({ id: `tool-call-${state.sends.length}`, role: 'assistant', content: '', createdAt: now() });
      session.status = 'running';
      emit({ type: 'status', conversationId: input.conversationId, status: 'running' });
      if (toolLayoutScenario) {
        toolScenarioAborted = false;
        const tool = (toolName, status) => emit({ type: 'tool', conversationId: input.conversationId, toolName, status });
        const tools = ['get_anchor_context', 'list_anchor_notes', 'ensure_book_index', 'search_book', 'create_auto_anchor', 'propose_note_summary', 'navigate_to_page', 'search_book', 'list_anchor_notes', 'get_anchor_context', 'search_book'];
        tool(tools[0], 'running');
        await layoutCheckpoint('first-tool');
        if (toolScenarioAborted) {
          session.status = 'idle';
          toolLayoutStep = null;
          emit({ type: 'status', conversationId: input.conversationId, status: 'idle' });
          return;
        }
        for (let index = 1; index < 8; index += 1) {
          tool(tools[index - 1], 'completed');
          tool(tools[index], 'running');
        }
        await layoutCheckpoint('wrapped-tools');
        for (let index = 8; index < tools.length; index += 1) {
          tool(tools[index - 1], 'completed');
          tool(tools[index], 'running');
        }
        await layoutCheckpoint('rollover');
        tool(tools.at(-1), 'completed');
        let content = '## 本次处理结果\n\n' + Array.from({ length: 18 }, (_, index) => `第 ${index + 1} 步：工具调用完成后，回答继续生成，工具记录应当完整保留在背景内部。`).join('\n\n');
        emit({ type: 'assistant_delta', conversationId: input.conversationId, delta: content });
        await layoutCheckpoint('streaming');
        const continuation = '\n\n补充说明：读者向上查看时，新的回答内容应当安静地追加，不夺走滚动位置。';
        content += continuation;
        emit({ type: 'assistant_delta', conversationId: input.conversationId, delta: continuation });
        await layoutCheckpoint('streaming-more');
        session.messages.push({ id: `answer-${state.sends.length}`, role: 'assistant', content, createdAt: now() });
        session.status = 'idle';
        toolLayoutStep = null;
        emit({ type: 'status', conversationId: input.conversationId, status: 'idle' });
        return;
      }
      emit({ type: 'tool', conversationId: input.conversationId, toolName: 'get_anchor_context', status: 'running' });
      await new Promise((resolve) => setTimeout(resolve, 50));
      const reading = input.readingContext;
      if (reading) {
        const quote = reading.kind === 'selection' ? reading.quote : reading.quote.split('. ')[0].replace(/\.$/, '') + '.';
        let anchor = session.contextAnchors.find((anchor) => anchor.pageIndex === reading.pageIndex && anchor.quote === quote);
        if (!anchor) {
          anchor = { id: `context-${session.contextAnchors.length}`, documentFingerprint: 'fixture-book', pageIndex: reading.pageIndex, quote, normalizedQuote: quote, source: reading.kind === 'selection' ? 'selection' : 'current-page', createdAt: now() };
          session.contextAnchors.push(anchor);
          emit({ type: 'context_anchor', conversationId: input.conversationId, anchor });
        }
        session.activeContextAnchorId = anchor.id;
      }
      session.messages.push({ id: `tool-${state.sends.length}`, role: 'toolResult', toolName: 'get_anchor_context', content: '{"internal_tool_json":true}', createdAt: now() });
      emit({ type: 'tool', conversationId: input.conversationId, toolName: 'get_anchor_context', status: 'completed' });
      const content = 'Here is a clear explanation of the source passage.';
      emit({ type: 'assistant_delta', conversationId: input.conversationId, delta: content });
      session.messages.push({ id: `answer-${state.sends.length}`, role: 'assistant', content, createdAt: now() });
      session.status = 'idle';
      emit({ type: 'status', conversationId: input.conversationId, status: 'idle' });
    },
    saveConversationNote: async (input) => {
      const anchor = { ...input.highlight, id: `highlight-${state.highlights.length}`, createdAt: now(), updatedAt: now() };
      const note = { id: `note-${state.notes.length}`, anchorId: anchor.id, body: input.body, createdAt: now(), updatedAt: now() };
      state.highlights.push(anchor); state.notes.push(note);
      return { anchor, note };
    },
    abortConversation: async () => { toolScenarioAborted = true; toolLayoutStep?.resolve(); },
    startVoiceStream: async () => {
      setTimeout(() => voices.forEach((listener) => listener({ type: 'commit', text: '为什么这个定义成立？' })), 50);
      setTimeout(() => voices.forEach((listener) => listener({ type: 'commit', text: '能举个例子吗？' })), 100);
    },
    pushVoiceAudio: async () => {},
    stopVoiceStream: async () => voices.forEach((listener) => listener({ type: 'final', text: '' })),
    __setResumeDelay: (id, delay) => resumeDelays.set(id, delay),
    __openNextBook: (id) => { secondBook = id === 'second'; },
    __setReadingDelay: (key, delay) => { readingDelays.set(key, delay); },
    __readingStates: () => Object.fromEntries(readingStates),
    __scanNext: (enabled = true) => { scan = enabled; },
    __setOcrBehavior: (value) => { ocrBehavior = value; },
    __requestIndex: () => { const session = [...sessions.values()].at(-1); emit({ type: 'index_consent', conversationId: session.conversationId, documentFingerprint: scan ? 'fixture-scan' : 'fixture-book', estimatedDiskBytes: 1000 }); },
    __nativeExit: () => { fullscreen = false; focus = false; emitFocus(); },
    __setFullscreen: (value) => { fullscreen = value; },
    __focusState: focusState,
    __setRecentMissing: (missing) => { recentMissing = missing; },
    __setConversationMessages: (id, messages) => { const session = sessions.get(id); if (session) session.messages = messages; },
    __enableToolLayoutScenario: () => { toolLayoutScenario = true; },
    __getToolLayoutPhase: () => toolLayoutStep?.phase,
    __advanceToolLayoutScenario: () => toolLayoutStep?.resolve(),
    __failLatestTool: () => {
      const conversationId = state.sends.at(-1).conversationId;
      emit({ type: 'tool', conversationId, toolName: 'search_book', status: 'running' });
      emit({ type: 'tool', conversationId, toolName: 'search_book', status: 'failed' });
    },
    __getState: () => ({ ...state, sessionCount: sessions.size })
  };
  contextBridge.exposeInMainWorld('shuding', api);
}

const pdfPath = path.join(temporary, 'fixture.pdf');
const scanPath = path.join(temporary, 'scan.pdf');
const preload = path.join(temporary, 'preload.cjs');
fs.writeFileSync(pdfPath, createPdf());
const initialTheme = process.argv.find(a => a.startsWith('--theme='))?.slice(8) ?? 'paper';
fs.writeFileSync(preload, `(${installMockBridge.toString()})(${JSON.stringify(pdfPath)}, null, null, ${positionOnly}, ${JSON.stringify(initialTheme)});`);

app.whenReady().then(async () => {
  const window = new BrowserWindow({ width: 1320, height: 900, show: toolLayoutOnly || appDesignOnly || focusOcrOnly || positionOnly, webPreferences: { preload, contextIsolation: true, sandbox: false, backgroundThrottling: !(toolLayoutOnly || appDesignOnly || focusOcrOnly || positionOnly) } });
  const errors = [];
  window.webContents.on('console-message', (event) => { if (event.level === 'error') errors.push(event.message); });
  const evaluate = (code) => window.webContents.executeJavaScript(code, true);
  const waitFor = async (code) => {
    const deadline = Date.now() + 12_000;
    while (Date.now() < deadline) {
      if (await evaluate(code)) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`Timed out: ${code}`);
  };
  const clickText = (text) => evaluate(`(() => { const button = [...document.querySelectorAll('button')].find(button => button.textContent.trim() === ${JSON.stringify(text)}); if (!button) throw new Error('Missing button'); button.click(); })()`);
  const enter = (text) => evaluate(`(() => { const input = document.querySelector('textarea[aria-label="向 AI 提问"]'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, ${JSON.stringify(text)}); input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
  const draft = (text) => evaluate(`(() => { const input = document.querySelector('textarea[aria-label="向 AI 提问"]'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, ${JSON.stringify(text)}); input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  // Sample rendered geometry throughout each transition, not only once animations settle.
  const sampleToolLayout = () => evaluate(`new Promise((resolve, reject) => {
    const samples = [];
    const start = performance.now();
    const timeout = setTimeout(() => reject(new Error('Tool layout sampling stopped receiving animation frames')), 3000);
    const rect = element => { const { top, right, bottom, left, width, height } = element.getBoundingClientRect(); return { top, right, bottom, left, width, height }; };
    const sample = () => {
      const card = document.querySelector('.conversation-tool-activity');
      const messages = document.querySelector('.conversation-messages');
      if (card) samples.push({
        card: rect(card),
        viewport: { width: innerWidth, height: innerHeight },
        cardRows: getComputedStyle(card).gridTemplateRows,
        cardScrollHeight: card.scrollHeight,
        children: [...card.querySelectorAll('.conversation-tool-activity-heading, .conversation-tool-activity-item')].filter(element => element.getClientRects().length > 0).map(rect),
        next: card.nextElementSibling ? rect(card.nextElementSibling) : null,
        scrollWidth: messages.scrollWidth,
        clientWidth: messages.clientWidth
      });
      if (performance.now() - start < 450) requestAnimationFrame(sample);
      else { clearTimeout(timeout); resolve(samples); }
    };
    requestAnimationFrame(sample);
  })`);
  const assertToolLayout = (samples, phase) => {
    assert.ok(samples.length > 0, `${phase}: tool card must be rendered`);
    for (const sample of samples) {
      for (const child of sample.children) {
        assert.ok(child.left >= sample.card.left - 1 && child.right <= sample.card.right + 1 && child.top >= sample.card.top - 1 && child.bottom <= sample.card.bottom + 1,
          `${phase}: tool content must stay inside its background: ${JSON.stringify(sample)}`);
        if (sample.next) assert.ok(child.bottom <= sample.next.top + 1, `${phase}: tools must not overlap the answer: ${JSON.stringify(sample)}`);
      }
      assert.ok(sample.scrollWidth <= sample.clientWidth + 1, `${phase}: tools must not force horizontal scrolling`);
    }
  };
  const dragScreenshot = (yOffset) => evaluate(`(() => {
    const page = document.querySelector('.page-surface .page-frame');
    const rect = page.getBoundingClientRect();
    const start = { x: rect.left + 32, y: rect.top + ${yOffset} };
    const end = { x: rect.left + Math.min(220, rect.width - 20), y: rect.top + ${yOffset + 100} };
    page.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: start.x, clientY: start.y }));
    document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: end.x, clientY: end.y }));
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: end.x, clientY: end.y }));
  })()`);
  const runToolLayoutRegression = async () => {
    // The initial window may be clamped to the Xvfb display work area. Exercise
    // named content viewport sizes explicitly, independent of desktop scaling.
    window.setContentSize(1320, 900);
    await waitFor(`window.innerWidth === 1320`);
    const frames = [];
    const frameDirectory = process.env.SHUDING_UI_FRAMES;
    const recordingStart = Date.now();
    if (frameDirectory) {
      fs.mkdirSync(frameDirectory, { recursive: true });
      window.webContents.beginFrameSubscription(false, (frame) => {
        const elapsed = Date.now() - recordingStart;
        if (frames.length >= 16 || (frames.length && elapsed - frames.at(-1).elapsed < 24)) return;
        const file = `drawer-${String(frames.length).padStart(2, '0')}-${elapsed}ms.png`;
        fs.writeFileSync(path.join(frameDirectory, file), frame.toPNG());
        frames.push({ elapsed, file });
      });
    }
    await clickText('问 AI');
    await waitFor(`document.querySelector('textarea[aria-label="向 AI 提问"]') !== null`);
    if (frameDirectory) {
      await new Promise((resolve) => setTimeout(resolve, 350));
      window.webContents.endFrameSubscription();
      fs.writeFileSync(path.join(frameDirectory, 'frames.json'), JSON.stringify(frames, null, 2));
      assert.ok(frames.length >= 3, 'capture presentation frames for a visual motion review');
    }
    assert.equal(await evaluate(`matchMedia('(prefers-reduced-motion: reduce)').matches`), reducedMotion);
    // Rapid tab changes must never leave two flex panels sharing the drawer.
    await evaluate(`(() => {
      const tabs = [...document.querySelectorAll('.ai-view-tab')];
      for (let index = 0; index < 12; index += 1) {
        tabs[index % 2 ? 0 : 1].click();
      }
    })()`);
    await waitFor(`document.querySelector('textarea[aria-label="向 AI 提问"]') !== null`);
    assert.equal(await evaluate(`document.querySelectorAll('.ai-view-panel').length`), 1);
    // Reverse the drawer while it is exiting, before its 240ms animation settles.
    await clickText('问 AI');
    await new Promise((resolve) => setTimeout(resolve, 60));
    await clickText('问 AI');
    await waitFor(`document.querySelector('textarea[aria-label="向 AI 提问"]') !== null`);
    assert.equal(await evaluate(`document.querySelectorAll('.drawer').length`), 1);
    assert.equal(await evaluate(`getComputedStyle(document.querySelector('.drawer-scrim')).display`), 'none', 'desktop book remains available beside the assistant');
    assert.ok(await evaluate(`document.querySelector('.reader').getBoundingClientRect().right <= document.querySelector('.drawer').getBoundingClientRect().left + 1`), 'desktop panels must not cover the book');
    assert.ok(await evaluate(`(() => {
      const navigation = document.querySelector('.topbar-left').getBoundingClientRect();
      const actions = document.querySelector('.topbar-actions').getBoundingClientRect();
      return actions.top >= navigation.bottom - 1 || actions.left >= navigation.right - 1;
    })()`), 'docked-reader controls must wrap before overlapping page navigation');
    await evaluate(`window.shuding.__enableToolLayoutScenario()`);
    for (const [width, height] of [[1320, 900], [520, 560], [360, 560]]) {
      window.setContentSize(width, height);
      await waitFor(`window.innerWidth === ${width} && window.innerHeight === ${height}`);
      await enter('验证多工具调用与长回答布局');
      for (const phase of ['first-tool', 'wrapped-tools', 'rollover', 'streaming', 'streaming-more']) {
        await waitFor(`window.shuding.__getToolLayoutPhase() === ${JSON.stringify(phase)}`);
        if (phase === 'first-tool') {
          assert.equal(await evaluate(`document.querySelector('.conversation-tool-activity').open`), false, 'tool detail starts collapsed');
          assert.ok(await evaluate(`document.querySelector('.conversation-tool-activity').getBoundingClientRect().height <= 56`), 'waiting state has a compact, stable footprint');
          assertToolLayout(await sampleToolLayout(), `${width}x${height} collapsed`);
          await evaluate(`(() => {
            window.__toolCard = document.querySelector('.conversation-tool-activity');
            window.__userBubble = [...document.querySelectorAll('.conversation-message.user')].at(-1);
            window.__toolCard.querySelector('summary').focus();
          })()`);
          window.focus();
          window.webContents.focus();
          await evaluate(`window.__toolCard.querySelector('summary').focus()`);
          assert.equal(await evaluate(`document.activeElement === window.__toolCard.querySelector('summary')`), true);
          window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
          window.webContents.sendInputEvent({ type: 'char', keyCode: '\r' });
          window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
          await waitFor(`document.querySelector('.conversation-tool-activity').open`);
        }
        assert.equal(await evaluate(`document.querySelector('.conversation-tool-activity').open`), true, 'operation updates must respect explicit disclosure');
        if (phase === 'streaming') {
          await evaluate(`new Promise(resolve => requestAnimationFrame(() => {
            const list = document.querySelector('.conversation-messages');
            list.scrollTop = 0;
            list.dispatchEvent(new Event('scroll'));
            window.__streamingBubble = document.querySelector('.conversation-message.streaming');
            requestAnimationFrame(resolve);
          }))`);
        }
        if (phase === 'streaming-more') {
          assert.equal(await evaluate(`document.querySelector('.conversation-message.streaming') === window.__streamingBubble`), true);
          assert.ok(await evaluate(`document.querySelector('.conversation-messages').scrollTop < 2`), 'streaming must not pull a reader back to the bottom');
          await evaluate(`window.__answerTop = window.__streamingBubble.querySelector('.markdown-body').getBoundingClientRect().top`);
        }
        assertToolLayout(await sampleToolLayout(), `${width}x${height} ${phase}`);
        await evaluate(`window.shuding.__advanceToolLayoutScenario()`);
      }
      await waitFor(`!document.querySelector('.conversation-message.streaming') && document.querySelector('.tool-activity-title')?.textContent === '处理记录'`);
      assertToolLayout(await sampleToolLayout(), `${width}x${height} completed`);
      assert.equal(await evaluate(`document.querySelector('.conversation-tool-activity') === window.__toolCard && window.__toolCard.open`), true, 'saved message IDs must not remount or collapse the tool record');
      assert.equal(await evaluate(`[...document.querySelectorAll('.conversation-message.user')].at(-1) === window.__userBubble`), true, 'the optimistic question should persist as one visible message');
      assert.equal(await evaluate(`[...document.querySelectorAll('.conversation-message.assistant')].at(-1) === window.__streamingBubble`), true, 'the streamed answer must become the saved answer in place');
      assert.ok(await evaluate(`Math.abs(window.__streamingBubble.querySelector('.markdown-body').getBoundingClientRect().top - window.__answerTop) < 2`), 'completion must not shift the passage the user is reading');
      assert.ok(await evaluate(`document.querySelector('.conversation-messages').scrollTop < 2`), 'completion must preserve a reader’s scroll position');
      assert.equal(await evaluate(`getComputedStyle(window.__streamingBubble).transform`), 'none', 'reading text must not inherit layout transforms');
      assert.ok(await evaluate(`parseFloat(getComputedStyle(window.__streamingBubble.querySelector('h2')).fontSize) > parseFloat(getComputedStyle(window.__streamingBubble.querySelector('p')).fontSize)`), 'answer headings must retain hierarchy above readable body text');
      if (reducedMotion) assert.ok(await evaluate(`[...document.getAnimations()].every(animation => animation.effect.getTiming().duration <= 1)`), 'reduced motion must remove sustained and spatial animation');
      assert.equal(await evaluate(`document.querySelectorAll('.conversation-tool-activity-item').length`), 8, 'keep only the latest eight tools after rollover');
      if (process.env.SHUDING_UI_SCREENSHOT) {
        await evaluate(`new Promise(resolve => requestAnimationFrame(() => {
          const list = document.querySelector('.conversation-messages');
          const card = document.querySelector('.conversation-tool-activity');
          list.scrollTop += card.getBoundingClientRect().top - list.getBoundingClientRect().top - 8;
          list.dispatchEvent(new Event('scroll'));
          requestAnimationFrame(resolve);
        }))`);
        const screenshot = process.env.SHUDING_UI_SCREENSHOT.replace(/\.png$/, '') + `-${width}x${height}.png`;
        fs.writeFileSync(screenshot, (await window.webContents.capturePage()).toPNG());
        await evaluate(`window.__toolCard.querySelector('summary').click()`);
        fs.writeFileSync(screenshot.replace('.png', '-collapsed.png'), (await window.webContents.capturePage()).toPNG());
      }
    }
    await evaluate(`(() => { window.__toolCard.open = false; window.shuding.__failLatestTool(); })()`);
    await waitFor(`document.querySelector('.tool-activity-title').textContent.includes('未完成')`);
    assert.equal(await evaluate(`document.querySelector('.conversation-tool-activity').open`), false, 'failure remains visible without overriding the disclosure choice');
    assert.equal(await evaluate(`document.querySelector('.conversation-tool-activity').classList.contains('failed')`), true);
    await enter('取消生成时，应当停止显示工作中的动画');
    await waitFor(`window.shuding.__getToolLayoutPhase() === 'first-tool'`);
    await clickText('停止生成');
    await waitFor(`document.querySelector('.tool-activity-title')?.textContent === '处理已停止'`);
    assert.equal(await evaluate(`document.querySelectorAll('.conversation-tool-activity-heading > .tool-activity-mark.running').length`), 0, 'stopping the request must also stop the activity indicator');
  };
  const runAppDesignRegression = async () => {
    const output = process.env.SHUDING_APP_SCREENSHOTS || '/tmp/shuding-app-ui';
    fs.mkdirSync(output, { recursive: true });
    const capture = async (name) => {
      await new Promise((resolve) => setTimeout(resolve, 280));
      fs.writeFileSync(path.join(output, `${name}.png`), (await window.webContents.capturePage()).toPNG());
    };
    const click = (selector) => evaluate(`(() => { const button = document.querySelector(${JSON.stringify(selector)}); if (!button) throw new Error('Missing selector: ' + ${JSON.stringify(selector)}); button.click(); })()`);
    const setValue = (selector, value) => evaluate(`(() => {
      const field = document.querySelector(${JSON.stringify(selector)});
      const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, 'value').set.call(field, ${JSON.stringify(value)});
      field.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    const escape = () => { window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' }); };
    const assertToolbar = async (label) => {
      const invalid = await evaluate(`(() => {
        const header = document.querySelector('.topbar').getBoundingClientRect();
        const elements = [...document.querySelectorAll('.topbar button, .topbar input, .topbar select')].filter(element => element.getClientRects().length);
        const outside = elements.filter(element => { const r = element.getBoundingClientRect(); return r.left < header.left - 1 || r.right > header.right + 1 || r.bottom > header.bottom + 1; });
        const overlaps = elements.filter((element, index) => elements.slice(index + 1).some(other => {
          const a = element.getBoundingClientRect(), b = other.getBoundingClientRect();
          return Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
        }));
        return [...outside, ...overlaps].map(element => element.getAttribute('aria-label') || element.textContent);
      })()`);
      assert.deepEqual(invalid, [], `${label}: every toolbar control stays visible without overlap`);
    };
    window.setContentSize(1320, 900);
    await waitFor('innerWidth === 1320');
    assert.equal(await evaluate(`document.body.innerText.includes('本地阅读与研究工作区') || document.body.innerText.includes('点击按钮后')`), false);
    assert.equal(await evaluate(`document.querySelector('.recent-documents')`), null);
    await capture('01-library-empty');
    await click('.empty-open-button');
    await waitFor(`document.querySelectorAll('[data-page-index="0"] .text-layer span').length >= 2 && document.querySelector('.recent-document.active') !== null`);
    await assertToolbar('desktop reader');
    await capture('02-reader');
    await evaluate(`(() => { const select = document.querySelector('.zoom-controls select'); select.value = '1'; select.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await waitFor(`document.querySelector('.zoom-controls select').selectedOptions[0].text === '100%'`);
    await click('button[aria-label="设置"]');
    await waitFor(`document.activeElement?.closest('.settings-modal') !== null`);
    await click('#settings-tab-ai');
    await setValue('.ai-settings-panel input:not([type="url"]):not([type="password"])', 'local-reading-model');
    await click('.settings-save-row button');
    await waitFor(`document.querySelector('.settings-save-status')?.textContent === '已保存'`);
    assert.equal((await evaluate('window.shuding.__getState()')).settingsSaves[0].modelId, 'local-reading-model');
    assert.equal(Object.hasOwn((await evaluate('window.shuding.__getState()')).settingsSaves[0], 'apiKey'), false, 'blank key preserves stored credentials');
    await capture('03-settings');
    await click('.settings-shortcuts summary');
    await capture('04-shortcuts');
    // Tab wraps within the modal; Escape returns focus to its original entry.
    await evaluate(`(() => { const dialog = document.querySelector('.settings-modal'); dialog.querySelector('.settings-shortcuts summary').focus(); dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true })); })()`);
    assert.equal(await evaluate(`document.activeElement?.closest('.settings-modal') !== null`), true);
    escape();
    await waitFor(`document.querySelector('.settings-modal') === null && document.activeElement?.getAttribute('aria-label') === '设置'`);
    await click('button[aria-label="标注"]');
    await waitFor(`document.querySelector('.annotation-panel .empty-state') !== null`);
    await capture('05-annotations-empty');
    await click('button[aria-label="笔记"]');
    await waitFor(`document.querySelector('.note-empty-state') !== null`);
    assert.equal(await evaluate(`document.querySelector('.add-note-button')`), null, 'no disabled action requiring an undisclosed selection');
    await capture('06-notes-empty');
    escape();
    await waitFor(`document.querySelector('.drawer') === null`);
    // Create two actual notes through text selection and the real editor.
    for (let index = 0; index < 2; index += 1) {
      await evaluate(`(() => {
        const span = document.querySelectorAll('[data-page-index="0"] .text-layer span')[${index}];
        const range = document.createRange(); range.selectNodeContents(span);
        const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
        span.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      })()`);
      await waitFor(`document.querySelector('.selection-action-bar') !== null`);
      await click('.selection-action-bar button:nth-child(3)');
      await waitFor(`document.querySelector('textarea[aria-label="笔记内容"]') !== null`);
      await setValue('textarea[aria-label="笔记内容"]', index ? '把误差和停止条件放在一起检查，避免只看相邻迭代值。' : '先理解定义，再用一个最小例子验证输入与输出。');
      if (index === 0) await capture('07-note-editor');
      await click('.note-editor-actions .primary');
      await waitFor(`window.shuding.__getState().notes.length === ${index + 1} && document.querySelector('.note-editor') === null`);
      await clickText('全部笔记');
      await waitFor(`document.querySelectorAll('.note-card').length === ${index + 1}`);
      if (index === 0) { escape(); await waitFor(`document.querySelector('.drawer') === null`); }
    }
    await capture('08-all-book-notes');
    await click('.note-source');
    await waitFor(`document.querySelectorAll('.note-card').length === 1 && document.querySelector('.quote-context') !== null`);
    await clickText('添加笔记');
    assert.equal(await evaluate(`document.querySelector('textarea[aria-label="笔记内容"]').value`), '', 'adding a note must not duplicate the previous note');
    await clickText('取消');
    await clickText('全部笔记');
    await click('.note-card-delete');
    await waitFor(`document.querySelector('[role="alertdialog"]') !== null`);
    escape();
    await waitFor(`document.querySelector('[role="alertdialog"]') === null`);
    assert.equal(await evaluate(`document.querySelectorAll('.note-card').length`), 2, 'cancelling deletion retains the notes view');
    await click('button[aria-label="标注"]');
    await capture('09-annotations');
    escape();
    await waitFor(`document.querySelector('.drawer') === null`);
    await evaluate(`window.shuding.__setRecentMissing(true)`);
    await click('.recent-document');
    await waitFor(`document.querySelector('.document-open-error') !== null`);
    assert.equal(await evaluate(`document.querySelector('.doc-title').textContent`), 'Reading fixture');
    await capture('10-missing-file');
    await click('button[aria-label="关闭打开错误"]');
    await evaluate(`window.shuding.__setRecentMissing(false)`);
    for (const [width, height] of [[980, 740], [760, 700], [520, 640], [360, 560]]) {
      window.setContentSize(width, height);
      await waitFor(`innerWidth === ${width}`);
      await new Promise((resolve) => setTimeout(resolve, 150));
      await assertToolbar(`${width}px reader`);
      await evaluate(`(() => { const select = document.querySelector('.zoom-controls select'); select.value = 'width'; select.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      await waitFor(`(() => { const page = document.querySelector('.page-frame').getBoundingClientRect(); const surface = document.querySelector('.page-surface'); const style = getComputedStyle(surface); return page.width <= surface.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) + 1; })()`);
      await capture(`11-reader-${width}`);
      await click('button[aria-label="设置"]');
      await waitFor(`document.querySelector('.settings-modal') !== null`);
      await capture(`12-settings-${width}`);
      escape();
      await waitFor(`document.querySelector('.settings-modal') === null`);
      if (width <= 760) {
        await click('.sidebar-toggle');
        await waitFor(`document.querySelector('.library-scrim') !== null`);
        assert.equal(await evaluate(`document.querySelector('.recent-document') !== null`), true);
        await capture(`13-library-${width}`);
        await click('.recent-document');
        await waitFor(`document.querySelector('.library-scrim') === null`);
      }
    }
    await click('.sidebar-toggle');
    await waitFor(`document.querySelector('.library-scrim') !== null`);
    await evaluate(`window.shuding.__setRecentMissing(true)`);
    await click('.recent-document');
    await click('.library-scrim');
    await waitFor(`document.querySelector('.document-open-error') !== null`);
    assert.ok(await evaluate(`document.querySelector('.document-open-error').getBoundingClientRect().top >= document.querySelector('.topbar').getBoundingClientRect().bottom - 1`), 'file errors leave the compact toolbar available');
    await capture('14-missing-file-360');
    console.log(`App design UI passed: empty library, direct recents, settings save/focus, native zoom, note creation/sources/all notes, delete cancellation, missing file recovery, toolbar containment and compact library at four widths. Screenshots: ${output}`);
  };
  const runFocusOcrRegression = async () => {
    const output = '/tmp/shuding-focus-ocr';
    fs.mkdirSync(output, { recursive: true });
    const click = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
    const capture = async (name) => { await new Promise((resolve) => setTimeout(resolve, 220)); fs.writeFileSync(path.join(output, `${name}.png`), (await window.webContents.capturePage()).toPNG()); };
    const escape = () => evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    const setValue = (selector, value) => evaluate(`(() => { const field = document.querySelector(${JSON.stringify(selector)}); Object.getOwnPropertyDescriptor(field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value').set.call(field, ${JSON.stringify(value)}); field.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    const focusEnter = async () => { await click('.focus-enter'); await waitFor(`document.querySelector('.shell.focus-mode') !== null`); };
    const focusExit = async () => { await click('.focus-exit'); await waitFor(`document.querySelector('.shell.focus-mode') === null`); };
    window.setContentSize(1320, 900);
    await clickText('问 AI');
    await waitFor(`document.querySelector('textarea[aria-label="向 AI 提问"]') !== null`);
    await draft('保留这段提问草稿');
    await evaluate(`(() => { const root = document.querySelector('.page-surface'); root.scrollTop = 180; window.__focusPage = document.querySelector('.page-canvas'); window.__focusOffset = root.scrollTop - document.querySelector('.page-frame').offsetTop; })()`);
    await focusEnter();
    assert.deepEqual(await evaluate(`window.shuding.__focusState()`), { enabled: true, fullscreen: true });
    assert.equal(await evaluate(`getComputedStyle(document.querySelector('.sidebar')).display`), 'none');
    assert.equal(await evaluate(`getComputedStyle(document.querySelector('.topbar')).display`), 'none');
    assert.equal(await evaluate(`window.__focusPage === document.querySelector('.page-canvas')`), true, 'focus keeps the rendered PDF mounted');
    await waitFor(`Math.abs(document.querySelector('.page-surface').scrollTop - document.querySelector('.page-frame').offsetTop - window.__focusOffset) < 2`);
    await capture('focus-desktop');
    await click('.focus-bar button[aria-label="笔记"]');
    await waitFor(`document.querySelector('.drawer[aria-label="笔记"]') !== null`);
    await escape();
    await waitFor(`document.querySelector('.drawer') === null`);
    assert.equal(await evaluate(`document.querySelector('.shell.focus-mode') !== null`), true, 'Escape closes a transient panel before leaving focus');
    await escape();
    await waitFor(`document.querySelector('.shell.focus-mode') === null && document.querySelector('textarea[aria-label="向 AI 提问"]')?.value === '保留这段提问草稿'`);
    assert.equal((await evaluate(`window.shuding.__focusState()`)).fullscreen, false);
    await focusEnter();
    await evaluate(`window.shuding.__nativeExit()`);
    await waitFor(`document.querySelector('.shell.focus-mode') === null`);
    await evaluate(`window.shuding.__setFullscreen(true)`);
    await focusEnter(); await focusExit();
    assert.equal((await evaluate(`window.shuding.__focusState()`)).fullscreen, true, 'preserve a preexisting fullscreen window');
    await evaluate(`window.shuding.__setFullscreen(false)`);
    await clickText('分屏');
    await waitFor(`document.querySelector('.pinned-pane') !== null`);
    await focusEnter();
    assert.equal(await evaluate(`getComputedStyle(document.querySelector('.pinned-pane')).display`), 'none');
    await focusExit();
    assert.notEqual(await evaluate(`getComputedStyle(document.querySelector('.pinned-pane')).display`), 'none', 'restore the reference pane');
    await click('.topbar button[aria-label="退出分屏"]');
    window.setContentSize(360, 600);
    await waitFor('innerWidth === 360');
    await focusEnter();
    assert.equal(await evaluate(`(() => { const r = document.querySelector('.focus-bar').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; })()`), true);
    await capture('focus-narrow');
    await focusExit();
    window.setContentSize(1320, 900);
    await waitFor('innerWidth === 1320');
    await evaluate(`window.shuding.__scanNext()`);
    await click('.library-open-button');
    await waitFor(`document.querySelector('.doc-title')?.textContent === 'Scanned fixture' && document.querySelector('[data-page-index="0"] .text-layer span')?.textContent === 'A native text page.'`);
    assert.equal((await evaluate('window.shuding.__getState()')).ocrCalls.length, 0, 'native pages do not start OCR');
    await setValue('input[aria-label="当前页码"]', '2');
    await evaluate(`document.querySelector('input[aria-label="当前页码"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
    await waitFor(`document.querySelector('.ocr-status')?.textContent.includes('本页为扫描页')`);
    await capture('scan-before');
    await evaluate(`window.shuding.__setOcrBehavior('slow')`);
    await click('.ocr-status button');
    await waitFor(`document.querySelector('.ocr-status progress') !== null && window.shuding.__getState().ocrCalls.length === 1`);
    await capture('scan-progress');
    await click('.ocr-status button');
    await waitFor(`!document.querySelector('.ocr-status progress') && window.shuding.__getState().ocrCancelled.length > 0`);
    assert.equal(await evaluate(`document.querySelector('.text-layer[data-ocr="true"]')`), null);
    await evaluate(`window.shuding.__setOcrBehavior('fail')`);
    await click('.ocr-status button');
    await waitFor(`document.querySelector('.ocr-status.is-error')?.textContent.includes('识别资源下载失败')`);
    await evaluate(`window.shuding.__setOcrBehavior('success')`);
    await click('.ocr-status button');
    await waitFor(`document.querySelectorAll('[data-page-index="1"] .text-layer[data-ocr="true"] span').length === 4`);
    await capture('scan-recognized');
    await evaluate(`(() => { const layer = document.querySelector('[data-page-index="1"] .text-layer'); const spans = layer.querySelectorAll('span'); const range = document.createRange(); range.setStart(spans[0].firstChild, 0); range.setEnd(spans[3].firstChild, spans[3].firstChild.length - 1); const s = window.getSelection(); s.removeAllRanges(); s.addRange(range); spans[0].dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); })()`);
    await waitFor(`document.querySelector('.selection-action-bar') !== null`);
    await clickText('添加笔记');
    await waitFor(`document.querySelector('.note-editor textarea') !== null`);
    await setValue('.note-editor textarea', '扫描页也能记录笔记');
    await clickText('保存笔记');
    await waitFor(`window.shuding.__getState().notes.length === 1`);
    assert.equal((await evaluate('window.shuding.__getState()')).highlights[0].kind, 'ocr');
    assert.equal((await evaluate('window.shuding.__getState()')).highlights[0].quote, 'A scanned supporting sentence.');
    await click('.topbar button[aria-label="问 AI"]');
    await waitFor(`document.querySelector('textarea[aria-label="向 AI 提问"]') !== null`);
    await enter('解释扫描页的内容');
    await waitFor(`window.shuding.__getState().sends.length === 1 && !document.querySelector('.conversation-message.streaming')`);
    assert.match((await evaluate('window.shuding.__getState()')).sends[0].readingContext.quote, /scanned supporting sentence/);
    await evaluate(`window.shuding.__requestIndex()`);
    await waitFor(`document.querySelector('.book-index-consent') !== null`);
    await clickText('准备全书');
    await waitFor(`window.shuding.__getState().indexedChunks.length >= 2`);
    assert.ok((await evaluate('window.shuding.__getState()')).indexedChunks.some(chunk => chunk.pageIndex === 1 && chunk.text.includes('scanned supporting sentence')), 'book indexing includes recognized scan text');
    const recognizedCalls = (await evaluate('window.shuding.__getState()')).ocrCalls.length;
    await evaluate(`window.__previousScanLayer = document.querySelector('[data-page-index="0"] .text-layer')`);
    await click('.library-open-button');
    await waitFor(`document.querySelector('[data-page-index="0"] .text-layer') !== window.__previousScanLayer && document.querySelector('[data-page-index="0"] .text-layer span') !== null`);
    await setValue('input[aria-label="当前页码"]', '2');
    await evaluate(`document.querySelector('input[aria-label="当前页码"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
    await waitFor(`document.querySelector('[data-page-index="1"] .text-layer[data-ocr="true"] span') !== null`);
    await waitFor(`document.querySelector('input[aria-label="当前页码"]')?.value === '2' && document.querySelector('.ocr-status')?.textContent.includes('已识别文字')`);
    assert.equal((await evaluate('window.shuding.__getState()')).ocrCalls.length, recognizedCalls, 'reopening a scanned book uses saved OCR');
    await focusEnter(); await capture('scan-focus'); await focusExit();
    await waitFor(`document.querySelector('input[aria-label="当前页码"]')?.value === '2' && document.querySelector('.ocr-status') !== null`);
    await evaluate(`window.shuding.__setOcrBehavior('slow')`);
    await click('.ocr-status button');
    await waitFor(`document.querySelector('.ocr-status progress') !== null`);
    await evaluate(`window.shuding.__scanNext(false)`);
    await click('.library-open-button');
    await waitFor(`document.querySelector('.doc-title')?.textContent === 'Reading fixture' && document.querySelector('[data-page-index="0"] .text-layer span') !== null`);
    assert.equal(await evaluate(`document.querySelector('.text-layer[data-ocr="true"]')`), null, 'document switches never publish OCR into the new book');
    assert.equal(await evaluate(`document.querySelector('.ocr-status progress')`), null);
    console.log('Focus/OCR UI passed: automatic fullscreen, OS exit, prior fullscreen, reading/draft/split restoration, narrow view, mixed PDF detection, cancellation, retry, OCR selection, notes, AI, cache reuse.');
  };
  const runPositionRegression = async () => {
    const output = '/tmp/shuding-reading-position'; fs.mkdirSync(output, { recursive: true });
    const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
    const absent = () => evaluate(`!document.querySelector('.reading-progress-footer,.page-read-marker,.reading-map-popover,.reading-achievement,.book-progress-track')`);
    await waitFor(`window.shuding.__readingState('fixture-book')?.currentPage === 1`);
    assert.equal(await absent(), true, 'book progress UI has been removed');
    await evaluate(`document.querySelector('.page-surface').scrollTop = document.querySelector('.page-surface').scrollHeight`);
    await waitFor(`window.shuding.__readingState('fixture-book')?.currentPage === 2 && window.shuding.__readingState('fixture-book').scrollTop > 0`);
    const first = await evaluate(`window.shuding.__readingState('fixture-book')`);
    assert.equal(Object.hasOwn(first, 'progress'), false);
    assert.equal(Object.hasOwn(first, 'readCount'), false);
    await evaluate(`window.shuding.__openNextBook('second')`); await click('.library-open-button');
    await waitFor(`document.querySelector('.doc-title')?.textContent === 'Another fixture' && window.shuding.__readingState('fixture-second')?.currentPage === 1`);
    await evaluate(`document.querySelector('.page-surface').scrollTop = 180`);
    await waitFor(`window.shuding.__readingState('fixture-second')?.scrollTop >= 170`);
    await evaluate(`window.shuding.__openNextBook('first')`); await click('.library-open-button');
    await waitFor(`document.querySelector('.doc-title')?.textContent === 'Reading fixture' && Math.abs(document.querySelector('.page-surface').scrollTop - ${first.scrollTop}) < 8`);
    await waitFor(`document.querySelector('.page-frame[data-page-index="1"][data-rendered="true"]') !== null`);
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.ok(await evaluate(`Math.abs(document.querySelector('.page-surface').scrollTop - ${first.scrollTop}) < 8`), 'restored position stays stable after painting');
    assert.equal(await evaluate(`window.shuding.__readingState('fixture-book').currentPage`), 2);
    assert.ok((await evaluate(`window.shuding.__readingState('fixture-second').scrollTop`)) >= 170, 'books retain independent resume bookmarks');
    assert.equal(await evaluate(`window.shuding.listRecentDocuments().then(rows => rows.every(row => !Object.hasOwn(row, 'readingProgress')))`), true);
    fs.writeFileSync(path.join(output,'01-reader.png'),(await window.webContents.capturePage()).toPNG());
    await click('.focus-enter'); await waitFor(`!!document.querySelector('.shell.focus-mode')`);
    assert.equal(await absent(), true);
    assert.ok(await evaluate(`document.querySelector('.page-surface').getBoundingClientRect().bottom >= innerHeight - 1`), 'reading canvas uses the space formerly reserved for the footer');
    window.setContentSize(390, 760); await waitFor(`innerWidth === 390`);
    await new Promise(resolve => setTimeout(resolve, 250));
    fs.writeFileSync(path.join(output,'02-narrow-focus.png'),(await window.webContents.capturePage()).toPNG());
    assert.equal(await absent(), true);
    console.log('Reading position UI passed: no progress widgets, independent PDF resume bookmarks, reopen restoration, full-height canvas and narrow focus mode.');
  };
  let exitCode = 0;
  try {
    if (focusOcrOnly) {
      await window.loadURL('about:blank');
      const scan = await evaluate(`(() => { const canvas = document.createElement('canvas'); canvas.width = 840; canvas.height = 1120; const c = canvas.getContext('2d'); c.fillStyle = '#fff'; c.fillRect(0, 0, 840, 1120); c.font = '32px "DejaVu Sans"'; c.fillStyle = '#222'; const words = []; let x = 80; for (const text of ['A', 'scanned', 'supporting', 'sentence.']) { const width = c.measureText(text).width; c.fillText(text, x, 160); words.push({ text, confidence: 96, line: 0, rect: { x: x / 840, y: 134 / 1120, width: width / 840, height: 32 / 1120 } }); x += width + c.measureText(' ').width; } return { png: canvas.toDataURL('image/png').split(',')[1], fixture: { version: 1, words, text: 'A scanned supporting sentence.', confidence: 96, languages: 'chi_sim+eng', width: 840, height: 1120, createdAt: new Date().toISOString() } }; })()`);
      fs.writeFileSync(scanPath, createMixedPdf(scan.png));
      fs.writeFileSync(preload, `(${installMockBridge.toString()})(${JSON.stringify(pdfPath)}, ${JSON.stringify(scanPath)}, ${JSON.stringify(scan.fixture)}, false, ${JSON.stringify(initialTheme)});`);
    }
    await window.loadFile(path.join(__dirname, '../out/renderer/index.html'));
    if (appDesignOnly) {
      await runAppDesignRegression();
      assert.equal(errors.length, 0, errors.join('\n'));
      return;
    }
    await clickText('打开书籍');
    await waitFor(`document.querySelectorAll('[data-page-index="0"] .text-layer span').length >= 2`);
    if (positionOnly) { await runPositionRegression(); assert.equal(errors.length, 0, errors.join('\n')); return; }
    if (focusOcrOnly) { await runFocusOcrRegression(); assert.equal(errors.length, 0, errors.join('\n')); return; }
    if (toolLayoutOnly) {
      await runToolLayoutRegression();
      assert.equal(errors.length, 0, errors.join('\n'));
      console.log(`Reading motion UI passed${reducedMotion ? ' (reduced motion)' : ''}: disclosure, stable streamed answers, scroll ownership, rapid tabs, desktop reading, and tool containment at three window sizes.`);
      return;
    }
    await clickText('截图');
    await waitFor(`document.querySelector('.page-surface.screenshot-selecting') !== null`);
    await dragScreenshot(42);
    await waitFor(`document.querySelector('.floating-screenshot') !== null`);
    await waitFor(`document.querySelector('.floating-screenshot img')?.naturalWidth > 0`);
    await clickText('截图');
    await dragScreenshot(180);
    await waitFor(`document.querySelectorAll('.floating-screenshot img').length === 2`);
    const screenshotWindows = await evaluate(`Array.from(document.querySelectorAll('.floating-screenshot')).map(window => ({ left: window.getBoundingClientRect().left, top: window.getBoundingClientRect().top, src: window.querySelector('img').src }))`);
    assert.notDeepEqual(screenshotWindows[0] && [screenshotWindows[0].left, screenshotWindows[0].top], screenshotWindows[1] && [screenshotWindows[1].left, screenshotWindows[1].top], 'multiple screenshots should open in separate windows');
    assert.ok(screenshotWindows.every((screenshot) => screenshot.src.startsWith('data:image/png;base64,')));
    await evaluate(`document.querySelectorAll('.floating-screenshot-close').forEach(button => button.click())`);
    await clickText('分屏');
    await waitFor(`document.querySelector('.main-pane') && document.querySelector('.pinned-pane')`);
    await evaluate(`document.querySelector('[aria-label="参考页下一页"]').click()`);
    await waitFor(`document.querySelector('.pinned-pane .pdf-pane-header').textContent.includes('第 2 页')`);
    assert.equal(await evaluate(`document.querySelector('.page-navigation input')?.value`), '1', 'reference-page navigation should not move the main reading pane');
    await evaluate(`document.querySelector('button[aria-label="下一页"]').click()`);
    await waitFor(`document.querySelector('.page-navigation input')?.value === '2'`);
    await clickText('退出分屏');
    await waitFor(`document.querySelector('.pinned-pane') === null && document.querySelector('.page-surface .page-frame') !== null`);
    await waitFor(`document.querySelector('[data-page-index="0"] .text-layer span') !== null`);
    await evaluate(`(() => { const span = document.querySelector('[data-page-index="0"] .text-layer span'); const range = document.createRange(); range.selectNodeContents(span); const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range); span.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); })()`);
    await waitFor(`document.querySelector('.selection-action-bar') !== null`);
    await clickText('解释一下');
    await waitFor(`document.querySelector('.answer-save-note') !== null && document.querySelector('.answer-save-note')?.disabled === false`);
    let state = await evaluate('window.shuding.__getState()');
    assert.equal(state.sends[0].readingContext.kind, 'selection');
    assert.equal(state.sends[0].readingContext.selectedSentence, 'An exact supporting sentence.');
    assert.ok(state.sends[0].readingContext.surroundingText.includes('Another sentence to ask about.'));
    assert.equal(state.highlights.length, 0);
    assert.equal(await evaluate(`document.body.textContent.includes('internal_tool_json')`), false);
    assert.equal(await evaluate(`document.querySelectorAll('.conversation-message.assistant:not(:has(.markdown-body))').length`), 0, 'textless tool-call assistant messages must not render as empty AI bubbles');
    assert.equal(await evaluate(`document.querySelectorAll('.conversation-tool-activity-item.completed').length`), 1, 'completed tool calls remain visible as compact activity');
    assert.equal(await evaluate(`document.querySelector('.conversation-tool-activity')?.textContent.includes('读取原文')`), true);
    await enter('请再举一个例子');
    await waitFor(`window.shuding.__getState().sends.length === 2 && document.querySelectorAll('.assistant-message-actions').length === 2 && document.querySelector('.answer-save-note')?.disabled === false`);
    state = await evaluate('window.shuding.__getState()');
    assert.equal(state.sessionCount, 1);
    assert.equal(state.sends[1].conversationId, state.sends[0].conversationId);
    assert.equal(state.sends[1].readingContext.kind, 'page');
    await clickText('存为笔记');
    await waitFor(`window.shuding.__getState().notes.length === 1`);
    state = await evaluate('window.shuding.__getState()');
    assert.equal(state.highlights.length, 1);
    assert.ok(state.highlights[0].normalizedRects.length > 0);
    assert.ok(state.highlights[0].normalizedRect.height < 0.15, 'save only the source passage, not an entire page');
    await evaluate(`(() => { const highlight = document.querySelector('.anchor-highlight'); const rect = highlight.getBoundingClientRect(); const options = { bubbles: true, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 }; highlight.dispatchEvent(new MouseEvent('mousedown', options)); highlight.dispatchEvent(new MouseEvent('mouseup', options)); })()`);
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal((await evaluate('window.shuding.__getState()')).openCalls.length, 1, 'clicking a highlight must not switch the discussion');
    await evaluate(`document.querySelector('button[aria-label="下一页"]').click()`);
    await waitFor(`document.querySelector('[data-page-index="1"] .text-layer span') !== null`);
    await evaluate(`(() => {
      navigator.mediaDevices.getUserMedia = async () => ({ getTracks: () => [{ stop() {} }] });
      window.AudioContext = class { constructor() { this.audioWorklet = { addModule: async () => {} }; this.destination = {}; } createMediaStreamSource() { return { connect() {}, disconnect() {} }; } close() { return Promise.resolve(); } };
      window.AudioWorkletNode = class { constructor() { this.port = { postMessage() {} }; } connect() {} disconnect() {} };
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyY', bubbles: true }));
    })()`);
    await waitFor(`document.querySelector('textarea[aria-label="向 AI 提问"]').value.includes('能举个例子吗')`);
    await evaluate(`window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyY', bubbles: true }))`);
    await waitFor(`window.shuding.__getState().sends.length === 3 && document.querySelector('.answer-save-note')?.disabled === false`);
    state = await evaluate('window.shuding.__getState()');
    assert.equal(state.sends[2].conversationId, state.sends[0].conversationId);
    assert.equal(state.sends[2].readingContext.pageIndex, 1);
    assert.equal(state.sends[2].readingContext.mode, 'voice-page');
    assert.ok(state.sends[2].content.includes('为什么这个定义成立？'));
    assert.ok(state.sends[2].content.includes('能举个例子吗？'), 'do not lose committed voice segments when the final chunk is empty');
    await clickText('问 AI');
    await clickText('问 AI');
    await waitFor(`document.querySelector('textarea[aria-label="向 AI 提问"]') !== null`);
    assert.equal((await evaluate('window.shuding.__getState()')).sessionCount, 1);
    await draft('原话题草稿');
    await clickText('新话题');
    await waitFor(`window.shuding.__getState().sessionCount === 2`);
    await waitFor(`document.querySelector('textarea[aria-label="向 AI 提问"]').value === ''`);
    await clickText('新话题');
    assert.equal((await evaluate('window.shuding.__getState()')).sessionCount, 2, 'reuse the empty new topic');
    await clickText('历史');
    await waitFor(`document.querySelectorAll('.session-item').length === 1`);
    await clickText('对话');
    await evaluate(`(() => { const span = [...document.querySelectorAll('[data-page-index="1"] .text-layer span')].find(span => span.textContent.includes('planets')); const node = span.firstChild; const start = node.textContent.indexOf('terrestrial'); const range = document.createRange(); range.setStart(node, start); range.setEnd(node, start + 'terrestrial'.length); const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range); span.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); })()`);
    await waitFor(`document.querySelector('.selection-action-bar') !== null`);
    await enter('翻译这个词');
    await waitFor(`window.shuding.__getState().sends.length === 4 && document.querySelector('.answer-save-note')?.disabled === false`);
    state = await evaluate('window.shuding.__getState()');
    assert.equal(state.sends[3].readingContext.quote, 'terrestrial');
    assert.equal(state.sends[3].readingContext.selectedSentence, 'The terrestrial planets have solid surfaces.', 'use the selected occurrence, not the earlier biological usage');
    await draft('新话题草稿');
    await evaluate(`window.shuding.__setResumeDelay('chat-1', 300)`);
    await clickText('历史');
    await waitFor(`document.querySelectorAll('.session-item').length === 2`);
    await evaluate(`(() => { const rows = [...document.querySelectorAll('.session-main')]; rows.find(row => !row.textContent.includes('翻译这个词')).click(); rows.find(row => row.textContent.includes('翻译这个词')).click(); })()`);
    await waitFor(`document.querySelector('textarea[aria-label="向 AI 提问"]')?.value === '新话题草稿'`);
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.equal(await evaluate(`document.querySelector('textarea[aria-label="向 AI 提问"]').value`), '新话题草稿', 'a slower earlier restore must not replace the last choice');
    await evaluate(`window.shuding.__setResumeDelay('chat-1', 0)`);
    await clickText('历史');
    await evaluate(`[...document.querySelectorAll('.session-main')].find(row => !row.textContent.includes('翻译这个词')).click()`);
    await waitFor(`document.querySelector('textarea[aria-label="向 AI 提问"]')?.value === '原话题草稿'`);
    await clickText('历史');
    await evaluate(`document.querySelector('.session-item.active .session-delete').click()`);
    await clickText('删除对话');
    await waitFor(`document.querySelector('textarea[aria-label="向 AI 提问"]')?.value === '新话题草稿'`);
    state = await evaluate('window.shuding.__getState()');
    assert.equal(state.sessionCount, 1);
    assert.equal(state.highlights.length, 1);
    assert.equal(state.notes.length, 1, 'deleting history preserves saved annotations');
    await evaluate(`window.shuding.__setConversationMessages('chat-2', Array.from({ length: 30 }, (_, index) => ({ id: 'long-' + index, role: index % 2 ? 'assistant' : 'user', content: ('第 ' + index + ' 轮对话内容。').repeat(8), createdAt: new Date().toISOString() })))`);
    await clickText('问 AI');
    await clickText('问 AI');
    await waitFor(`document.querySelector('.conversation-messages') !== null`);
    await waitFor(`(() => { const list = document.querySelector('.conversation-messages'); return list && list.scrollHeight - list.scrollTop - list.clientHeight < 5; })()`);
    await evaluate(`document.querySelector('.conversation-messages').scrollTop = 0`);
    await clickText('问 AI');
    await clickText('问 AI');
    await waitFor(`(() => { const list = document.querySelector('.conversation-messages'); return list && list.scrollHeight - list.scrollTop - list.clientHeight < 5; })()`);
    assert.equal(errors.length, 0, errors.join('\n'));
    console.log('Reading UI passed: continuous chat, notes, voice, exact selected sentence, empty topics, history restore races, per-chat drafts, and deletion fallback.');
  } catch (error) {
    exitCode = 1;
    console.error(error);
    console.error(errors.join('\n'));
    console.error(await evaluate(`({ viewport: [innerWidth, innerHeight], dpr: devicePixelRatio, screen: [screen.width, screen.height], reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches, focus: document.activeElement?.outerHTML.slice(0, 160) })`));
    console.error(await evaluate(`Array.from(document.querySelectorAll('.note-status.error')).map(element => element.textContent)`));
  } finally {
    window.destroy();
    fs.rmSync(temporary, { recursive: true, force: true });
    app.exit(exitCode);
  }
});
