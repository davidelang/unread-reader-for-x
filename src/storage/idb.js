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
const reopeners = new WeakMap();
const REOPEN_TIMEOUT_MS = 10000;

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
  if (db && typeof db === "object") {
    reopeners.set(db, () => openReaderDb({ indexedDB: factory, name }));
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

function closeQuietly(conn) {
  try {
    conn?.close?.();
  } catch {
    /* the connection is already unusable */
  }
}

function isClosedConnectionError(error) {
  return (
    error?.name === "InvalidStateError" ||
    /database connection is closing|database connection is closed/i.test(String(error?.message || ""))
  );
}

function recoveryError(cause) {
  const detail = cause?.message || (cause ? String(cause) : "unknown error");
  return new Error(
    "Could not reconnect to the saved seen-post database. This did not remove your saved history. " +
      "Try again, or reload this tab if it keeps failing. (" + detail + ")",
    { cause },
  );
}

function listen(conn, type, handler) {
  if (typeof conn.addEventListener === "function") {
    conn.addEventListener(type, handler);
    return () => conn.removeEventListener?.(type, handler);
  }
  const key = "on" + type;
  const previous = conn[key];
  const wrapped = function (event) {
    if (typeof previous === "function") previous.call(this, event);
    handler(event);
  };
  conn[key] = wrapped;
  return () => {
    if (conn[key] === wrapped) conn[key] = previous || null;
  };
}

export function createIdbStore(initialDb, { reopen } = {}) {
  let db = initialDb;
  let recovering = false;
  let waiting = [];
  let detach = () => {};
  const openAgain =
    reopen || (initialDb && typeof initialDb === "object" ? reopeners.get(initialDb) : null);

  function drop() {
    const old = db;
    db = null;
    detach();
    detach = () => {};
    return old;
  }

  function attach(conn) {
    const cleanup = [
      listen(conn, "close", () => {
        if (db === conn) drop();
      }),
      listen(conn, "versionchange", () => {
        if (db === conn) closeQuietly(drop());
      }),
    ];
    detach = () => {
      for (const fn of cleanup) fn();
    };
  }

  function finish(tx, storeName, issue) {
    const getResult = issue(tx.objectStore(storeName));
    const done = transactionDone(tx);
    return getResult ? done.then(getResult) : done;
  }

  function openWithTimeout() {
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        settled = true;
        reject(new Error("Opening the database timed out after 10 seconds."));
      }, REOPEN_TIMEOUT_MS);
      Promise.resolve()
        .then(() => openAgain())
        .then(
          (conn) => {
            if (settled) {
              closeQuietly(conn);
              return;
            }
            settled = true;
            clearTimeout(timer);
            if (!conn || typeof conn.transaction !== "function") {
              reject(new Error("The browser returned no database connection."));
            } else {
              resolve(conn);
            }
          },
          (error) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            reject(error);
          },
        );
    });
  }

  function startRecovery() {
    recovering = true;
    openWithTimeout().then(
      (conn) => {
        db = conn;
        attach(conn);
        const batch = waiting;
        waiting = [];
        recovering = false;
        // Issue waiting operations in their original order before other callers run.
        for (const item of batch) {
          try {
            if (db !== conn) throw recoveryError(new Error("The database connection is closing."));
            let tx;
            try {
              tx = conn.transaction(item.storeName, item.mode);
            } catch (error) {
              if (!isClosedConnectionError(error)) throw error;
              closeQuietly(drop());
              throw recoveryError(error);
            }
            item.resolve(finish(tx, item.storeName, item.issue));
          } catch (error) {
            item.reject(error);
          }
        }
      },
      (cause) => {
        const batch = waiting;
        waiting = [];
        recovering = false;
        const error = recoveryError(cause);
        for (const item of batch) item.reject(error);
      },
    );
  }

  function run(storeName, mode, issue) {
    if (!openAgain) return finish(db.transaction(storeName, mode), storeName, issue);
    const defer = () =>
      new Promise((resolve, reject) => {
        waiting.push({ storeName, mode, issue, resolve, reject });
        if (!recovering) startRecovery();
      });
    if (recovering || !db) return defer();
    let tx;
    try {
      tx = db.transaction(storeName, mode);
    } catch (error) {
      if (!isClosedConnectionError(error)) throw error;
      // No transaction was created, so the operation is safe to retry once.
      closeQuietly(drop());
      return defer();
    }
    return finish(tx, storeName, issue);
  }

  if (openAgain && db) attach(db);

  return {
    allSeen() {
      return run("seen", "readonly", (store) => {
        const request = store.getAll();
        return () => request.result || [];
      });
    },
    upsertSeen(records) {
      if (!records || records.length === 0) return Promise.resolve();
      return run("seen", "readwrite", (store) => {
        for (const record of records) {
          if (record && record.id != null) store.put(record);
        }
      });
    },
    removeSeen(ids) {
      if (!ids || ids.length === 0) return Promise.resolve();
      return run("seen", "readwrite", (store) => {
        for (const id of ids) store.delete(id);
      });
    },
    getMeta(key) {
      return run("meta", "readonly", (store) => {
        const request = store.get(key);
        return () => (request.result ? request.result.value : undefined);
      });
    },
    setMeta(key, value) {
      return run("meta", "readwrite", (store) => {
        store.put({ key, value });
      });
    },
  };
}
