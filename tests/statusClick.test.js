import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { shouldBlockMiddleAutoscroll, statusClickUrl } from "../src/lib/statusClick.js";

function harness() {
  const dom = new JSDOM(`<!doctype html><body>
    <div class="xfr-post" data-status-url="https://x.com/ada/status/1">
      <p class="xfr-text">hello <a href="https://example.com/a">link</a></p>
      <a class="xfr-time" href="https://x.com/ada/status/1">9d</a>
      <a class="xfr-action" href="https://x.com/ada/status/1">Open</a>
      <button type="button">Like</button>
      <img alt="pic" />
      <article class="xfr-quoted" data-status-url="https://x.com/nasa/status/rocket">
        <p class="xfr-text">quoted</p>
        <a class="xfr-time" href="https://x.com/nasa/status/rocket">9d</a>
      </article>
    </div>
  </body>`);
  const doc = dom.window.document;
  const outer = doc.querySelector(".xfr-post");
  const quoted = doc.querySelector(".xfr-quoted");
  return { dom, doc, outer, quoted };
}

function event(dom, type, target, button = 0, selection = "") {
  dom.window.getSelection = () => ({ toString: () => selection });
  const mouse = new dom.window.MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button,
    view: dom.window,
  });
  Object.defineProperty(mouse, "target", { value: target });
  return mouse;
}

test("card clicks open the nearest post and ignore controls, links, media, and selections", () => {
  const { dom, doc, outer, quoted } = harness();
  const text = doc.querySelector(".xfr-post > .xfr-text");
  assert.equal(statusClickUrl(event(dom, "click", text), outer), "https://x.com/ada/status/1");
  assert.equal(statusClickUrl(event(dom, "auxclick", text, 1), outer), "https://x.com/ada/status/1");
  assert.equal(statusClickUrl(event(dom, "click", doc.querySelector(".xfr-quoted .xfr-text")), quoted), "https://x.com/nasa/status/rocket");
  assert.equal(statusClickUrl(event(dom, "click", doc.querySelector(".xfr-quoted .xfr-text")), outer), null);
  assert.equal(statusClickUrl(event(dom, "click", doc.querySelector("a.xfr-action")), outer), null);
  assert.equal(statusClickUrl(event(dom, "auxclick", doc.querySelector("a.xfr-time"), 1), outer), null);
  assert.equal(statusClickUrl(event(dom, "click", doc.querySelector("button")), outer), null);
  assert.equal(statusClickUrl(event(dom, "click", doc.querySelector("img")), outer), null);
  assert.equal(statusClickUrl(event(dom, "click", doc.querySelector(".xfr-text a")), outer), null);
  assert.equal(statusClickUrl(event(dom, "click", text, 0, "hello"), outer), null);
  assert.equal(shouldBlockMiddleAutoscroll(event(dom, "mousedown", text, 1), outer), true);
  assert.equal(shouldBlockMiddleAutoscroll(event(dom, "mousedown", doc.querySelector("a.xfr-action"), 1), outer), false);
});
