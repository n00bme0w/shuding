import { safeStorage } from 'electron';
import { getAiSettings, saveAiSettings } from '../../db/repositories/ai-settings';
import type { AiSettings, SaveAiSettingsInput } from '../../shared';
function requireText(value: unknown, field: string, maxLength: number) { if (typeof value !== 'string' || !value.trim() || value.trim().length > maxLength) throw new Error('Invalid ' + field); return value.trim(); }
export const getModelConfiguration = () => { const saved = getAiSettings(); return saved ? { baseUrl: saved.baseUrl, modelId: saved.modelId } : null; };
function validateBaseUrl(value: unknown) {
  const baseUrl = requireText(value, 'base URL', 1_000).replace(/\/$/, '');
  let parsed: URL;
  try { parsed = new URL(baseUrl); } catch { throw new Error('Base URL must be a valid URL'); }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error('Base URL must use http or https');
  return baseUrl;
}

function safeSettings(): AiSettings {
  const saved = getAiSettings();
  return {
    baseUrl: saved?.baseUrl ?? '',
    modelId: saved?.modelId ?? '',
    hasApiKey: Boolean(saved?.encryptedApiKey),
    keyStorageAvailable: safeStorage.isEncryptionAvailable(),
    keyStorageBackend: process.platform === 'linux' ? safeStorage.getSelectedStorageBackend() : 'system'
  };
}

export function getApiKey() {
  const saved = getAiSettings();
  if (!saved?.encryptedApiKey) throw new Error('Configure an API key before starting a conversation');
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Secure credential storage is unavailable on this device');
  return safeStorage.decryptString(Buffer.from(saved.encryptedApiKey, 'base64'));
}

export function getSettings() { return safeSettings(); }

export function saveSettings(input: SaveAiSettingsInput) {
  const baseUrl = validateBaseUrl(input.baseUrl); const modelId = requireText(input.modelId, 'model ID', 300); const previous = getAiSettings(); let encryptedApiKey = previous?.encryptedApiKey ?? null;
  if (input.clearApiKey) encryptedApiKey = null;
  if (input.apiKey !== undefined) {
    const apiKey = requireText(input.apiKey, 'API key', 4_000);
    if (safeStorage.isEncryptionAvailable()) {
      encryptedApiKey = safeStorage.encryptString(apiKey).toString('base64');
    } else {
      saveAiSettings({ baseUrl, modelId, encryptedApiKey });
      throw new Error('Base URL and model were saved, but the Secret Service keyring is unavailable for the API key');
    }
  }
  saveAiSettings({ baseUrl, modelId, encryptedApiKey }); return safeSettings();
}
