import { gunzipSync, gzipSync, strFromU8, strToU8 } from "fflate";
import { type AiTranslationConfig, parseAiEndpoint } from "./config";
import type { AiTranslatedLine, TranslationPreference } from "./protocol";

interface TranslationSettings extends TranslationPreference {
  ai?: AiTranslationConfig;
}

export type TranslationSettingsUpdate =
  | { engine: "google" }
  | { engine: "ai"; config: AiTranslationConfig }
  | { removeKey: true };

const SETTINGS_KEY = "translation";
const CACHE_STORE = "translations";
const USAGE_STORE = "translationUsage";
const MAX_CACHED_BATCHES = 10_000;
const DEFAULT_SETTINGS: TranslationSettings = { engine: "google", revision: "" };

interface CacheUsage {
  key: string;
  bytes: number;
}

function compressBatch(lines: AiTranslatedLine[]): Uint8Array {
  return gzipSync(strToU8(JSON.stringify(lines)));
}

function migrateTranslationCache(cache: IDBObjectStore, usage: IDBObjectStore): void {
  // Version 2 used a fixed lifetime, so expiry order also gives the original write order.
  const now = Date.now();
  const entries = cache.index("expiresAt").openCursor();
  entries.onsuccess = () => {
    const cursor = entries.result;
    if (!cursor) {
      cache.deleteIndex("expiresAt");
      return;
    }
    const { expiresAt, lines } = cursor.value;
    if (expiresAt > now && Array.isArray(lines) && lines.length) {
      const data = compressBatch(lines);
      cursor.update(data);
      usage.add({ key: cursor.primaryKey, bytes: data.byteLength });
    } else {
      cursor.delete();
    }
    cursor.continue();
  };
}

function openTranslationDatabase(): Promise<IDBDatabase> {
  // Content scripts use the host page's IndexedDB, so credentials stay in the extension origin.
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("blyrics-translation", 3);
    request.onupgradeneeded = event => {
      const db = request.result;
      if (event.oldVersion < 1) db.createObjectStore("settings");
      const usage = db.createObjectStore(USAGE_STORE, { autoIncrement: true });
      usage.createIndex("key", "key", { unique: true });
      if (event.oldVersion < 2) db.createObjectStore(CACHE_STORE);
      else migrateTranslationCache(request.transaction!.objectStore(CACHE_STORE), usage);
    };
    request.onblocked = () => reject(new Error("Translation database upgrade blocked"));
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  });
}

async function readStore<T>(store: string, read: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openTranslationDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const request = read(db.transaction(store).objectStore(store));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

export async function readTranslationSettings(): Promise<TranslationSettings> {
  return (
    (await readStore<TranslationSettings | undefined>("settings", store => store.get(SETTINGS_KEY))) ?? DEFAULT_SETTINGS
  );
}

export class StaleSettingsError extends Error {}

export async function saveTranslationSettings(
  revision: string,
  update: TranslationSettingsUpdate
): Promise<TranslationSettings> {
  const db = await openTranslationDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("settings", "readwrite");
      tx.onabort = () => reject(tx.error);
      const store = tx.objectStore("settings");
      const read = store.get(SETTINGS_KEY);
      read.onsuccess = () => {
        const previous: TranslationSettings = read.result ?? DEFAULT_SETTINGS;
        if (previous.revision !== revision) {
          reject(new StaleSettingsError());
          return;
        }

        const next = { ...previous, revision: crypto.randomUUID() };
        if ("removeKey" in update) {
          if (next.ai) next.ai = { ...next.ai, apiKey: "" };
        } else {
          next.engine = update.engine;
          if (update.engine === "ai") {
            const saved = previous.ai;
            const sameEndpoint = saved && parseAiEndpoint(saved.endpoint)?.endpoint === update.config.endpoint;
            const apiKey = update.config.apiKey || (sameEndpoint ? saved.apiKey : "");
            next.ai = { ...update.config, apiKey };
          }
        }
        tx.oncomplete = () => resolve(next);
        store.put(next, SETTINGS_KEY);
      };
    });
  } finally {
    db.close();
  }
}

async function updateTranslationCache(write: (cache: IDBObjectStore, usage: IDBObjectStore) => void): Promise<void> {
  const db = await openTranslationDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction([CACHE_STORE, USAGE_STORE], "readwrite");
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
      write(transaction.objectStore(CACHE_STORE), transaction.objectStore(USAGE_STORE));
    });
  } finally {
    db.close();
  }
}

// Auto-increment keys order accesses across tabs without rewriting the compressed payload on each hit.
function recordUse(cache: IDBObjectStore, usage: IDBObjectStore, entry: CacheUsage): void {
  const previous = usage.index("key").getKey(entry.key);
  previous.onsuccess = () => {
    if (previous.result !== undefined) usage.delete(previous.result);
    usage.add(entry);
    if (previous.result !== undefined) return;

    const count = usage.count();
    count.onsuccess = () => {
      if (count.result <= MAX_CACHED_BATCHES) return;
      const oldest = usage.openCursor();
      oldest.onsuccess = () => {
        const cursor = oldest.result;
        if (!cursor) return;
        cache.delete(cursor.value.key);
        cursor.delete();
      };
    };
  };
}

export async function readCachedAiTranslation(key: string): Promise<AiTranslatedLine[] | undefined> {
  let data: Uint8Array | undefined;
  await updateTranslationCache((cache, usage) => {
    const read = cache.get(key);
    read.onsuccess = () => {
      data = read.result;
      if (data) recordUse(cache, usage, { key, bytes: data.byteLength });
    };
  });
  return data && JSON.parse(strFromU8(gunzipSync(data)));
}

export async function saveCachedAiTranslation(key: string, lines: AiTranslatedLine[]): Promise<void> {
  const data = compressBatch(lines);
  await updateTranslationCache((cache, usage) => {
    cache.put(data, key);
    recordUse(cache, usage, { key, bytes: data.byteLength });
  });
}

export async function getAiTranslationCacheStats() {
  const entries: CacheUsage[] = await readStore(USAGE_STORE, store => store.getAll());
  const bytes = entries.reduce((sum, entry) => sum + entry.bytes, 0);
  return { count: entries.length, limit: MAX_CACHED_BATCHES, bytes };
}

export function clearAiTranslationCache(): Promise<void> {
  return updateTranslationCache((cache, usage) => {
    cache.clear();
    usage.clear();
  });
}
