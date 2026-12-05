import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Json, StorageRecord } from '../../../packages/plugin-api';
import { assertPayload, identifier } from '../validation';

/** Serialized within main, atomic on disk; CAS also protects multiple workbench runtimes. */
export class PluginStorage {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private directory: string) {}
  access(pluginId: string, method: string, input: unknown) {
    const task = this.queue.then(async () => {
      if (!identifier(pluginId)) throw new Error('无效插件身份');
      const value = input as { key?: unknown; revision?: unknown; value?: Json };
      const key = method === 'storage.get' ? input : value?.key;
      if (typeof key !== 'string' || !/^[\w.:-]{1,180}$/.test(key)) throw new Error('无效存储键');
      const directory = path.join(this.directory, pluginId); await fs.mkdir(directory, { recursive: true });
      const file = path.join(directory, encodeURIComponent(key) + '.json');
      let record: StorageRecord = { revision: 0, value: null };
      try { record = JSON.parse(await fs.readFile(file, 'utf8')); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('插件数据无法读取，原文件已保留'); }
      if (method === 'storage.get') return record;
      if (!['storage.set', 'storage.compareSet'].includes(method)) throw new Error('未知存储操作');
      if (method === 'storage.compareSet' && record.revision !== value.revision) return false;
      assertPayload(value.value);
      const files = await fs.readdir(directory); let bytes = 0;
      for (const name of files) if (name.endsWith('.json') && name !== path.basename(file)) bytes += (await fs.stat(path.join(directory, name))).size;
      const next = JSON.stringify({ revision: record.revision + 1, value: value.value });
      if (bytes + Buffer.byteLength(next) > 20_000_000) throw new Error('插件存储已达到 20 MB 限额');
      const temporary = file + '.' + randomUUID() + '.tmp';
      try { await fs.writeFile(temporary, next, { mode: 0o600 }); await fs.rename(temporary, file); } finally { await fs.rm(temporary, { force: true }); }
      return true;
    });
    this.queue = task.catch(() => {}); return task;
  }
  flush() { return this.queue; }
}
