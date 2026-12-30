import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { createIdbStore, LEGACY_DB_NAME, openReaderDb } from "../src/storage/idb.js";
import {
  acceptPageMessage,
  closeReaderForTest,
  openReaderForTest,
  paintReaderForTest,
  readerStateForTest,
  replaceReaderState,
} from "../src/content/main.js";
import { fallbackSignature } from "../src/lib/signatures.js";
import { checkStorage } from "../src/lib/selfTest.js";
import { saveSession } from "../src/lib/sessionState.js";
import { rawTweet, timelinePayload } from "./helpers.js";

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


function fake() {
  const inner = createFakeIndexedDB();
  const connections = [];
  const data = new Map();
  let opens = 0;
  const control = {
    connections,
    gate: null,
    failOpen: false,
    openClosed: false,
    deleted: [],
    opens: () => opens,
    latest: () => connections.filter((db) => db.name === "unread-reader-for-x").at(-1),
    rows(name, store) {
      return [...(data.get(name)?.get(store)?.rows.values() || [])];
    },
    openLegacy() {
      return new Promise((resolve) => {
        const request = control.factory.open(LEGACY_DB_NAME, 1);
        request.onupgradeneeded = () => {
          request.result.createObjectStore("seen", { keyPath: "id" });
          request.result.createObjectStore("meta", { keyPath: "key" });
        };
        request.onsuccess = () => resolve(request.result);
      });
    },
  };
  control.factory = {
    databases: inner.databases,
    deleteDatabase(name) {
      control.deleted.push(name);
      return inner.deleteDatabase(name);
    },
    open(name, version) {
      if (name === "unread-reader-for-x") opens += 1;
      const outer = {};
      Promise.resolve(control.gate).then(() => {
        if (control.failOpen && name === "unread-reader-for-x") {
          outer.error = new Error("simulated open failure");
          outer.onerror?.();
          return;
        }
        const request = inner.open(name, version);
        const wrap = () => {
          if (outer.result) return;
          const db = request.result;
          const events = new EventTarget();
          db.addEventListener = events.addEventListener.bind(events);
          db.removeEventListener = events.removeEventListener.bind(events);
          db.dispatchEvent = events.dispatchEvent.bind(events);
          db.closed = false;
          const transaction = db.transaction.bind(db);
          db.close = () => { db.closed = true; };
          db.transaction = (stores, mode) => {
            if (db.forcedError) throw db.forcedError;
            if (db.closed) {
              throw new DOMException(
                "Failed to execute 'transaction' on 'IDBDatabase': The database connection is closing.",
                "InvalidStateError",
              );
            }
            return transaction(stores, mode);
          };
          data.set(name, db.stores);
          if (control.openClosed && name === "unread-reader-for-x") db.closed = true;
          connections.push(db);
          outer.result = db;
        };
        request.onupgradeneeded = () => { wrap(); outer.onupgradeneeded?.(); };
        request.onsuccess = () => { wrap(); outer.onsuccess?.(); };
        request.onerror = () => { outer.error = request.error; outer.onerror?.(); };
      });
      return outer;
    },
  };
  return control;
}

const seen = (id) => ({ id, seenAt: Date.now(), batchId: "batch-old", role: "primary" });
const ids = async (store) => (await store.allSeen()).map((row) => row.id).sort();
const tick = () => new Promise((resolve) => setTimeout(resolve, 10));

test("an externally closed cached connection is reopened on the next operation", async () => {
  const f = fake();
  const first = await openReaderDb({ indexedDB: f.factory });
  const store = createIdbStore(first);
  await store.upsertSeen([seen("old")]);
  first.close();
  first.dispatchEvent(new Event("close"));
  assert.equal(f.opens(), 1, "reopening is lazy");
  assert.deepEqual(await ids(store), ["old"]);
  assert.equal(f.opens(), 2);
});

test("a connection closing before any event fires reopens and retries the same operation", async () => {
  const f = fake();
  const first = await openReaderDb({ indexedDB: f.factory });
  const store = createIdbStore(first);
  await store.upsertSeen([seen("old")]);

  first.close();
  await store.upsertSeen([seen("new")]);
  f.latest().close();
  assert.deepEqual(await ids(store), ["new", "old"]);
  f.latest().close();
  await store.setMeta("marker", 7);
  f.latest().close();
  assert.equal(await store.getMeta("marker"), 7);
  f.latest().close();
  await store.removeSeen(["new"]);
  assert.deepEqual(await ids(store), ["old"]);
  assert.equal(f.opens(), 6);
});

test("a migration closing the legacy database leaves the current connection usable", async () => {
  const f = fake();
  const legacy = await f.openLegacy();
  await createIdbStore(legacy).upsertSeen([seen("legacy")]);
  const db = await openReaderDb({ indexedDB: f.factory });
  const store = createIdbStore(db);
  const legacyConnections = f.connections.filter((conn) => conn.name === LEGACY_DB_NAME);
  assert.equal(legacyConnections.length, 2);
  assert.equal(legacyConnections[1].closed, true);
  assert.equal(db.closed, false);
  assert.deepEqual(await ids(store), ["legacy"]);
  assert.equal(f.opens(), 1);

  db.close();
  await store.removeSeen(["legacy"]);
  assert.deepEqual(await ids(store), []);
  assert.deepEqual(f.rows(LEGACY_DB_NAME, "seen").map((row) => row.id), ["legacy"]);
  assert.equal(f.deleted.length, 0);
});

test("concurrent callers share one reopen and keep their write order", async () => {
  const f = fake();
  const db = await openReaderDb({ indexedDB: f.factory });
  const store = createIdbStore(db);
  await store.upsertSeen([seen("old")]);
  db.close();

  let release;
  f.gate = new Promise((resolve) => { release = resolve; });
  const writes = [
    store.upsertSeen([seen("a")]),
    store.allSeen(),
    store.upsertSeen([seen("b")]),
    store.removeSeen(["a"]),
    store.setMeta("marker", "saved"),
    store.getMeta("marker"),
  ];
  await tick();
  assert.equal(f.opens(), 2);
  release();
  const results = await Promise.all(writes);
  assert.deepEqual(results[1].map((row) => row.id).sort(), ["a", "old"]);
  assert.equal(results[5], "saved");
  assert.deepEqual(await ids(store), ["b", "old"]);
  assert.equal(f.opens(), 2);

  f.latest().close();
  f.latest().dispatchEvent(new Event("close"));
  assert.deepEqual(await ids(store), ["b", "old"]);
  assert.equal(f.opens(), 3);
});

test("versionchange closes the connection and a late event from it does not drop the replacement", async () => {
  const f = fake();
  const db = await openReaderDb({ indexedDB: f.factory });
  const store = createIdbStore(db);
  await store.upsertSeen([seen("old")]);
  db.dispatchEvent(new Event("versionchange"));
  assert.equal(db.closed, true);
  assert.deepEqual(await ids(store), ["old"]);
  const second = f.latest();
  db.dispatchEvent(new Event("close"));
  db.dispatchEvent(new Event("versionchange"));
  assert.equal(second.closed, false);
  assert.deepEqual(await ids(store), ["old"]);
  assert.equal(f.opens(), 2);
});

test("failed reopening reports a clear error once for all concurrent callers, without switching storage", async () => {
  const f = fake();
  const db = await openReaderDb({ indexedDB: f.factory });
  const store = createIdbStore(db);
  await store.upsertSeen([seen("old")]);
  db.close();
  f.failOpen = true;

  const results = await Promise.allSettled([
    store.allSeen(),
    store.upsertSeen([seen("new")]),
    store.getMeta("legacySeenMigratedFrom"),
  ]);
  for (const result of results) {
    assert.equal(result.status, "rejected");
    assert.match(result.reason.message, /Could not reconnect to the saved seen-post database/);
    assert.match(result.reason.message, /did not remove your saved history/);
    assert.match(result.reason.message, /simulated open failure/);
  }
  assert.equal(f.opens(), 2);
  assert.deepEqual(f.rows("unread-reader-for-x", "seen").map((row) => row.id), ["old"]);
  assert.equal(f.deleted.length, 0);

  f.failOpen = false;
  assert.deepEqual(await ids(store), ["old"]);
  assert.equal(f.opens(), 3);
});

test("a replacement connection that is also closed is tried only once", async () => {
  const f = fake();
  const db = await openReaderDb({ indexedDB: f.factory });
  const store = createIdbStore(db);
  db.close();
  f.openClosed = true;
  await assert.rejects(store.allSeen(), /Could not reconnect to the saved seen-post database/);
  assert.equal(f.opens(), 2);
});

test("a blocked reopen times out and closes a connection that arrives too late", async (t) => {
  const f = fake();
  const db = await openReaderDb({ indexedDB: f.factory });
  const store = createIdbStore(db);
  await store.upsertSeen([seen("old")]);
  db.close();
  let release;
  f.gate = new Promise((resolve) => { release = resolve; });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = store.allSeen();
  const assertion = assert.rejects(pending, /Could not reconnect.*timed out/);
  t.mock.timers.tick(10000);
  await assertion;
  t.mock.timers.reset();
  release();
  await tick();
  await tick();
  assert.equal(f.latest().closed, true);
  assert.deepEqual(await ids(store), ["old"]);
});

test("other storage errors are reported without retrying", async () => {
  const f = fake();
  const db = await openReaderDb({ indexedDB: f.factory });
  const store = createIdbStore(db);
  db.forcedError = new DOMException("Missing object store", "NotFoundError");
  assert.throws(() => store.allSeen(), /Missing object store/);
  assert.equal(f.opens(), 1);
});

function installReader(store) {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://x.com/home" });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  Object.defineProperty(globalThis, "sessionStorage", {
    value: dom.window.sessionStorage,
    configurable: true,
    writable: true,
  });
  document.cookie = "ct0=csrf";
  const now = Date.now();
  replaceReaderState({
    open: true,
    home: true,
    view: "following-recent",
    settings: { sortOrder: "oldest", retentionDays: 5, initialWindowHours: 6, sidebar: "wide" },
    posts: [],
    loadedPosts: [],
    items: [],
    bottomCursor: null,
    loading: false,
    restoring: false,
    statusText: "Ready",
    errorText: "",
    watermark: now - 3600_000,
    store,
    batchId: null,
    floor: null,
    until: null,
    signatures: { HomeLatestTimeline: fallbackSignature("HomeLatestTimeline") },
  });
  acceptPageMessage({
    source: "xfr-page",
    type: "captured-request",
    url: "https://x.com/i/api/graphql/abc123_DEF/HomeLatestTimeline",
    method: "POST",
    body: JSON.stringify({ variables: { count: 20 }, features: {} }),
    headers: { authorization: "Bearer test-token", "x-csrf-token": "csrf" },
  });
  const payload = {
    data: timelinePayload([
      rawTweet({ id: "100", text: "Already seen", createdAt: now - 120_000 }),
      rawTweet({ id: "101", text: "Fresh post", createdAt: now - 60_000 }),
    ]),
  };
  const real = window.postMessage.bind(window);
  window.postMessage = (data, origin) => {
    if (data?.source === "xfr-content" && data.type === "graphql") {
      queueMicrotask(() => {
        window.dispatchEvent(new window.MessageEvent("message", {
          data: { source: "xfr-page", id: data.id, ok: true, status: 200, body: JSON.stringify(payload) },
          origin: window.location.origin,
          source: window,
        }));
      });
      return;
    }
    real(data, origin);
  };
  paintReaderForTest();
  return dom;
}

async function untilIdle() {
  await new Promise((resolve) => setTimeout(resolve, 40));
  for (let i = 0; i < 100; i += 1) {
    const button = document.querySelector(".xfr-button.xfr-pull");
    if (!button || !button.disabled) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  assert.fail("reader did not finish loading");
}

test("closing and reopening the reader keeps the database, and a later pull recovers from a closed connection", async (t) => {
  const f = fake();
  const db = await openReaderDb({ indexedDB: f.factory });
  const store = createIdbStore(db);
  await store.upsertSeen([seen("100")]);
  const dom = installReader(store);
  t.after(() => { closeReaderForTest(); dom.window.close(); });

  closeReaderForTest();
  await openReaderForTest();
  assert.equal(db.closed, false);

  const diagnostic = await checkStorage({ store, indexedDB: f.factory, sessionStorage: dom.window.sessionStorage });
  assert.equal(diagnostic.status, "pass");
  assert.equal(db.closed, false);

  db.close();
  document.querySelector(".xfr-button.xfr-pull").click();
  await untilIdle();
  assert.deepEqual(readerStateForTest().posts.map((p) => p.id), ["101"]);
  assert.match(readerStateForTest().statusText, /Pulled 1 post/);
  assert.equal(f.opens(), 2);
});

test("failed pulls and older loads replace fetching progress with a failure status", async (t) => {
  const f = fake();
  const db = await openReaderDb({ indexedDB: f.factory });
  const store = createIdbStore(db);
  const dom = installReader(store);
  t.after(() => { closeReaderForTest(); dom.window.close(); });

  db.close();
  f.failOpen = true;
  document.querySelector(".xfr-button.xfr-pull").click();
  await untilIdle();
  assert.match(readerStateForTest().statusText, /Pull failed/);
  assert.match(document.querySelector(".xfr-status").textContent, /Pull failed/);
  assert.doesNotMatch(document.querySelector(".xfr-status").textContent, /Fetching Following/);
  assert.match(document.documentElement.textContent, /Could not reconnect to the saved seen-post database/);

  replaceReaderState({
    floor: Date.now() - 3600_000,
    until: Date.now(),
    batchId: "batch-A",
  });
  paintReaderForTest();
  const form = document.querySelector(".xfr-older");
  assert.ok(form);
  form.querySelector("input").value = "2";
  form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  await untilIdle();
  assert.match(readerStateForTest().statusText, /Could not load older posts/);
});

test("restoring a tab saved during a fetch does not restore stale fetching progress", async (t) => {
  const f = fake();
  const store = createIdbStore(await openReaderDb({ indexedDB: f.factory }));
  const dom = installReader(store);
  t.after(() => { closeReaderForTest(); dom.window.close(); });
  saveSession(dom.window.sessionStorage, {
    view: "following-recent",
    statusText: "Fetching Following · page 1",
    posts: [],
  }, { scrollTop: 0 });
  await openReaderForTest({ restore: true });
  assert.match(readerStateForTest().statusText, /interrupted/);
});
