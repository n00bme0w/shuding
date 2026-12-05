# Shuding (书钉)

[简体中文](README.zh-CN.md) | English

A local-first AI PDF / EPUB reader for serious book reading.

Shuding turns "select → ask → summarize → archive" into one workflow: select a passage, discuss it with an AI, then pin the resulting summary as a note back onto the original text.

## Features

- **High-quality PDF reading**
  - PDF.js rendering with high-DPI sharpness (internal render scale follows device pixel ratio)
  - Continuous vertical scrolling with zoom (25% – 400%)
  - Windowed rendering: only pages near the viewport are rendered, keeping memory stable during long sessions
- **Fullscreen focus mode**
  - PDF and EPUB enter native fullscreen with a compact control bar for navigation, notes, AI and exit
  - Restores panels, reference pages and reading position on exit; preserves a preexisting fullscreen window and follows OS fullscreen exits
- **Resume reading positions**
  - Restores PDF page, zoom and within-page position, and EPUB chapter/CFI bookmarks
  - Bookmarks remain independent per book and follow the content fingerprint when files move
- **Command palette and local plugins**
  - `Ctrl / ⌘ + I` opens bilingual command search with aliases and fuzzy input: `settings` / 设置, `focus` / 专注
  - Open panels and settings, preview themes, run OCR, or enter `plugins` to manage local extensions
  - Plugins contribute commands, native panels/settings, reader observations and private storage; enable, disable, reload and open their folders from Settings
  - The optional reading-progress plugin is disabled by default; enable it for per-unit status, a reading map and automatic completion achievements. See [the SDK guide](docs/plugins/README.md) and [runnable example](examples/plugins/hello-workbench/)
- **Extensible themes**
  - Paper, warm, dark, neon and aurora themes; live color/effect controls with independent per-theme settings
  - Author local `manifest.json` / `theme.css`, add custom settings controls and local image/font assets; imports and automatic file reload
  - Static or flowing accent colors, optional glow/glass/grid/aurora, reduced-motion support, EPUB paper/fonts and optional PDF display tones
  - Open Settings → Appearance; the theme folder and a starter theme are one click away. See [theme authoring](docs/themes/README.md) and [the example theme](examples/themes/afterglow/manifest.json)
- **Scanned PDF text recognition**
  - Detects native text per page; recognizes scanned pages locally in Chinese and English, including mixed PDFs
  - Recognized text supports selection, copy, highlights, notes and AI context; sparse native page numbers no longer suppress body OCR
  - Prepare the whole book from the compact reader status or the bilingual command palette; pause, resume, retry failed pages and switch books while processing continues
  - Text, OCR, keyword chunks and optional semantic vectors share versioned local content; re-recognition updates only the affected page and derived indices
  - First use downloads language resources. Recognition runs locally without uploading page images; verify formulas and complex layouts against the original
- **EPUB reading (initial support)**
  - Open EPUB files with metadata and continuous reflowed reading
  - Navigate between reading views and adjust the reading scale
  - EPUB shares the PDF reader shell, recent documents, AI drawer and content index; retrieval uses stable spine sections. EPUB selection and highlights remain pending
- **Shared document knowledge and retrieval**
  - AI reads requested page ranges or sections directly, recognizing scanned pages on demand without moving the reader or waiting for a complete book index
  - Prepared pages support keyword search immediately, including Chinese substring matching; optional local BGE-M3 vectors enable fused lexical/semantic retrieval
  - Separate preparation and actual evidence coverage, continuation cursors for long pages, and explicit inferred or missing chapter boundaries
  - Cross-book delegation transfers requirements, source evidence and recent context; the target agent can fetch additional evidence. See the [implementation notes](docs/plans/2026-11-27-document-knowledge-implementation.md)
- **Precise text selection**
  - Live highlight while dragging; multi-line selections are merged per line without overlapping or broken fragments
  - Anchors are stored as page index + page-local normalized coordinates, so zoom and scroll never break them
- **Quotes and notes**
  - Select text → "Add note" from the selection action bar to create a permanent anchor (yellow highlight)
  - The annotations drawer lists all book quotes and notes; clicking one scrolls back to the source page
  - Quotes and notes are keyed by the PDF content fingerprint (SHA-256), so reopening the same book keeps everything
- **AI reading companion (Pi core)**
  - Agent runtime built on `@earendil-works/pi-agent-core` + `@earendil-works/pi-ai`
  - Any OpenAI-compatible endpoint (OpenAI, DeepSeek, SiliconFlow, etc.)
  - Multi-turn conversation, streaming replies, abort support
  - Open Ask AI and ask directly: selected text or the current page is supplied automatically; page changes, new selections, and hold-Y voice questions continue the same discussion
  - One-click explanations, Enter to send, Shift+Enter for a new line, and saving answers as notes at their source; New topic preserves the previous discussion
  - AI replies render Markdown — code blocks, lists, and quotes display cleanly in the panel
  - History is ordered by the last question; viewing an old discussion does not reorder it, and empty new topics reuse a draft
  - History is persisted in local SQLite without automatic deletion limits; idle memory caches are evicted independently, and failures, stops, and window closure retain received messages
  - AI can capture source passages as context anchors with page numbers and provenance, reuse them in follow-up replies, and restore them with the conversation; inspect them and jump to the source in the chat panel
  - Context anchors are independent of PDF highlights; permanent annotations are created only when you explicitly add a highlight, save a reference, or save a note
- **Local-first & privacy**
  - Core reading data (anchors, notes, recent documents, AI settings) lives in local SQLite; plugin data uses separate local namespaces
  - API keys are used only in the Electron main process, encrypted with the system keyring; the renderer never sees them
  - External Codex tasks require workspace directory selection and task approval; the local plugin API exposes no direct filesystem or command execution
- **Drawer-first reading UI**
  - Default layout is library + wide reader; the right drawer opens on demand
  - Wide windows show the book beside the panel; narrow windows use a dismissible overlay. Toolbar groups reflow with the reader width.
  - Panel width is draggable (300px – 560px) for roomy reading or long conversations
  - Annotations / Note / AI are mutually exclusive drawer modes — one task at a time
  - The AI drawer lets you switch between the active conversation and the session list
  - AI configuration lives in a dedicated settings modal, not the reading surface

## UI navigation

| Entry | Purpose |
| --- | --- |
| Open book | Opens a PDF or EPUB file |
| Library · Recent reading | Up to 8 visible entries; click to continue reading |
| Top bar · Annotations | Opens the full annotation/note index drawer |
| Top bar · Notes | Browse book notes, add a note to selected text, or return to its source page |
| Top bar · AI | AI conversation drawer for the current context (with per-book history) |
| Top bar · Focus | Automatically enters fullscreen; the focus bar provides exit, navigation, notes and AI |
| Scanned page · Recognize text | Recognizes the current page and makes its text selectable |
| Library footer · Settings | Appearance/themes, AI service configuration and keyboard shortcuts |
| Library footer · Commands | Bilingual actions; enter `plugins` to manage extensions |
| Selection action bar | Add note · Ask AI · Copy |

Keyboard:

- `Ctrl / ⌘ + I` or `F1`: opens the command palette
- `Ctrl / ⌘ + Shift + Enter`: toggles fullscreen focus mode
- `Escape`: dismisses transient settings, panels or selections; otherwise exits focus mode

## Requirements

- Node.js >= 22.19 (Electron 38 embeds Node 22.22.0, which satisfies this)
- Local builds of `@earendil-works/pi-agent-core` and `@earendil-works/pi-ai` (see dependency note below)
- On Linux, saving the API key requires a working Secret Service:
  - GNOME Keyring, KWallet (with Secret Service enabled), or KeePassXC with Secret Service integration
  - The app appends `--password-store=gnome-libsecret` automatically
  - If secure storage is unavailable, Base URL and model are still saved; the API key is never written to disk

## Install & develop

```bash
npm install        # postinstall rebuilds better-sqlite3 for the Electron ABI
npm run dev        # start Electron + renderer dev server

# Optional: install the local BGE-M3 model and llama-server for book indexing
python scripts/download-llama-resources.py

# Optional: register a global command and desktop launcher for this checkout
npm run install:launcher
# Then run it from any directory:
shuding
npm run typecheck  # TypeScript check
# App workflows and responsive layout (use xvfb-run -a on headless Linux)
npm run test:ui:app
npm run build      # production build
npm run rebuild:native  # recompile native modules for the Electron ABI
```

If the local `@earendil-works/*` packages are not built yet, build them in their source directories first:

```bash
cd ../pi/packages/ai && npm run build:offline
cd ../pi/packages/agent && npm run build
```

## AI configuration

1. Open the top bar → Settings
2. Fill in the OpenAI-compatible endpoint:
   - Base URL (e.g. `https://api.deepseek.com/v1`)
   - Model ID (e.g. `deepseek-chat`)
   - API key (saved to system secure storage only)
3. Open Ask AI and ask directly, select a passage for a one-click explanation, or hold Y to speak
4. Continue asking or select another passage; the app supplies the current reading context. Use New topic to start a separate discussion
5. Save a useful answer or an edited AI summary as a note; the app locates and attaches it to the supporting source passage

## Data & storage

- Database location: `shuding.sqlite3` in the Electron `userData` directory
- Plugin packages and private data live in `userData/extensions/installed` and `userData/extensions/data`, separately from the core database
- Stored: anchors, notes, recent documents, AI settings (including the encrypted API key)
- AI conversations: history is persisted in the `conversations` table, grouped per book, without automatic retention limits. Clearing idle caches never deletes history; a new topic enters history after its first question
- After a restart, exact conversation IDs restore messages and context anchors. Deleting a discussion preserves saved annotations, and deleting a highlight preserves its AI history and source context. Input drafts are kept per discussion while switching history
- See [AI conversation and context anchors](docs/ai-context-flow.md) for the implementation workflow (Chinese)

## Tech stack

- Electron 38 + electron-vite + Vite
- React 19 + TypeScript (strict)
- PDF.js 4.x (rendering, text layer)
- better-sqlite3 (local storage)
- @earendil-works/pi-agent-core + @earendil-works/pi-ai (agent runtime)

## License

[Apache-2.0](LICENSE). See [NOTICE](NOTICE) for third-party attribution.

## Current status

- 0.1.0 prototype stage
- Done: PDF rendering, continuous scroll, zoom, selection/anchor/notes, recent documents, Pi-powered multi-turn AI chat, per-book conversation history, session history persistence, drawer-first UI, secure credential storage, PDF/EPUB fullscreen focus, local Chinese/English OCR for scanned PDFs, independent whole-book preparation, shared PDF/EPUB sources, lexical and optional semantic retrieval, cross-book evidence reads, PDF/EPUB resume bookmarks, extensible local themes, bilingual command palette, local plugin SDK and optional reading-progress plugin
- Not yet: dedicated formula OCR, complex scanned-layout improvements, structured algorithm/theorem extraction, web research tool, packaging/distribution
