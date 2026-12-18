import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { buildDiagnosticsReport } from "../src/lib/diagnostics.js";
import { captureScrollAnchor, restoreScrollAnchor } from "../src/lib/scrollAnchor.js";
import { combinedQuotesLabel } from "../src/lib/statusLine.js";
import { patchLikeButtons, renderReader } from "../src/content/render.js";
import { post } from "./helpers.js";

test("combined quote status names the quotes and the groups", () => {
  assert.equal(combinedQuotesLabel([]), "");
  assert.equal(combinedQuotesLabel([{ type: "post", id: "a" }]), "");
  assert.equal(
    combinedQuotesLabel([{ type: "quoteGroup", comments: [{}, {}, {}] }]),
    "Combined 3 quotes into 1 group",
  );
  assert.equal(
    combinedQuotesLabel([
      { type: "quoteGroup", comments: [{}, {}, {}, {}] },
      { type: "quoteGroup", comments: [{}, {}, {}] },
    ]),
    "Combined 7 quotes into 2 groups",
  );
});

test("diagnostics report keeps version, counts, and scroll events, and drops secrets", () => {
  const report = buildDiagnosticsReport({
    version: "1.4.1",
    sortOrder: "oldest",
    itemCount: 12,
    postCount: 20,
    quoteGroupCount: 2,
    scrollTop: 640,
    scrollHeight: 8000,
    clientHeight: 900,
    authorization: "Bearer SECRET-TOKEN",
    cookie: "ct0=super-secret-cookie",
    postText: "Sarah wrote a secret sentence",
    events: [
      { at: "2026-12-17T10:00:00.000Z", reason: "like", anchorId: "post-9", before: 640, after: 640, scrollHeight: 8000, clientHeight: 900, text: "do not copy" },
      { at: "2026-12-17T10:00:01.000Z", reason: "pull", anchorId: null, before: 0, after: 0, scrollHeight: 100, clientHeight: 90 },
    ],
  });
  assert.match(report, /Unread Reader for X 1\.4\.1/);
  assert.match(report, /Sort: oldest/);
  assert.match(report, /Items: 12/);
  assert.match(report, /scrollTop: 640/);
  assert.match(report, /like anchor=post-9 before=640 after=640/);
  assert.equal(report.includes("SECRET"), false);
  assert.equal(report.includes("Bearer"), false);
  assert.equal(report.includes("ct0"), false);
  assert.equal(report.includes("secret sentence"), false);
  assert.equal(report.includes("do not copy"), false);
});

test("scroll restore keeps the same item at the same offset when media above collapses", () => {
  const visible = {
    id: "post-9",
    rect: { top: 30, bottom: 400 },
  };
  const feed = {
    scrollTop: 500,
    getBoundingClientRect: () => ({ top: 0, bottom: 800 }),
    querySelectorAll: () => [
      { getAttribute: () => "above", getBoundingClientRect: () => ({ top: -200, bottom: -10 }) },
      { getAttribute: () => visible.id, getBoundingClientRect: () => visible.rect },
    ],
    querySelector: (selector) => (selector.includes(visible.id) ? {
      getBoundingClientRect: () => ({ top: -80, bottom: 200 }),
    } : null),
  };
  const anchor = captureScrollAnchor(feed);
  assert.equal(anchor.id, "post-9");
  assert.equal(anchor.offset, 30);
  const restored = restoreScrollAnchor(feed, anchor);
  assert.equal(restored.scrollTop, 390);
  assert.equal(feed.scrollTop, 390);
});

test("liking patches the button and leaves the feed scroll where it was", () => {
  const dom = new JSDOM("<!doctype html><body><div id='root'></div></body>");
  const root = dom.window.document.getElementById("root");
  const now = Date.parse("2026-12-17T12:00:00Z");
  renderReader(root, {
    items: [
      {
        type: "post",
        id: "a",
        post: post({
          id: "a",
          text: "first",
          createdAt: now,
          contentCreatedAt: now,
          metrics: { replies: 0, reposts: 0, likes: 4, views: 0 },
          media: [{ type: "photo", url: "https://pbs.twimg.com/media/a.jpg", previewUrl: "https://pbs.twimg.com/media/a.jpg", width: 1200, height: 700, alt: "" }],
        }),
      },
      {
        type: "post",
        id: "b",
        post: post({ id: "b", text: "second", createdAt: now + 1, contentCreatedAt: now + 1, author: { id: "u2", screenName: "bea", name: "Bea", avatar: "" } }),
      },
    ],
    sortOrder: "oldest",
    retentionDays: 5,
    initialWindowHours: 6,
    loading: false,
    statusText: "Pulled 2 posts.",
    errorText: "",
    windowLabel: "",
    droppedCount: 0,
    signature: { timeline: "live", like: "live", unlike: "live", reply: "live", auth: "captured", csrf: true },
    expandedQuotes: {},
    expandedMedia: {},
    replyingId: null,
    drafts: {},
    replyNotes: {},
    now,
    watermark: now,
    storageWarning: "",
  }, {});
  const feed = root.querySelector(".xfr-feed");
  feed.scrollTop = 480;
  const feedNode = feed;
  patchLikeButtons(root, "b", { liked: true, likes: 5 });
  assert.equal(root.querySelector(".xfr-feed"), feedNode);
  assert.equal(feed.scrollTop, 480);
  const button = root.querySelector('[data-like-for="b"]');
  assert.equal(button.getAttribute("aria-pressed"), "true");
  assert.equal(button.querySelector(".xfr-like-label").textContent, "Unlike");
  assert.equal(button.querySelector(".xfr-count").textContent, "5");
  assert.equal(root.querySelector('[data-like-for="a"] .xfr-like-label').textContent, "Like");
});
