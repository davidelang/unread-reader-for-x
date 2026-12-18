import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import {
  finishPullScrollForTest,
  handleReaderKeydown,
  handleWindowBlur,
  handleWindowFocus,
  paintReaderForTest,
  replaceReaderState,
} from "../src/content/main.js";
import { post } from "./helpers.js";

function installDom() {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://x.com/home" });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  return dom;
}

function mount() {
  const dom = installDom();
  const now = Date.parse("2026-12-17T12:00:00Z");
  replaceReaderState({
    open: true,
    home: true,
    items: [
      {
        type: "post",
        id: "a",
        post: post({ id: "a", text: "hello there", createdAt: now, contentCreatedAt: now }),
      },
      {
        type: "post",
        id: "b",
        post: post({
          id: "b",
          text: "second",
          createdAt: now + 1000,
          contentCreatedAt: now + 1000,
          author: { id: "u2", screenName: "bea", name: "Bea", avatar: "" },
        }),
      },
    ],
    posts: [{ id: "a" }, { id: "b" }],
    errorText: "",
    statusText: "Ready",
    replyingId: null,
    drafts: {},
    focusReply: false,
    signatures: {},
    auth: {},
    pinnedScroll: null,
    scrollToTop: false,
    settings: { sortOrder: "oldest", retentionDays: 5, initialWindowHours: 6, sidebar: "wide" },
  });
  paintReaderForTest();
  const feed = document.querySelector(".xfr-feed");
  Object.defineProperty(feed, "scrollHeight", { configurable: true, get: () => 2400 });
  Object.defineProperty(feed, "clientHeight", { configurable: true, get: () => 400 });
  return { dom, feed };
}

function key(name, extra = {}) {
  return new window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...extra });
}

test("Pull unread returns the feed to the top and drops the old pin", () => {
  const { feed } = mount();
  feed.scrollTop = 640;
  handleWindowBlur();
  finishPullScrollForTest();
  const next = document.querySelector(".xfr-feed");
  assert.equal(next.scrollTop, 0);
  next.scrollTop = 180;
  next.dispatchEvent(new window.Event("scroll"));
  handleWindowFocus();
  next.scrollTop = 220;
  next.dispatchEvent(new window.Event("scroll"));
  assert.equal(next.scrollTop, 220);
});

test("Home, End, PageUp, and PageDown scroll the feed after a header or post button click", () => {
  const { feed } = mount();
  feed.scrollTop = 200;
  document.querySelector(".xfr-sidebar button").focus();
  const end = key("End");
  handleReaderKeydown(end);
  assert.equal(end.defaultPrevented, true);
  assert.equal(feed.scrollTop, 2400);

  document.querySelector(".xfr-sidebar button").focus();
  handleReaderKeydown(key("Home"));
  assert.equal(feed.scrollTop, 0);

  document.querySelector(".xfr-sidebar button").focus();
  handleReaderKeydown(key("PageDown"));
  assert.equal(feed.scrollTop, 360);

  document.querySelector("[data-like-for]").focus();
  handleReaderKeydown(key("PageUp"));
  assert.equal(feed.scrollTop, 0);

  document.querySelector("[data-like-for]").focus();
  handleReaderKeydown(key("ArrowDown"));
  assert.equal(feed.scrollTop, 48);
  handleReaderKeydown(key("ArrowUp"));
  assert.equal(feed.scrollTop, 0);

  const modified = key("Home", { ctrlKey: true });
  feed.scrollTop = 80;
  handleReaderKeydown(modified);
  assert.equal(modified.defaultPrevented, false);
  assert.equal(feed.scrollTop, 80);

  replaceReaderState({
    settings: { sortOrder: "oldest", retentionDays: 5, initialWindowHours: 6, sidebar: "narrow" },
  });
  paintReaderForTest();
  const narrowFeed = document.querySelector(".xfr-feed");
  Object.defineProperty(narrowFeed, "scrollHeight", { configurable: true, get: () => 2400 });
  Object.defineProperty(narrowFeed, "clientHeight", { configurable: true, get: () => 400 });
  narrowFeed.scrollTop = 90;
  document.querySelector('.xfr-sidebar button[aria-label="Pull unread"]').focus();
  handleReaderKeydown(key("End"));
  assert.equal(narrowFeed.scrollTop, 2400);
  handleReaderKeydown(key("Home"));
  assert.equal(narrowFeed.scrollTop, 0);
});

test("Home and End inside a reply or input leave the cursor alone", () => {
  const { feed } = mount();
  replaceReaderState({ replyingId: "a", drafts: { a: "hello there" }, focusReply: false });
  paintReaderForTest();
  const box = document.querySelector("textarea");
  const liveFeed = document.querySelector(".xfr-feed");
  Object.defineProperty(liveFeed, "scrollHeight", { configurable: true, get: () => 2400 });
  Object.defineProperty(liveFeed, "clientHeight", { configurable: true, get: () => 400 });
  liveFeed.scrollTop = 500;
  box.focus();
  box.setSelectionRange(4, 4);
  const home = key("Home");
  handleReaderKeydown(home);
  assert.equal(home.defaultPrevented, false);
  assert.equal(liveFeed.scrollTop, 500);
  assert.equal(box.selectionStart, 4);

  const input = document.querySelector('.xfr-older input[type="number"]');
  input.focus();
  input.value = "12";
  const end = key("End");
  handleReaderKeydown(end);
  assert.equal(end.defaultPrevented, false);
  assert.equal(liveFeed.scrollTop, 500);

  const escape = key("Escape");
  handleReaderKeydown(escape);
  assert.equal(document.querySelector("textarea"), null);
  assert.ok(document.getElementById("xfr-root"));
});
