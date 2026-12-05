import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { app } from 'electron';

type EmbeddingResponse = { data?: Array<{ index?: number; embedding?: number[] }> };

const DEFAULT_PORT = 18_734;
const HEALTH_TIMEOUT_MS = 15_000;

let server: ChildProcess | null = null;
let serverPort = DEFAULT_PORT;
let stopping = false;
let starting: Promise<boolean> | undefined;
let ready = false;
let epoch = 0;
let profile: string | null = null;
const modelProfiles = new Map<string, string>();

function platformBinaryName() {
  return process.platform === 'win32' ? 'llama-server.exe' : 'llama-server';
}

function resourceRoots() {
  const roots = [
    path.join(process.resourcesPath, 'llama'),
    path.join(app.getAppPath(), 'resources', 'llama'),
    path.join(process.cwd(), 'resources', 'llama')
  ];
  return Array.from(new Set(roots));
}

async function firstExisting(paths: string[]) {
  for (const candidate of paths) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // Continue searching the platform-specific resource locations.
    }
  }
  return null;
}

function embeddingUrl(pathname: string) {
  return `http://127.0.0.1:${serverPort}${pathname}`;
}

async function waitForHealth() {
  const deadline = Date.now() + HEALTH_TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(embeddingUrl('/health'), { signal: AbortSignal.timeout(2000) });
      if (response.ok) return true;
    } catch {
      // The process may still be loading the model.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return false;
}

async function startEmbedding() {
  if (ready && server && !server.killed) return true;
  const generation = ++epoch;
  stopping = false;
  const roots = resourceRoots();
  const binary = process.env.SHUDING_LLAMA_SERVER ?? await firstExisting(roots.map((root) => path.join(root, platformBinaryName())));
  const model = process.env.SHUDING_BGE_M3_MODEL ?? await firstExisting(roots.map((root) => path.join(root, 'bge-m3.gguf')));
  if (!binary || !model) {
    console.warn('[embedding] llama-server or bge-m3.gguf is missing; run `python scripts/download-llama-resources.py` to install local semantic-search resources.');
    return false;
  }

  const stat = await fs.stat(model), key = model + ':' + stat.size + ':' + stat.mtimeMs;
  let modelProfile = modelProfiles.get(key);
  if (!modelProfile) { const hash = createHash('sha256'); for await (const chunk of createReadStream(model)) hash.update(chunk); modelProfile = 'bge-m3:cls:l2:ctx4096:' + hash.digest('hex'); modelProfiles.set(key, modelProfile); }
  if (generation !== epoch || stopping) return false;
  profile = modelProfile;
  serverPort = Number(process.env.SHUDING_LLAMA_PORT ?? DEFAULT_PORT);
  const environment = { ...process.env };
  if (process.platform !== 'win32') {
    environment.LD_LIBRARY_PATH = [path.dirname(binary), environment.LD_LIBRARY_PATH].filter(Boolean).join(':');
  }
  server = spawn(binary, [
    '--model', model,
    '--embedding',
    '--pooling', 'cls',
    '--host', '127.0.0.1',
    '--port', String(serverPort),
    '--ctx-size', '4096', '--batch-size', '1024', '--ubatch-size', '1024'
  ], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: environment });
  server.stderr?.on('data', (chunk: Buffer) => {
    if (!stopping) console.warn(`[embedding] ${chunk.toString().trim()}`);
  });
  const child = server;
  child.once('exit', () => { if (server === child) { server = null; ready = false; } });
  const healthy = await waitForHealth();
  if (generation !== epoch) return false;
  if (!healthy) {
    await stopEmbeddingService();
    console.warn('[embedding] llama-server did not become healthy.');
    return false;
  }
  console.log(`[embedding] llama-server ready on ${embeddingUrl('')}`);
  ready = true; return true;
}
export function startEmbeddingService() {
  if (starting) return starting;
  const pending = startEmbedding().finally(() => { if (starting === pending) starting = undefined; });
  starting = pending; return pending;
}
export async function prepareEmbeddingProfile() { return await startEmbeddingService() ? profile : null; }

export async function embedTexts(texts: string[], signal?: AbortSignal) {
  if (texts.length === 0) return [] as number[][];
  if (!ready || !server || server.killed) throw new Error('Local embedding service is unavailable');
  const response = await fetch(embeddingUrl('/v1/embeddings'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'bge-m3', input: texts }), signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(45000)]) : AbortSignal.timeout(45000)
  });
  if (!response.ok) throw new Error(`Embedding request failed (${response.status})`);
  const payload = await response.json() as EmbeddingResponse;
  const data = payload.data ?? [];
  if (data.every(item => Number.isInteger(item.index))) data.sort((a,b) => a.index! - b.index!);
  const embeddings = data.map((item) => item.embedding).filter((item): item is number[] => Array.isArray(item));
  if (embeddings.length !== texts.length) throw new Error('Embedding response was incomplete');
  if (new Set(embeddings.map(vector => vector.length)).size !== 1 || embeddings.some(vector => !vector.length || vector.length > 16384 || vector.some(value => typeof value !== 'number' || !Number.isFinite(value)))) throw new Error('Embedding dimensions or values are invalid');
  return embeddings.map(vector => { const norm = Math.hypot(...vector); if (!norm) throw new Error('Embedding norm is zero'); return vector.map(value => value / norm); });
}

export async function stopEmbeddingService() {
  epoch++; ready = false; starting = undefined; stopping = true;
  if (!server) return;
  stopping = true;
  const child = server;
  server = null;
  child.kill();
  await new Promise<void>((resolve) => {
    if (child.exitCode !== null) {
      resolve();
      return;
    }
    child.once('exit', () => resolve());
    setTimeout(resolve, 1_000);
  });
}
