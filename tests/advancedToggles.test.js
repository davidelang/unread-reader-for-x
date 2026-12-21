import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import {
  closeReaderForTest,
  openReaderForTest,
  paintReaderForTest,
  readerStateForTest,
  replaceReaderState,
  saveReaderSessionForTest,
} from "../src/content/main.js";
import { renderReader } from "../src/content/render.js";
import { normalizeSettings } from "../src/lib/settings.js";
import { collectPlusBatch } from "../src/lib/paging.js";
import { transformTimeline } from "../src/lib/transform.js";
import { SESSION_OPEN_KEY } from "../src/lib/sessionState.js";
import { createMemoryStore } from "../src/storage/memoryStore.js";
import { post, quotedSnapshot, rawTweet, timelinePayload } from "./helpers.js";

const now = Date.now();
const HOUR = 60 * 60 * 1000;
const ada = { id: "u-ada", screenName: "ada", name: "Ada", avatar: "" };
const bea = { id: "u-bea", screenName: "bea", name: "Bea", avatar: "" };
const rocket = quotedSnapshot({ id: "rocket", text: "liftoff" });

function quote(id, createdAt) {
  return post({
    id,
    sourceId: id,
    kind: "quote",
    createdAt,
    contentCreatedAt: createdAt,
    text: "quote " + id,
    quotedPostId: "rocket",
    quotedPost: rocket,
    author: { id: "u-" + id, screenName: id, name: id, avatar: "" },
  });
}

function threadPart(id, createdAt, extra = {}) {
  return post({
    id,
    sourceId: id,
    createdAt,
    contentCreatedAt: createdAt,
    text: "part " + id,
    author: ada,
    conversationId: "100",
    ...extra,
  });
}

const priorSeen = [
  { id: "seen-1", seenAt: now - HOUR, batchId: "batch-old", role: "primary" },
  { id: "seen-2", seenAt: now - HOUR, batchId: "batch-old", role: "underlying" },
];

function batch() {
  return [
    post({ id: "seen-1", sourceId: "seen-1", createdAt: now - 5 * HOUR, contentCreatedAt: now - 5 * HOUR }),
    post({
      id: "seen-2",
      sourceId: "repost-seen-2",
      createdAt: now - 4 * HOUR,
      contentCreatedAt: now - 30 * HOUR,
      repostedBy: bea,
    }),
    post({ id: "fresh", sourceId: "fresh", createdAt: now - 3 * HOUR, contentCreatedAt: now - 3 * HOUR }),
    threadPart("100", now - 2.5 * HOUR),
    threadPart("102", now - 2 * HOUR, { replyToStatusId: "100", replyToUserId: "u-ada" }),
    quote("q1", now - 1.5 * HOUR),
    quote("q2", now - HOUR),
  ];
}

function run(options = {}) {
  return transformTimeline({
    posts: batch(),
    seenRecords: priorSeen,
    batchId: "batch-now",
    order: "oldest",
    now,
    retentionDays: 5,
    ...options,
  });
}

function shape(items) {
  return items.map((item) => {
    if (item.type === "threadGroup") return "thread:" + item.posts.map((p) => p.id).join(",");
    if (item.type === "quoteGroup") return "quotes:" + item.comments.map((p) => p.id).join(",");
    if (item.post?.sourceId && item.post.sourceId !== item.id) return "repost:" + item.id;
    return item.id;
  });
}

test("advanced toggles default to on, and only an explicit false turns one off", () => {
  const defaults = normalizeSettings({});
  assert.equal(defaults.filtering, true);
  assert.equal(defaults.threading, true);
  assert.equal(defaults.combineQuotes, true);
  const off = normalizeSettings({ filtering: false, threading: false, combineQuotes: false });
  assert.deepEqual([off.filtering, off.threading, off.combineQuotes], [false, false, false]);
  const mixed = normalizeSettings({ threading: false });
  assert.deepEqual([mixed.filtering, mixed.threading, mixed.combineQuotes], [true, false, true]);
});

test("default: already-seen posts and seen plain reposts are hidden, threads and quotes grouped", () => {
  const result = run();
  assert.deepEqual(shape(result.items), ["fresh", "thread:100,102", "quotes:q1,q2"]);
  assert.deepEqual(result.dropped.map((d) => d.reason).sort(), ["already-seen", "plain-repost-seen"]);
});

test("filtering off shows already-seen posts and seen plain reposts; threading and quote combining still apply", () => {
  const result = run({ filtering: false });
  assert.deepEqual(shape(result.items), ["seen-1", "repost:seen-2", "fresh", "thread:100,102", "quotes:q1,q2"]);
  assert.equal(result.dropped.length, 0);
});

test("threading off renders thread parts as separate posts; filtering and quote combining still apply", () => {
  const result = run({ threading: false });
  assert.deepEqual(shape(result.items), ["fresh", "100", "102", "quotes:q1,q2"]);
  assert.equal(result.dropped.length, 2);
});

test("combining quotes off renders each quote on its own; filtering and threading still apply", () => {
  const result = run({ combineQuotes: false });
  assert.deepEqual(shape(result.items), ["fresh", "thread:100,102", "q1", "q2"]);
  assert.equal(result.dropped.length, 2);
});

test("all three off: seen posts and reposts shown, nothing grouped or combined", () => {
  const result = run({ filtering: false, threading: false, combineQuotes: false });
  assert.deepEqual(shape(result.items), ["seen-1", "repost:seen-2", "fresh", "100", "102", "q1", "q2"]);
});

test("combining quotes off also keeps a quoted base post as its own card", () => {
  const posts = [post({ id: "rocket", sourceId: "rocket", createdAt: now - 3 * HOUR }), quote("q1", now - HOUR)];
  const on = transformTimeline({ posts, batchId: "b", now, priorSeenIds: new Set() });
  assert.deepEqual(shape(on.items), ["q1"]);
  const off = transformTimeline({ posts, batchId: "b", now, priorSeenIds: new Set(), combineQuotes: false });
  assert.deepEqual(shape(off.items), ["rocket", "q1"]);
});

test("+50 with filtering off counts loaded posts, including ones already seen", async () => {
  const pages = [];
  const fetchPage = async ({ cursor }) => {
    const index = cursor ? Number(cursor) : 0;
    pages.push(index);
    const ids = [0, 1, 2].map((k) => String(index * 3 + k + 1));
    return timelinePayload(ids.map((id) => rawTweet({ id, text: id })), { cursor: String(index + 1) });
  };
  const seenIds = ["1", "2", "3", "4", "5", "7"];
  const on = await collectPlusBatch({ fetchPage, seenIds, targetCount: 3, cursor: null });
  assert.deepEqual(on.posts.map((p) => p.id), ["6", "8", "9"]);
  pages.length = 0;
  const off = await collectPlusBatch({ fetchPage, seenIds, targetCount: 3, cursor: null, includeSeen: true });
  assert.deepEqual(off.posts.map((p) => p.id), ["1", "2", "3"]);
  assert.equal(off.added, 3);
  assert.equal(pages.length, 1);
});

// ---- UI ----

function fakeStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => void map.set(key, String(value)),
    removeItem: (key) => void map.delete(key),
  };
}

function installTab(storage) {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://x.com/home" });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.HTMLImageElement = dom.window.HTMLImageElement;
  Object.defineProperty(globalThis, "sessionStorage", { value: storage, configurable: true, writable: true });
  Object.defineProperty(dom.window, "sessionStorage", { value: storage, configurable: true });
  return dom;
}

function mockChromeStorage() {
  const data = {};
  globalThis.chrome = {
    storage: {
      local: {
        get(keys, cb) {
          const out = {};
          for (const key of Array.isArray(keys) ? keys : [keys]) if (key in data) out[key] = data[key];
          cb(out);
        },
        set(items, cb) {
          Object.assign(data, JSON.parse(JSON.stringify(items)));
          cb?.();
        },
        remove(keys, cb) {
          for (const key of keys) delete data[key];
          cb?.();
        },
      },
    },
  };
  return data;
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

async function loadedReader({ sidebar = "wide", settings = {}, store } = {}) {
  const storage = fakeStorage();
  installTab(storage);
  const seenStore = store || createMemoryStore();
  await seenStore.upsertSeen(priorSeen);
  const list = batch();
  const prior = new Set(priorSeen.map((r) => r.id));
  const result = transformTimeline({
    posts: list,
    seenRecords: priorSeen,
    batchId: "batch-now",
    priorSeenIds: prior,
    order: "oldest",
    now,
    filtering: settings.filtering !== false,
    threading: settings.threading !== false,
    combineQuotes: settings.combineQuotes !== false,
  });
  const droppedKeys = new Set(result.dropped.map((d) => d.post.sourceId));
  replaceReaderState({
    open: true,
    restoring: false,
    home: true,
    store: seenStore,
    settings: normalizeSettings({ sidebar, ...settings }),
    view: "following-recent",
    rankedOrder: "ranked",
    posts: list.filter((p) => !droppedKeys.has(p.sourceId)),
    loadedPosts: list,
    items: result.items,
    batchId: "batch-now",
    sessionPriorSeenIds: prior,
    droppedCount: result.dropped.length,
    caughtUp: false,
    statusText: "Pulled.",
    loading: false,
    expandedQuotes: {},
    expandedMedia: {},
    advancedOpen: false,
    focusSidebar: null,
  });
  sessionStorage.setItem(SESSION_OPEN_KEY, "1");
  paintReaderForTest();
  return { storage, store: seenStore };
}

function itemIds() {
  return [...document.querySelectorAll("#xfr-root .xfr-feed [data-item-id]")].map((n) => n.getAttribute("data-item-id"));
}

function status() {
  return document.querySelector("#xfr-root .xfr-status")?.textContent || "";
}

function advancedBox(key) {
  return document.querySelector('#xfr-root .xfr-advanced input[data-xfr-advanced="' + key + '"]');
}

async function setBox(key, checked) {
  const box = advancedBox(key);
  assert.ok(box, "Advanced toggle " + key + " exists");
  box.checked = checked;
  box.dispatchEvent(new document.defaultView.Event("change"));
  await tick();
  await tick();
}

for (const sidebar of ["wide", "narrow"]) {
  test("Advanced section in the " + sidebar + " sidebar has three independent persisted toggles", async () => {
    const saved = mockChromeStorage();
    await loadedReader({ sidebar });
    if (sidebar === "narrow") {
      const icon = document.querySelector("#xfr-root [data-xfr-advanced-button]");
      assert.ok(icon, "narrow sidebar has an Advanced icon");
      assert.equal(document.querySelector("#xfr-root .xfr-advanced"), null);
      icon.click();
      await tick();
      assert.equal(document.querySelector("#xfr-root .xfr-sidebar").getAttribute("data-sidebar"), "wide");
    }
    const advanced = document.querySelector("#xfr-root .xfr-advanced");
    assert.ok(advanced, "Advanced section rendered");
    assert.equal(advanced.querySelector("summary").textContent, "Advanced");
    if (sidebar === "narrow") assert.equal(advanced.open, true);
    const labels = [...advanced.querySelectorAll(".xfr-advanced-toggle span")].map((n) => n.textContent);
    assert.deepEqual(labels, ["Filter already-seen posts", "Group threads", "Combine quotes / replies"]);
    for (const key of ["filtering", "threading", "combineQuotes"]) assert.equal(advancedBox(key).checked, true);
    assert.ok(document.querySelector("#xfr-root .xfr-connection"), "Connection still present");
    assert.ok(document.querySelector("#xfr-root .xfr-about"), "About still present");

    assert.deepEqual(itemIds(), ["fresh", "thread:100", "group:rocket"]);
    assert.match(status(), /Hid 2 plain reposts already seen/);

    await setBox("filtering", false);
    assert.deepEqual(itemIds(), ["seen-1", "seen-2", "fresh", "thread:100", "group:rocket"]);
    assert.doesNotMatch(status(), /Hid \d+ plain reposts/);
    assert.match(status(), /Filter already-seen posts off/);
    assert.equal(document.querySelectorAll("#xfr-root .xfr-thread").length, 1);
    assert.equal(saved["xfr-settings"].filtering, false);
    assert.equal(document.querySelector("#xfr-root .xfr-advanced").open, true, "Advanced stays open after a toggle");

    await setBox("threading", false);
    assert.equal(document.querySelectorAll("#xfr-root .xfr-thread").length, 0);
    assert.deepEqual(itemIds(), ["seen-1", "seen-2", "fresh", "100", "102", "group:rocket"]);
    assert.equal(saved["xfr-settings"].threading, false);
    assert.equal(saved["xfr-settings"].filtering, false);

    await setBox("combineQuotes", false);
    assert.deepEqual(itemIds(), ["seen-1", "seen-2", "fresh", "100", "102", "q1", "q2"]);
    assert.equal(saved["xfr-settings"].combineQuotes, false);

    await setBox("filtering", true);
    assert.deepEqual(itemIds(), ["fresh", "100", "102", "q1", "q2"]);
    assert.match(status(), /Hid 2 plain reposts already seen/);
    assert.deepEqual(
      [saved["xfr-settings"].filtering, saved["xfr-settings"].threading, saved["xfr-settings"].combineQuotes],
      [true, false, false],
    );

    await setBox("threading", true);
    await setBox("combineQuotes", true);
    assert.deepEqual(itemIds(), ["fresh", "thread:100", "group:rocket"]);
    closeReaderForTest();
  });
}

test("session restore keeps already-seen posts when filtering is off, and still groups threads and quotes", async () => {
  mockChromeStorage();
  const { storage, store } = await loadedReader({ settings: { filtering: false } });
  assert.ok(itemIds().includes("seen-1"));
  saveReaderSessionForTest();
  installTab(storage);
  replaceReaderState({
    open: false,
    restoring: false,
    home: true,
    store,
    settings: normalizeSettings({ filtering: false }),
    posts: [],
    loadedPosts: [],
    items: [],
    batchId: null,
    sessionPriorSeenIds: null,
    droppedCount: 0,
    statusText: "",
  });
  await store.upsertSeen([{ id: "fresh", seenAt: Date.now(), batchId: "batch-other", role: "primary" }]);
  await openReaderForTest({ restore: true });
  const after = readerStateForTest();
  assert.equal(after.batchId, "batch-now");
  assert.deepEqual(itemIds(), ["seen-1", "seen-2", "fresh", "thread:100", "group:rocket"]);
  assert.equal(after.droppedCount, 0);
  assert.doesNotMatch(status(), /Hid \d+ plain reposts/);
  closeReaderForTest();
});

test("session restore still drops already-seen posts when filtering is on", async () => {
  mockChromeStorage();
  const { storage, store } = await loadedReader({ settings: { filtering: false } });
  saveReaderSessionForTest();
  installTab(storage);
  replaceReaderState({
    open: false,
    restoring: false,
    home: true,
    store,
    settings: normalizeSettings({ filtering: true }),
    posts: [],
    loadedPosts: [],
    items: [],
    batchId: null,
    sessionPriorSeenIds: null,
    droppedCount: 0,
  });
  await openReaderForTest({ restore: true });
  assert.deepEqual(itemIds(), ["fresh", "thread:100", "group:rocket"]);
  closeReaderForTest();
});

test("renderReader draws the Advanced toggles reflecting each setting", () => {
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>");
  const root = dom.window.document.getElementById("root");
  renderReader(root, { items: [], sidebar: "wide", filtering: false, threading: true, combineQuotes: false }, {});
  const boxes = [...root.querySelectorAll(".xfr-advanced input")].map((n) => [n.getAttribute("data-xfr-advanced"), n.checked]);
  assert.deepEqual(boxes, [["filtering", false], ["threading", true], ["combineQuotes", false]]);
  assert.match(root.querySelector(".xfr-status").textContent, /Filtering off/);
});
