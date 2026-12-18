const DB_NAME = "unread-reader-for-x";
const DB_VERSION = 1;

/**
 * Seen posts live in IndexedDB on x.com so the retention set survives reloads
 * without putting thousands of ids in chrome.storage.
 * Transactions stay open only while requests are issued synchronously.
 */
export function openReaderDb({
  indexedDB: factory = globalThis.indexedDB,
  name = DB_NAME,
} = {}) {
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
