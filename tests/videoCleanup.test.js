import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { JSDOM } from "jsdom";
import {
  renderReader,
  patchLikeButtons,
  patchQuietChrome,
  updateReplyCounter,
} from "../src/content/render.js";
import {
  closeReaderForTest,
  paintReaderForTest,
  replaceReaderState,
} from "../src/content/main.js";
import { post, quotedSnapshot } from "./helpers.js";

const videoMedia = (type = "video") => ({
  type,
  url: "https://video.twimg.com/ext_tw_video/1/video.mp4",
  width: 600,
  height: 1000,
});

function item(id = "a", type = "video") {
  return { type: "post", id, post: post({ id, media: [videoMedia(type)] }) };
}

function setup(t) {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://x.com/home" });
  const { window } = dom;
  const document = window.document;
  const calls = [];
  window.HTMLMediaElement.prototype.pause = function () { calls.push([this, "pause", this.isConnected]); };
  window.HTMLMediaElement.prototype.load = function () { calls.push([this, "load", this.getAttribute("src")]); };
  t.after(() => {
    closeReaderForTest();
    window.close();
  });
  Object.assign(globalThis, { window, document, sessionStorage: window.sessionStorage });

  const native = document.createElement("div");
  native.style.position = "relative";
  native.innerHTML = '<video controls src="https://video.twimg.com/native.mp4"></video>';
  document.body.append(native);
  const nativeVideo = native.querySelector("video");
  const nativeController = attach(nativeVideo);
  // A native controller without a video must also be left alone.
  const nativeOther = document.body.appendChild(makeController(document));

  const root = document.createElement("div");
  root.id = "xfr-root";
  document.documentElement.append(root);
  return { window, document, root, calls, nativeVideo, nativeController, nativeOther };
}

function makeController(document, legacy = false) {
  const controller = document.createElement(legacy ? "div" : "vsc-controller");
  controller.className = "vsc-controller";
  controller.attachShadow({ mode: "open" }).innerHTML = '<div id="controller">1.00</div>';
  return controller;
}

function attach(video, legacy = false) {
  const controller = makeController(video.ownerDocument, legacy);
  const parent = video.parentElement;
  parent.insertBefore(controller, parent.firstChild);
  return controller;
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function assertNative(env) {
  assert.equal(env.nativeController.isConnected, true);
  assert.equal(env.nativeOther.isConnected, true);
  assert.equal(env.nativeVideo.getAttribute("src"), "https://video.twimg.com/native.mp4");
  assert.equal(env.calls.some(([video]) => video === env.nativeVideo), false);
}

test("reader scopes video speed controllers to each video frame", (t) => {
  const env = setup(t);
  const state = { items: [item("a"), item("b", "animated_gif")] };
  renderReader(env.root, state, {});
  const videos = [...env.root.querySelectorAll("video")];
  assert.equal(videos.length, 2);
  for (const video of videos) {
    const controller = attach(video);
    assert.equal(video.parentElement.className, "xfr-video-frame");
    assert.equal(controller.parentElement, video.parentElement);
    assert.equal(video.parentElement.querySelectorAll("video").length, 1);
  }
  const css = fs.readFileSync(new URL("../src/content/reader.css", import.meta.url), "utf8");
  assert.match(css, /\.xfr-video-frame\s*\{[^}]*position:\s*relative;/);
  patchQuietChrome(env.root);
  assert.equal(env.root.querySelectorAll(".vsc-controller").length, 2);
  assertNative(env);
});

for (const scenario of ["re-render", "expand", "collapse", "collapse quote"]) {
  test(scenario + " releases discarded videos and removes their speed controllers", (t) => {
    const env = setup(t);
    let state;
    if (scenario === "collapse quote") {
      const quoted = quotedSnapshot({ id: "q", media: [videoMedia()] });
      state = {
        items: [{
          type: "post",
          id: "a",
          post: post({ id: "a", kind: "quote", quotedPostId: "q", quotedPost: quoted }),
        }, item("b")],
        abbreviated: false,
        expandedQuotes: { q: true },
      };
      state.items[0].abbreviated = true;
      state.items[0].post.media = [];
    } else {
      state = { items: [item("a"), item("b")], expandedMedia: { "a:0": scenario === "collapse" } };
    }
    renderReader(env.root, state, {});
    const oldVideos = [...env.root.querySelectorAll("video")];
    assert.equal(oldVideos.length, 2);
    const source = env.document.createElement("source");
    source.src = "https://video.twimg.com/extra.mp4";
    oldVideos[0].append(source);
    const oldControllers = oldVideos.map((video, i) => attach(video, i === 1));

    if (scenario === "expand") state.expandedMedia = { "a:0": true };
    if (scenario === "collapse") state.expandedMedia = { "a:0": false };
    if (scenario === "collapse quote") state.expandedQuotes = { q: false };
    renderReader(env.root, state, {});

    for (const video of oldVideos) {
      assert.equal(video.isConnected, false);
      assert.equal(video.hasAttribute("src"), false);
      assert.equal(video.querySelector("source"), null);
      assert.ok(env.calls.some(([v, action, connected]) => v === video && action === "pause" && connected));
      assert.ok(env.calls.some(([v, action, src]) => v === video && action === "load" && src === null));
    }
    for (const controller of oldControllers) assert.equal(controller.isConnected, false);
    const current = [...env.root.querySelectorAll("video")];
    assert.equal(current.length, scenario === "collapse quote" ? 1 : 2);
    const kept = current.map((video) => attach(video));
    patchQuietChrome(env.root);
    for (const video of current) assert.ok(video.getAttribute("src"));
    for (const controller of kept) assert.equal(controller.isConnected, true);
    assertNative(env);
  });
}

test("patches remove orphaned controllers while preserving controllers of remaining videos", (t) => {
  const env = setup(t);
  renderReader(env.root, { items: [item("a"), item("b"), item("c"), item("d")] }, {});
  const videos = [...env.root.querySelectorAll("video")];
  const controllers = videos.map((video, i) => attach(video, i === 1));
  patchQuietChrome(env.root);

  videos[0].remove();
  patchQuietChrome(env.root);
  assert.equal(controllers[0].isConnected, false);

  // A replacement video in the same frame must not inherit the old controller.
  const replacement = env.document.createElement("video");
  videos[1].replaceWith(replacement);
  patchLikeButtons(env.root, "b", { liked: true, likes: 4 });
  assert.equal(controllers[1].isConnected, false);
  const replacementController = attach(replacement);

  videos[2].remove();
  updateReplyCounter(env.root, "c", "draft");
  assert.equal(controllers[2].isConnected, false);

  const misplaced = makeController(env.document);
  env.root.querySelector(".xfr-feed").prepend(misplaced);
  patchQuietChrome(env.root);
  assert.equal(misplaced.isConnected, false);

  assert.equal(controllers[3].isConnected, true);
  assert.equal(replacementController.isConnected, true);
  assert.equal(videos[3].isConnected, true);
  assertNative(env);
});

test("DOM cleanup removes a controller even when no reader render follows", async (t) => {
  const env = setup(t);
  renderReader(env.root, { items: [item("a"), item("b")] }, {});
  const videos = [...env.root.querySelectorAll("video")];
  const controllers = videos.map((video) => attach(video));
  await tick();
  videos[0].remove();
  const orphan = makeController(env.document);
  env.root.querySelector(".xfr-column").append(orphan);
  await tick();
  assert.equal(controllers[0].isConnected, false);
  assert.equal(orphan.isConnected, false);
  assert.equal(controllers[1].isConnected, true);
  assertNative(env);
});

test("closing the reader stops its videos and leaves native X videos untouched", (t) => {
  const env = setup(t);
  replaceReaderState({ open: true, home: true, items: [item("a")], expandedMedia: {}, scrollToTop: false });
  paintReaderForTest();
  const root = env.document.getElementById("xfr-root");
  const video = root.querySelector("video");
  assert.ok(video);
  const controller = attach(video);
  const orphan = makeController(env.document, true);
  root.append(orphan);

  closeReaderForTest();
  assert.equal(env.document.getElementById("xfr-root"), null);
  assert.equal(video.isConnected, false);
  assert.equal(video.hasAttribute("src"), false);
  assert.ok(env.calls.some(([v, action, connected]) => v === video && action === "pause" && connected));
  assert.equal(controller.isConnected, false);
  assert.equal(orphan.parentNode, null);
  assert.equal(root.querySelector(".vsc-controller"), null);
  assertNative(env);
});

test("reader renders, expands, and closes videos when Video Speed Controller is absent", (t) => {
  const env = setup(t);
  env.nativeController.remove();
  env.nativeOther.remove();
  const controllerClicks = [];
  const tall = { items: [item("a")], expandedMedia: {} };
  renderReader(env.root, tall, { onToggleMedia: (key) => controllerClicks.push(key) });
  const video = env.root.querySelector("video");
  const controller = attach(video);
  controller.dispatchEvent(new env.window.MouseEvent("click", { bubbles: true }));
  assert.deepEqual(controllerClicks, []);
  video.dispatchEvent(new env.window.MouseEvent("click", { bubbles: true }));
  assert.deepEqual(controllerClicks, []);
  video.parentElement.dispatchEvent(new env.window.MouseEvent("click", { bubbles: true }));
  assert.deepEqual(controllerClicks, ["a:0"]);
  controller.remove();
  renderReader(env.root, tall, { onToggleMedia: (key) => controllerClicks.push(key) });
  [...env.root.querySelectorAll("button")].find((b) => b.textContent === "Expand image").click();
  assert.deepEqual(controllerClicks, ["a:0", "a:0"]);
  renderReader(env.root, tall, {});
  assert.equal(env.root.querySelectorAll("video").length, 1);

  renderReader(env.root, { items: [] }, {});
  assert.equal(env.root.querySelector("video"), null);
  assert.equal(env.root.querySelector(".vsc-controller"), null);
});
