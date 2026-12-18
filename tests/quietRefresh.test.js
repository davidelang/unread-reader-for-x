import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { buildDiagnosticsReport } from "../src/lib/diagnostics.js";
import {
  acceptPageMessage,
  diagnosticEvents,
  handleVisibilityChange,
  handleWindowBlur,
  handleWindowFocus,
  paintReaderForTest,
  readerPaintCount,
  replaceReaderState,
  runSyncPath,
} from "../src/content/main.js";
import { post } from "./helpers.js";

function installDom() {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://x.com/home" });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  return dom;
}

function captureMessage(operation = "HomeLatestTimeline") {
  return {
    source: "xfr-page",
    type: "captured-request",
    url: `https://x.com/i/api/graphql/abc123_DEF/${operation}`,
    method: "POST",
    body: JSON.stringify({
      variables: { count: 20, seenTweetIds: ["999"] },
      features: { view_counts_everywhere_api_enabled: true },
      fieldToggles: { withPayments: false },
    }),
    headers: {
      authorization: "Bearer live-token-SHOULD-NOT-LEAK",
      "x-csrf-token": "csrf-secret-value",
    },
  };
}

test("captured-request updates Connection without rebuilding the feed or moving scroll", () => {
  installDom();
  const now = Date.parse("2026-12-17T12:00:00Z");
  replaceReaderState({
    open: true,
    home: true,
    items: [
      {
        type: "post",
        id: "a",
        post: post({ id: "a", text: "Keep this post still", createdAt: now, contentCreatedAt: now }),
      },
    ],
    posts: [{ id: "a" }],
    errorText: "",
    statusText: "Pulled 1 post.",
    signatures: {},
    auth: {},
  });
  paintReaderForTest();
  const feed = document.querySelector(".xfr-feed");
  const postNode = feed.querySelector('[data-item-id="a"]');
  const banner = document.querySelector("[data-xfr-timeline-banner]");
  feed.scrollTop = 460;
  assert.ok(banner);
  assert.match(banner.textContent, /has not seen/);
  const paints = readerPaintCount();
  document.cookie = "ct0=csrf-secret-value";

  const first = acceptPageMessage(captureMessage());
  assert.equal(first.rebuilt, false);
  assert.equal(first.patched, true);
  assert.equal(readerPaintCount(), paints);
  assert.equal(document.querySelector(".xfr-feed"), feed);
  assert.equal(feed.querySelector('[data-item-id="a"]'), postNode);
  assert.equal(feed.scrollTop, 460);
  assert.equal(document.querySelector("[data-xfr-timeline-banner]"), null);
  const timeline = document.querySelector('[data-connection-value="timeline"]');
  const cookie = document.querySelector('[data-connection-value="csrf"]');
  assert.equal(timeline.textContent, "captured from X");
  assert.equal(cookie.textContent, "present");
  assert.equal(document.body.textContent.includes("live-token-SHOULD-NOT-LEAK"), false);
  assert.equal(document.body.textContent.includes("csrf-secret-value"), false);

  const again = acceptPageMessage(captureMessage());
  assert.equal(again.patched, false);
  assert.equal(again.rebuilt, false);
  assert.equal(readerPaintCount(), paints);
  assert.equal(document.querySelector(".xfr-feed"), feed);
  assert.equal(document.querySelector('[data-connection-value="timeline"]'), timeline);
  assert.equal(feed.scrollTop, 460);

  const ignored = acceptPageMessage(captureMessage("SearchTimeline"));
  assert.equal(ignored.applied, false);
  assert.equal(document.querySelector(".xfr-feed"), feed);
  assert.equal(feed.scrollTop, 460);
  assert.equal(readerPaintCount(), paints);

  runSyncPath();
  assert.equal(readerPaintCount(), paints);
  assert.equal(document.querySelector(".xfr-feed"), feed);
  assert.equal(feed.scrollTop, 460);

  handleWindowBlur();
  feed.scrollTop = 40;
  handleWindowFocus();
  assert.equal(feed.scrollTop, 460);
  feed.scrollTop = 15;
  feed.dispatchEvent(new window.Event("scroll"));
  assert.equal(feed.scrollTop, 460);

  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
  feed.scrollTop = 300;
  handleVisibilityChange();
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
  feed.scrollTop = 8;
  handleVisibilityChange();
  assert.equal(feed.scrollTop, 300);

  const report = buildDiagnosticsReport({
    version: "1.0.5",
    sortOrder: "oldest",
    itemCount: 1,
    postCount: 1,
    quoteGroupCount: 0,
    scrollTop: feed.scrollTop,
    scrollHeight: feed.scrollHeight,
    clientHeight: feed.clientHeight,
    authorization: "Bearer live-token-SHOULD-NOT-LEAK",
    cookie: "ct0=csrf-secret-value",
    postText: "Keep this post still",
    events: diagnosticEvents(),
  });
  assert.match(report, /captured-request anchor=HomeLatestTimeline/);
  assert.match(report, /note=connection/);
  assert.match(report, /note=unchanged/);
  assert.match(report, /focus anchor=- .*note=pinned/);
  assert.match(report, /visibility anchor=- .*note=hidden/);
  assert.match(report, /visibility anchor=- .*note=pinned/);
  assert.equal(report.includes("live-token"), false);
  assert.equal(report.includes("csrf-secret"), false);
  assert.equal(report.includes("Keep this post still"), false);
  assert.equal(report.includes("SHOULD-NOT-LEAK"), false);
});
