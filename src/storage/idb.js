const DB_NAME = "unread-reader-for-x";
const DB_VERSION = 1;

/**
 * v1.4.1 renamed the database from "x-following-reader" to
 * "unread-reader-for-x". Seen rows written under the old name are copied
 * into the new database once, so posts seen before the rename (and their
 * plain reposts) stay hidden afterwards.
 */
export const LEGACY_DB_NAME = "x-following-reader";
const LEGACY_MIGRATION_KEY = "legacySeenMigratedFrom";

/**
 * Seen posts live in IndexedDB on x.com so the retention set survives reloads
 * without putting thousands of ids in chrome.storage.
 * Transactions stay open only while requests are issued synchronously.
 */
export async function openReaderDb({
  indexedDB: factory = globalThis.indexedDB,
  name = DB_NAME,
} = {}) {
  const db = await openDatabase(factory, name);
  if (name === DB_NAME) {
    try {
      await migrateLegacySeen(factory, db);
    } catch {
      // A failed copy must not stop the reader; it is retried on the next open.
    }
  }
  return db;
}

function openDatabase(factory, name) {
  if (!factory) return Promise.reject(new Error("IndexedDB is not available on this page."));
  return new Promise((resolve, reject) => {
    const request = factory.open(name, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("seen")) {
        db.createObjectStore("seen", { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains("meta")) {
        db.createObjectStore("meta", { keyPath: "key" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/**
 * Open the legacy database only if it already exists. indexedDB.open()
 * creates a missing database, so a missing one is detected (and removed
 * again) through upgradeneeded, or skipped up front when
 * indexedDB.databases() is available.
 */
async function openLegacyIfPresent(factory) {
  if (typeof factory.databases === "function") {
    try {
      const list = await factory.databases();
      if (Array.isArray(list) && !list.some((entry) => entry && entry.name === LEGACY_DB_NAME)) return null;
    } catch {
      /* fall through to the upgradeneeded check */
    }
  }
  return new Promise((resolve) => {
    let request;
    try {
      request = factory.open(LEGACY_DB_NAME);
    } catch {
      resolve(null);
      return;
    }
    let missing = false;
    request.onupgradeneeded = () => {
      missing = true;
    };
    request.onsuccess = () => {
      const db = request.result;
      if (missing) {
        try {
          db.close();
        } catch {
          /* ignore */
        }
        try {
          factory.deleteDatabase(LEGACY_DB_NAME);
        } catch {
          /* ignore */
        }
        resolve(null);
        return;
      }
      resolve(db);
    };
    request.onerror = () => resolve(null);
    request.onblocked = () => resolve(null);
  });
}

function readAll(db, storeName, method = "getAll") {
  if (!db.objectStoreNames.contains(storeName)) return Promise.resolve([]);
  const tx = db.transaction(storeName, "readonly");
  const request = tx.objectStore(storeName)[method]();
  return transactionDone(tx).then(() => request.result || []);
}

async function migrateLegacySeen(factory, db) {
  if (!factory || !db || typeof db.transaction !== "function") return;
  if (!db.objectStoreNames.contains("seen") || !db.objectStoreNames.contains("meta")) return;
  const metaTx = db.transaction("meta", "readonly");
  const flagRequest = metaTx.objectStore("meta").get(LEGACY_MIGRATION_KEY);
  await transactionDone(metaTx);
  if (flagRequest.result) return;

  const legacy = await openLegacyIfPresent(factory);
  let legacySeen = [];
  let legacyMeta = [];
  if (legacy) {
    try {
      legacySeen = await readAll(legacy, "seen");
      legacyMeta = await readAll(legacy, "meta");
    } finally {
      try {
        legacy.close();
      } catch {
        /* ignore */
      }
    }
  }

  const existing = new Set((await readAll(db, "seen", "getAllKeys")).map(String));
  const metaKeys = new Set((await readAll(db, "meta")).map((row) => row && row.key));

  // Every write is issued synchronously so the transaction stays open.
  const tx = db.transaction(["seen", "meta"], "readwrite");
  const seen = tx.objectStore("seen");
  const meta = tx.objectStore("meta");
  for (const record of legacySeen) {
    if (!record || record.id == null || record.id === "") continue;
    // Rows already written under the new name are newer; keep them.
    if (existing.has(String(record.id))) continue;
    existing.add(String(record.id));
    seen.put(record);
  }
  for (const row of legacyMeta) {
    if (!row || row.key == null || row.key === LEGACY_MIGRATION_KEY) continue;
    if (metaKeys.has(row.key)) continue;
    meta.put(row);
  }
  meta.put({ key: LEGACY_MIGRATION_KEY, value: { at: Date.now(), copied: legacySeen.length } });
  await transactionDone(tx);
}

function transactionDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error("IndexedDB transaction aborted"));
  });
}

export function createIdbStore(db) {
  return {
    allSeen() {
      const tx = db.transaction("seen", "readonly");
      const request = tx.objectStore("seen").getAll();
      return transactionDone(tx).then(() => request.result || []);
    },
    upsertSeen(records) {
      if (!records || records.length === 0) return Promise.resolve();
      const tx = db.transaction("seen", "readwrite");
      const store = tx.objectStore("seen");
      for (const record of records) {
        if (record && record.id != null) store.put(record);
      }
      return transactionDone(tx);
    },
    removeSeen(ids) {
      if (!ids || ids.length === 0) return Promise.resolve();
      const tx = db.transaction("seen", "readwrite");
      const store = tx.objectStore("seen");
      for (const id of ids) store.delete(id);
      return transactionDone(tx);
    },
    getMeta(key) {
      const tx = db.transaction("meta", "readonly");
      const request = tx.objectStore("meta").get(key);
      return transactionDone(tx).then(() => (request.result ? request.result.value : undefined));
    },
    setMeta(key, value) {
      const tx = db.transaction("meta", "readwrite");
      tx.objectStore("meta").put({ key, value });
      return transactionDone(tx);
    },
  };
}
