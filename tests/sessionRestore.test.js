import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import {
  acceptPageMessage,
  closeReaderForTest,
  handleVisibilityChange,
  openReaderForTest,
  readerStateForTest,
  replaceReaderState,
  runSyncPath,
  saveReaderSessionForTest,
} from "../src/content/main.js";
import {
  loadSession,
  saveSession,
  SESSION_OPEN_KEY,
  SESSION_STATE_KEY,
  snapshotSession,
} from "../src/lib/sessionState.js";
import { createMemoryStore } from "../src/storage/memoryStore.js";
import { post } from "./helpers.js";

/** Minimal sessionStorage stand-in; `limit` simulates the per-tab quota. */
function fakeStorage(limit = Infinity) {
  const map = new Map();
  return {
    map,
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem(key, value) {
      const text = String(value);
      let total = text.length;
      for (const [k, v] of map) if (k !== key) total += v.length;
      if (total > limit) {
        const error = new Error("quota");
        error.name = "QuotaExceededError";
        throw error;
      }
      map.set(key, text);
    },
    removeItem: (key) => void map.delete(key),
  };
}

function installTab(storage, { followingTab = false } = {}) {
  const tabs = followingTab
    ? '<div role="tab" aria-selected="true">Following</div>'
    : "";
  const dom = new JSDOM(`<!doctype html><html><body>${tabs}</body></html>`, { url: "https://x.com/home" });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  Object.defineProperty(globalThis, "sessionStorage", { value: storage, configurable: true, writable: true });
  Object.defineProperty(dom.window, "sessionStorage", { value: storage, configurable: true });
  return dom;
}

const now = Date.now();
function posts(ids) {
  return ids.map((id, index) =>
    post({ id, sourceId: id, text: `post ${id}`, createdAt: now - (index + 1) * 60_000, contentCreatedAt: now - (index + 1) * 60_000 }),
  );
}

/** Fresh content-script state, as after a reload of the tab. */
function freshState(store) {
  replaceReaderState({
    open: false,
    restoring: false,
    home: true,
    store,
    posts: [],
    items: [],
    view: "following-recent",
    rankedOrder: "ranked",
    floor: null,
    until: null,
    batchId: null,
    bottomCursor: null,
    sessionPriorSeenIds: null,
    droppedCount: 0,
    caughtUp: false,
    statusText: "",
    errorText: "",
    loading: false,
    expandedQuotes: {},
    expandedMedia: {},
    lastCaptureView: null,
    viewCaptures: {},
    pinnedScroll: null,
  });
}

async function openSession(view, ids, extra = {}) {
  const store = extra.store || createMemoryStore();
  const list = posts(ids);
  await store.upsertSeen(list.map((p) => ({ id: p.id, seenAt: now - 1000, batchId: "batch-A", role: "primary" })));
  replaceReaderState({
    open: true,
    restoring: false,
    home: true,
    store,
    view,
    rankedOrder: extra.rankedOrder || "ranked",
    posts: list,
    items: list.map((p) => ({ type: "post", id: p.id, post: p })),
    batchId: "batch-A",
    bottomCursor: extra.bottomCursor ?? "cursor-A",
    floor: extra.floor ?? null,
    until: extra.until ?? null,
    sessionPriorSeenIds: new Set(),
    droppedCount: 0,
    caughtUp: false,
    statusText: extra.statusText || "Loaded.",
    loading: false,
    expandedQuotes: {},
    expandedMedia: {},
    lastCaptureView: null,
  });
  sessionStorage.setItem(SESSION_OPEN_KEY, "1");
  saveReaderSessionForTest();
  return store;
}

function shownIds() {
  return [...document.querySelectorAll("#xfr-root .xfr-feed [data-item-id]")].map((node) => node.getAttribute("data-item-id"));
}

for (const view of ["for-you", "following-relevant", "following-recent"]) {
  test(`reload restores ${view} and its remaining posts instead of falling back to following-recent`, async () => {
    const storage = fakeStorage();
    installTab(storage);
    const store = await openSession(view, ["p1", "p2", "p3"], { rankedOrder: "newest" });
    // Simulate the reload: module state starts fresh, sessionStorage survives,
    // and X's Home tabs have not rendered (no role=tab in the DOM).
    freshState(store);
    installTab(storage);
    await openReaderForTest({ restore: true });
    const after = readerStateForTest();
    assert.equal(after.open, true);
    assert.equal(after.view, view);
    assert.equal(after.rankedOrder, "newest");
    assert.deepEqual(after.posts.map((p) => p.id).sort(), ["p1", "p2", "p3"]);
    assert.equal(after.items.length, 3);
    assert.equal(after.batchId, "batch-A");
    assert.equal(after.bottomCursor, "cursor-A");
    assert.equal(shownIds().length, 3);
  });
}

test("a reload with X showing the Following tab still keeps the saved For you session", async () => {
  const storage = fakeStorage();
  installTab(storage);
  const store = await openSession("for-you", ["a", "b"]);
  freshState(store);
  installTab(storage, { followingTab: true });
  await openReaderForTest({ restore: true });
  assert.equal(readerStateForTest().view, "for-you");
  assert.equal(readerStateForTest().items.length, 2);
});

test("background X traffic, focus/visibility, and the path check do not change a restored mode", async () => {
  const storage = fakeStorage();
  installTab(storage);
  const store = await openSession("following-relevant", ["r1", "r2"]);
  freshState(store);
  await openReaderForTest({ restore: true });
  acceptPageMessage({
    source: "xfr-page",
    type: "captured-request",
    url: "https://x.com/i/api/graphql/abc123_DEF/HomeLatestTimeline",
    method: "POST",
    body: JSON.stringify({ variables: { count: 20 }, features: {} }),
    headers: {},
  });
  handleVisibilityChange();
  runSyncPath();
  const after = readerStateForTest();
  assert.equal(after.view, "following-relevant");
  assert.equal(after.items.length, 2);
});

test("two tabs keep independent reader modes and loaded posts", async () => {
  const tabA = fakeStorage();
  const tabB = fakeStorage();

  installTab(tabA);
  const store = await openSession("for-you", ["a1", "a2", "a3"]);

  installTab(tabB);
  freshState(store);
  await openSession("following-recent", ["b1"], { store, floor: now - 3600_000, until: now });

  // Tab A reloads while tab B is open in another mode.
  installTab(tabA);
  freshState(store);
  await openReaderForTest({ restore: true });
  let state = readerStateForTest();
  assert.equal(state.view, "for-you");
  assert.deepEqual(state.posts.map((p) => p.id).sort(), ["a1", "a2", "a3"]);

  // Tab B reloads and gets its own session back.
  installTab(tabB);
  freshState(store);
  await openReaderForTest({ restore: true });
  state = readerStateForTest();
  assert.equal(state.view, "following-recent");
  assert.deepEqual(state.posts.map((p) => p.id), ["b1"]);
  assert.equal(state.floor, now - 3600_000);

  // Closing the reader in tab B leaves tab A's saved session alone.
  closeReaderForTest();
  assert.equal(tabB.getItem(SESSION_STATE_KEY), null);
  assert.equal(tabB.getItem(SESSION_OPEN_KEY), null);
  assert.ok(tabA.getItem(SESSION_STATE_KEY));
  assert.equal(loadSession(tabA).view, "for-you");
});

test("posts marked seen elsewhere while away are dropped on restore; the rest and the mode stay", async () => {
  const storage = fakeStorage();
  installTab(storage);
  const store = await openSession("for-you", ["s1", "s2", "s3", "s4"]);
  // Another tab pulled and recorded s2 and s4 under its own batch.
  await store.upsertSeen([
    { id: "s2", seenAt: Date.now(), batchId: "batch-other-tab", role: "primary" },
    { id: "s4", seenAt: Date.now(), batchId: "batch-other-tab", role: "primary" },
  ]);
  freshState(store);
  await openReaderForTest({ restore: true });
  const after = readerStateForTest();
  assert.equal(after.view, "for-you");
  assert.deepEqual(after.posts.map((p) => p.id).sort(), ["s1", "s3"]);
  assert.deepEqual(shownIds().sort(), ["s1", "s3"]);
  assert.equal(after.droppedCount, 2);
  // The saved copy is updated too, so a second reload stays consistent.
  assert.deepEqual(loadSession(storage).posts.map((p) => p.id).sort(), ["s1", "s3"]);
});

test("this tab's own seen records (same batch) are not treated as seen elsewhere", async () => {
  const storage = fakeStorage();
  installTab(storage);
  const store = await openSession("following-relevant", ["o1", "o2"]);
  freshState(store);
  await openReaderForTest({ restore: true });
  assert.equal(readerStateForTest().items.length, 2);
});

test("closing the reader clears this tab's saved session; reopening reads X's Home tab", async () => {
  const storage = fakeStorage();
  installTab(storage, { followingTab: true });
  const store = await openSession("for-you", ["c1"]);
  closeReaderForTest();
  assert.equal(storage.getItem(SESSION_STATE_KEY), null);
  assert.equal(storage.getItem(SESSION_OPEN_KEY), null);
  freshState(store);
  await openReaderForTest();
  const after = readerStateForTest();
  assert.equal(after.view, "following-recent");
  assert.equal(after.items.length, 0);
});

test("a boot without a saved session keeps the old behavior", async () => {
  const storage = fakeStorage();
  installTab(storage, { followingTab: true });
  freshState(createMemoryStore());
  storage.setItem(SESSION_OPEN_KEY, "1");
  await openReaderForTest({ restore: true });
  assert.equal(readerStateForTest().view, "following-recent");
});

test("sessionStorage quota: full payload falls back to a slim copy with the mode and cursor", () => {
  const big = posts(["q1", "q2", "q3"]).map((p) => ({ ...p, text: "x".repeat(2000) }));
  const state = {
    view: "following-relevant",
    rankedOrder: "oldest",
    posts: big,
    batchId: "batch-Q",
    bottomCursor: "cursor-Q",
    floor: 10,
    until: 20,
    caughtUp: false,
    statusText: "Loaded 3 new posts.",
    droppedCount: 1,
  };
  const storage = fakeStorage(1500);
  assert.equal(saveSession(storage, state, { scrollTop: 42 }), "slim");
  const loaded = loadSession(storage);
  assert.equal(loaded.view, "following-relevant");
  assert.equal(loaded.rankedOrder, "oldest");
  assert.equal(loaded.bottomCursor, "cursor-Q");
  assert.equal(loaded.batchId, "batch-Q");
  assert.equal(loaded.floor, 10);
  assert.equal(loaded.until, 20);
  assert.equal(loaded.statusText, "Loaded 3 new posts.");
  assert.equal(loaded.scrollTop, 42);
  assert.equal(loaded.postsIncluded, false);
  assert.deepEqual(loaded.posts, []);

  const tiny = fakeStorage(5);
  assert.equal(saveSession(tiny, state), "none");
  assert.equal(loadSession(tiny), null);

  const throwing = {
    getItem() {
      throw new Error("denied");
    },
    setItem() {
      throw new Error("denied");
    },
    removeItem() {
      throw new Error("denied");
    },
  };
  assert.equal(saveSession(throwing, state), "none");
  assert.equal(loadSession(throwing), null);
});

test("quota fallback during a real save keeps the tab's mode across reload", async () => {
  const storage = fakeStorage();
  installTab(storage);
  const store = await openSession("for-you", ["k1", "k2"]);
  const limited = fakeStorage(900);
  limited.setItem(SESSION_OPEN_KEY, "1");
  Object.defineProperty(globalThis, "sessionStorage", { value: limited, configurable: true, writable: true });
  replaceReaderState({
    posts: posts(["k1", "k2"]).map((p) => ({ ...p, text: "y".repeat(3000) })),
  });
  saveReaderSessionForTest();
  assert.equal(loadSession(limited).postsIncluded, false);
  freshState(store);
  await openReaderForTest({ restore: true });
  assert.equal(readerStateForTest().view, "for-you");
  assert.equal(readerStateForTest().batchId, "batch-A");
});

test("snapshot round-trips Sets and ignores corrupt data", () => {
  const snap = snapshotSession({ view: "for-you", sessionPriorSeenIds: new Set(["1", "2"]), posts: [] });
  assert.deepEqual(snap.sessionPriorSeenIds, ["1", "2"]);
  const storage = fakeStorage();
  storage.setItem(SESSION_STATE_KEY, "{not json");
  assert.equal(loadSession(storage), null);
  storage.setItem(SESSION_STATE_KEY, JSON.stringify({ view: "bogus" }));
  assert.equal(loadSession(storage), null);
});
