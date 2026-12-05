import { getDb } from '../connection';


export type StoredAiSettings = {
  baseUrl: string;
  modelId: string;
  encryptedApiKey: string | null;
};

export function getAiSettings(): StoredAiSettings | null {
  const database = getDb();
  return (database.prepare(
    'select baseUrl, modelId, encryptedApiKey from aiSettings where id = 1'
  ).get() as StoredAiSettings | undefined) ?? null;
}

export function saveAiSettings(settings: StoredAiSettings) {
  const database = getDb();
  database.prepare(
    `insert into aiSettings (id, baseUrl, modelId, encryptedApiKey, updatedAt)
     values (1, @baseUrl, @modelId, @encryptedApiKey, @updatedAt)
     on conflict(id) do update set
       baseUrl = excluded.baseUrl,
       modelId = excluded.modelId,
       encryptedApiKey = excluded.encryptedApiKey,
       updatedAt = excluded.updatedAt`
  ).run({ ...settings, updatedAt: new Date().toISOString() });
}
