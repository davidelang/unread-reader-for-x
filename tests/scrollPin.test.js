import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import {
  closeReaderForTest,
  handleVisibilityChange,
  handleWindowBlur,
  handleWindowFocus,
  paintReaderForTest,
  replaceReaderState,
} from "../src/content/main.js";
import { post } from "./helpers.js";

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function installDom() {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://x.com/home" });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
  return dom;
}

function mountFeed() {
  installDom();
  const now = Date.parse("2026-12-17T12:00:00Z");
  replaceReaderState({
    open: true,
    home: true,
    items: [
      {
        type: "post",
        id: "a",
        post: post({ id: "a", text: "stay put", createdAt: now, contentCreatedAt: now }),
      },
    ],
    posts: [{ id: "a" }],
    errorText: "",
    statusText: "Pulled 1 post.",
    signatures: {},
    auth: {},
  });
  paintReaderForTest();
  return document.querySelector(".xfr-feed");
}

test("visibility then focus does not leave a scroll listener after the pin window", async () => {
  const feed = mountFeed();
  feed.scrollTop = 460;
  handleWindowBlur();
  feed.scrollTop = 20;
  handleVisibilityChange();
  await delay(15);
  handleWindowFocus();
  assert.equal(feed.scrollTop, 460);
  await delay(200);
  feed.scrollTop = 180;
  feed.dispatchEvent(new window.Event("scroll"));
  assert.equal(feed.scrollTop, 180);
});

test("a wheel gesture releases the pin before the window ends", () => {
  const feed = mountFeed();
  feed.scrollTop = 460;
  handleWindowBlur();
  feed.scrollTop = 30;
  handleWindowFocus();
  assert.equal(feed.scrollTop, 460);
  feed.dispatchEvent(new window.Event("wheel"));
  feed.scrollTop = 275;
  feed.dispatchEvent(new window.Event("scroll"));
  assert.equal(feed.scrollTop, 275);
});

test("closing the reader removes the active pin", () => {
  const feed = mountFeed();
  feed.scrollTop = 460;
  handleWindowBlur();
  handleWindowFocus();
  closeReaderForTest();
  feed.scrollTop = 90;
  feed.dispatchEvent(new window.Event("scroll"));
  assert.equal(feed.scrollTop, 90);
  assert.equal(document.getElementById("xfr-root"), null);
});
