import assert from "node:assert/strict";
import test from "node:test";
import { createIdbStore, LEGACY_DB_NAME, openReaderDb } from "../src/storage/idb.js";
import { normalizeRawTweet } from "../src/lib/normalize.js";
import { priorSeenIdSet } from "../src/lib/retention.js";
import { transformTimeline } from "../src/lib/transform.js";
import { rawTweet } from "./helpers.js";

/**
 * Small in-memory IndexedDB stand-in: named databases, object stores keyed by
 * keyPath, readonly/readwrite transactions that finish asynchronously, and
 * indexedDB.databases(). Enough for openReaderDb and createIdbStore.
 */
function createFakeIndexedDB({ withDatabases = true } = {}) {
  const databases = new Map();
  const later = (fn) => setTimeout(fn, 0);

  function makeDb(name, stores) {
    return {
      name,
      stores,
      objectStoreNames: { contains: (store) => stores.has(store) },
      createObjectStore(store, { keyPath }) {
        stores.set(store, { keyPath, rows: new Map() });
        return {};
      },
      close() {},
      transaction(names) {
        const list = Array.isArray(names) ? names : [names];
        const tx = { error: null };
        let pending = 0;
        let scheduled = false;
        const schedule = () => {
          if (scheduled) return;
          scheduled = true;
          later(() => {
            scheduled = false;
            if (pending === 0) tx.oncomplete?.();
            else schedule();
          });
        };
        const run = (fn) => {
          const request = {};
          pending += 1;
          later(() => {
            try {
              request.result = fn();
              request.onsuccess?.();
            } catch (error) {
              request.error = error;
              tx.error = error;
              request.onerror?.();
            }
            pending -= 1;
          });
          schedule();
          return request;
        };
        tx.objectStore = (store) => {
          const { keyPath, rows } = stores.get(store);
          return {
            get: (key) => run(() => rows.get(String(key))),
            getAll: () => run(() => [...rows.values()].map((row) => ({ ...row }))),
            getAllKeys: () => run(() => [...rows.keys()]),
            put: (value) => run(() => {
              rows.set(String(value[keyPath]), { ...value });
              return value[keyPath];
            }),
            delete: (key) => run(() => rows.delete(String(key))),
          };
        };
        schedule();
        tx.stores = list;
        return tx;
      },
    };
  }

  const factory = {
    open(name, version = 1) {
      const request = {};
      later(() => {
        let entry = databases.get(name);
        const isNew = !entry;
        if (isNew) {
          entry = { version, stores: new Map() };
          databases.set(name, entry);
        }
        const db = makeDb(name, entry.stores);
        request.result = db;
        if (isNew) request.onupgradeneeded?.();
        request.onsuccess?.();
      });
      return request;
    },
    deleteDatabase(name) {
      databases.delete(name);
      return {};
    },
    has: (name) => databases.has(name),
  };
  if (withDatabases) {
    factory.databases = async () => [...databases.entries()].map(([name, entry]) => ({ name, version: entry.version }));
  }
  return factory;
}

async function seedLegacy(factory, records) {
  const db = await new Promise((resolve) => {
    const request = factory.open(LEGACY_DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("seen", { keyPath: "id" });
      request.result.createObjectStore("meta", { keyPath: "key" });
    };
    request.onsuccess = () => resolve(request.result);
  });
  await createIdbStore(db).upsertSeen(records);
}

const HOUR = 60 * 60 * 1000;
const seenAt = Date.parse("2026-12-18T21:38:00Z");
const now = seenAt + 5 * HOUR;

function kurtPost() {
  return rawTweet({
    id: "kurt",
    text: "I was forged washing trucks, but otherwise thanks!",
    createdAt: seenAt - 5 * HOUR,
    screenName: "KurtSchlichter",
  });
}

function dataRepublicanRepost() {
  return normalizeRawTweet(
    rawTweet({
      id: "datarepublican-repost",
      text: "RT @KurtSchlichter: I was forged washing trucks, but otherwise thanks!",
      createdAt: now - HOUR,
      screenName: "DataRepublican",
      name: "DataRepublican (small r)",
      retweetOf: kurtPost(),
    }),
  );
}

for (const withDatabases of [true, false]) {
  test(`seen rows saved under x-following-reader are copied into unread-reader-for-x (databases(): ${withDatabases})`, async () => {
    const factory = createFakeIndexedDB({ withDatabases });
    await seedLegacy(factory, [
      { id: "kurt", seenAt, batchId: "batch-old", role: "primary" },
      { id: "other", seenAt, batchId: "batch-old", role: "underlying" },
    ]);
    const store = createIdbStore(await openReaderDb({ indexedDB: factory }));
    const ids = (await store.allSeen()).map((row) => row.id).sort();
    assert.deepEqual(ids, ["kurt", "other"]);
    assert.equal(factory.has(LEGACY_DB_NAME), true);
  });
}

test("a plain repost of a post seen before the database rename is dropped after it", async () => {
  const factory = createFakeIndexedDB();
  await seedLegacy(factory, [{ id: "kurt", seenAt, batchId: "batch-before-rename", role: "primary" }]);
  const store = createIdbStore(await openReaderDb({ indexedDB: factory }));
  const seenRecords = await store.allSeen();
  const batchId = `batch-${now}`;
  const result = transformTimeline({
    posts: [dataRepublicanRepost()],
    seenRecords,
    batchId,
    priorSeenIds: priorSeenIdSet(seenRecords, batchId, now, 5),
    now,
    retentionDays: 5,
  });
  assert.equal(result.items.length, 0);
  assert.equal(result.dropped[0].reason, "plain-repost-seen");
});

test("opening does not create the legacy database when it never existed", async () => {
  for (const withDatabases of [true, false]) {
    const factory = createFakeIndexedDB({ withDatabases });
    await openReaderDb({ indexedDB: factory });
    assert.equal(factory.has(LEGACY_DB_NAME), false);
    assert.equal(factory.has("unread-reader-for-x"), true);
  }
});

test("rows already written under the new name win, and the copy runs only once", async () => {
  const factory = createFakeIndexedDB();
  await seedLegacy(factory, [
    { id: "kurt", seenAt, batchId: "batch-old", role: "primary" },
    { id: "gone", seenAt, batchId: "batch-old", role: "primary" },
  ]);
  const first = await openReaderDb({ indexedDB: factory });
  const store = createIdbStore(first);
  await store.upsertSeen([{ id: "kurt", seenAt: now, batchId: "batch-new", role: "underlying" }]);
  await store.removeSeen(["gone"]);
  const again = createIdbStore(await openReaderDb({ indexedDB: factory }));
  const rows = await again.allSeen();
  assert.equal(rows.find((row) => row.id === "kurt").batchId, "batch-new");
  assert.equal(rows.some((row) => row.id === "gone"), false);
});
