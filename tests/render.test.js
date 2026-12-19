import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { renderReader } from "../src/content/render.js";
import { post, quotedSnapshot } from "./helpers.js";
import { READER_VERSION } from "../src/lib/version.js";

function mount(state, handlers = {}) {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  const root = dom.window.document.createElement("div");
  dom.window.document.body.append(root);
  const calls = [];
  const wrapped = new Proxy(handlers, {
    get(target, prop) {
      if (prop in target) return target[prop];
      return (...args) => calls.push([prop, ...args]);
    },
  });
  renderReader(root, state, wrapped);
  return { document: dom.window.document, root, calls, Node: dom.window.Node };
}

function baseState(overrides = {}) {
  const rocket = quotedSnapshot({ id: "rocket" });
  const now = Date.parse("2026-12-12T18:00:00Z");
  return {
    items: [
      {
        type: "post",
        id: "a",
        abbreviated: false,
        post: post({
          id: "a",
          text: "Pad 39A is clear",
          createdAt: now - 3600_000,
          contentCreatedAt: now - 3600_000,
          media: [
            {
              type: "photo",
              url: "https://pbs.twimg.com/media/rocket-tall.jpg",
              previewUrl: "https://pbs.twimg.com/media/rocket-tall.jpg",
              width: 800,
              height: 1800,
              alt: "tall rocket",
            },
          ],
          metrics: { replies: 2, reposts: 1, likes: 4, views: 0 },
        }),
      },
      {
        type: "quoteGroup",
        id: "group:rocket",
        targetId: "rocket",
        abbreviated: true,
        comments: [
          post({ id: "q1", kind: "quote", text: "nice ascent", createdAt: now - 2000, quotedPostId: "rocket" }),
          post({ id: "q2", kind: "quote", text: "wow the plume", createdAt: now - 1000, quotedPostId: "rocket" }),
        ],
        quotedPost: rocket,
      },
    ],
    sortOrder: "oldest",
    retentionDays: 5,
    initialWindowHours: 6,
    loading: false,
    statusText: "Pulled 2 posts.",
    errorText: "",
    windowLabel: "Showing Dec 12, 12:00 PM – 6:00 PM",
    droppedCount: 3,
    signature: {
      timeline: "live",
      like: "missing",
      unlike: "missing",
      reply: "missing",
      auth: "captured",
      csrf: true,
    },
    expandedQuotes: {},
    expandedMedia: {},
    replyingId: null,
    drafts: {},
    replyNotes: {},
    now,
    watermark: now,
    storageWarning: "",
    ...overrides,
  };
}

test("reader renders comments before an abbreviated quoted post and bounds tall images", () => {
  const { root, calls, Node } = mount(baseState());
  assert.equal(root.querySelector("h1").textContent, "Following · Recent");
  assert.equal(root.querySelector(".xfr-eyebrow").textContent, "UNREAD READER");
  assert.equal(root.getAttribute("aria-label"), "Unread Reader for X");
  assert.equal(root.querySelector('[data-connection-value="version"]').textContent, READER_VERSION);
  assert.match(root.querySelector(".xfr-status").textContent, /Combined 2 quotes into 1 group/);
  const image = root.querySelector('[data-post-id="a"] .xfr-figure img');
  assert.equal(image.getAttribute("width"), "800");
  assert.equal(image.getAttribute("height"), "1800");
  assert.equal(image.style.aspectRatio, "800 / 1800");
  assert.equal(root.querySelector(".xfr-button").textContent, "Pull unread");
  assert.match(root.querySelector(".xfr-status").textContent, /Hid 3 plain reposts/);

  const group = root.querySelector('[data-item-id="group:rocket"]');
  const comments = group.querySelector(".xfr-comments");
  const quoted = group.querySelector(".xfr-quoted");
  assert.equal(comments.compareDocumentPosition(quoted) & Node.DOCUMENT_POSITION_FOLLOWING, Node.DOCUMENT_POSITION_FOLLOWING);
  assert.deepEqual(
    [...comments.querySelectorAll(".xfr-text")].map((node) => node.textContent),
    ["nice ascent", "wow the plume"],
  );
  assert.equal(quoted.dataset.abbreviated, "true");
  assert.ok(quoted.querySelector(".xfr-clamp"));
  assert.equal(quoted.querySelectorAll(".xfr-thumbs img").length, 1);
  assert.equal(quoted.querySelector(".xfr-figure"), null);
  assert.equal(quoted.querySelector("button.xfr-text-button").textContent, "Show full post");

  const tall = root.querySelector('[data-post-id="a"] .xfr-figure');
  assert.equal(tall.dataset.tall, "true");
  assert.equal(tall.classList.contains("is-expanded"), false);
  tall.querySelector("button").click();
  assert.deepEqual(calls[0], ["onToggleMedia", "a:0"]);

  quoted.querySelector("button.xfr-text-button").click();
  assert.deepEqual(calls[1], ["onToggleQuote", "rocket"]);

  root.querySelector(".xfr-action").click();
  assert.deepEqual(calls[2], ["onLike", "a"]);

  const older = [...root.querySelectorAll(".xfr-older button")].map((button) => button.textContent);
  assert.deepEqual(older, ["Load", "Load"]);
  assert.equal(root.textContent.includes("+2h"), false);
  assert.equal(root.textContent.includes("First pull"), false);
  const hours = root.querySelector('.xfr-older input[type="number"]');
  hours.value = "6";
  root.querySelector(".xfr-older").dispatchEvent(new root.ownerDocument.defaultView.Event("submit", { bubbles: true, cancelable: true }));
  assert.deepEqual(calls[3], ["onLoadOlder", "6"]);
  assert.equal(root.querySelector(".xfr-feed").querySelector(".xfr-older"), null);
});

test("About uses a circled question mark and opens the versioned panel", () => {
  const wide = mount(baseState({ sidebar: "wide" }));
  const summary = wide.root.querySelector(".xfr-about summary");
  assert.equal(summary.getAttribute("aria-label"), "About");
  assert.equal(summary.getAttribute("title"), "About");
  assert.ok(summary.querySelector("circle"));
  assert.equal(summary.querySelector("text").textContent, "?");
  assert.equal(wide.root.querySelector(".xfr-about").open, false);
  summary.click();
  assert.equal(wide.root.querySelector(".xfr-about").open, true);
  const panel = wide.root.querySelector(".xfr-about-body");
  assert.ok(panel.textContent.includes(`Unread Reader for X ${READER_VERSION}`));
  assert.match(panel.textContent, /Independent open-source extension, not affiliated with X Corp\./);
  assert.match(panel.textContent, /PayPal keeps \$0\.51 of a \$1 donation/);
  assert.match(panel.textContent, /david@lang\.hm/);
  assert.match(panel.textContent, /I don't need your data, I don't want your data/);
  const site = panel.querySelector('a[href="https://unread-reader-for-x.lang.hm/"]');
  const github = panel.querySelector('a[href="https://github.com/davidelang/unread-reader-for-x"]');
  const paypal = panel.querySelector('a[href="https://paypal.me/todlang"]');
  const privacy = panel.querySelector('a[href="https://unread-reader-for-x.lang.hm/privacy/"]');
  for (const link of [site, github, paypal, privacy]) {
    assert.equal(link.getAttribute("target"), "_blank");
    assert.equal(link.getAttribute("rel"), "noopener noreferrer");
  }
  summary.click();
  assert.equal(wide.root.querySelector(".xfr-about").open, false);

  const narrow = mount(baseState({ sidebar: "narrow" }));
  const button = narrow.root.querySelector('.xfr-sidebar [aria-label="About"]');
  assert.equal(button.getAttribute("title"), "About");
  assert.ok(button.querySelector("circle"));
  assert.equal(button.querySelector("text").textContent, "?");
  button.click();
  assert.deepEqual(narrow.calls.at(-1), ["onOpenAbout"]);

  const opened = mount(baseState({ sidebar: "wide", aboutOpen: true }));
  assert.equal(opened.root.querySelector(".xfr-about").open, true);
});

test("the sidebar holds Load older and can collapse to an icon rail", () => {
  const wide = mount(baseState({ sidebar: "wide" }));
  const narrow = mount(baseState({ sidebar: "narrow" }));
  const caught = mount(baseState({ caughtUp: true, statusText: "Nothing new. You're caught up." }));

  assert.equal(wide.root.querySelector(".xfr-sidebar").dataset.sidebar, "wide");
  assert.equal(wide.root.querySelector(".xfr-feed .xfr-older"), null);
  const status = wide.root.querySelector(".xfr-feed .xfr-status");
  assert.ok(status);
  assert.equal(status.parentElement.className, "xfr-feed-status");
  const position = wide.root.ownerDocument.defaultView.getComputedStyle(status).position;
  assert.notEqual(position, "sticky");
  assert.notEqual(position, "fixed");
  const firstPost = wide.root.querySelector("[data-item-id]");
  assert.ok(status.compareDocumentPosition(firstPost) & wide.Node.DOCUMENT_POSITION_FOLLOWING);
  assert.ok(narrow.root.querySelector(".xfr-feed .xfr-status"));
  assert.equal(narrow.root.querySelector(".xfr-sidebar .xfr-status"), null);
  assert.deepEqual(
    [...wide.root.querySelectorAll(".xfr-older button")].map((button) => button.textContent),
    ["Load", "Load"],
  );
  assert.equal(wide.root.textContent.includes("+6h"), false);
  assert.equal(wide.root.textContent.includes("First pull"), false);
  assert.ok(wide.root.querySelector('.xfr-older input[aria-label="Hours"]'));
  assert.ok(wide.root.querySelector('.xfr-older input[aria-label="Since date"]'));
  wide.root.querySelector('[aria-label="Collapse sidebar"]').click();
  assert.deepEqual(wide.calls.at(-1), ["onToggleSidebar"]);

  assert.equal(narrow.root.querySelector(".xfr-sidebar").dataset.sidebar, "narrow");
  assert.equal(narrow.root.querySelector(".xfr-older"), null);
  assert.equal(narrow.root.querySelector("h1"), null);
  narrow.root.querySelector('[aria-label="Expand sidebar"]').click();
  assert.deepEqual(narrow.calls.at(-1), ["onToggleSidebar"]);
  narrow.root.querySelector('[aria-label="Load older"]').click();
  assert.deepEqual(narrow.calls.at(-1), ["onOpenLoadOlder"]);

  const pull = caught.root.querySelector(".xfr-pull");
  assert.equal(pull.classList.contains("is-caught-up"), true);
  assert.equal(pull.disabled, false);
  pull.click();
  assert.deepEqual(caught.calls.at(-1), ["onPull"]);

  const since = wide.root.querySelector('.xfr-older input[type="date"]');
  since.value = "2026-12-01";
  wide.root.querySelector(".xfr-since-load").click();
  assert.deepEqual(wide.calls.at(-1), ["onLoadSince", "2026-12-01"]);
  const input = wide.root.querySelector('.xfr-older input[type="number"]');
  input.value = "3";
  wide.root.querySelector(".xfr-older").dispatchEvent(new wide.root.ownerDocument.defaultView.Event("submit", { bubbles: true, cancelable: true }));
  assert.deepEqual(wide.calls.at(-1), ["onLoadOlder", "3"]);
});

test("expanded quote shows the full post and unsafe media is dropped", () => {
  const state = baseState({
    expandedQuotes: { rocket: true },
    items: [
      {
        type: "post",
        id: "a",
        abbreviated: false,
        post: post({
          id: "a",
          text: "see https://example.com/pad.",
          media: [{ type: "photo", url: "https://evil.example/steal.jpg", previewUrl: "https://evil.example/steal.jpg", width: 10, height: 10, alt: "nope" }],
        }),
      },
    ],
  });
  const { root } = mount(state);
  assert.equal(root.querySelector(".xfr-quoted"), null);
  assert.equal(root.querySelector("img.xfr-avatar, .xfr-media img, .xfr-figure img"), null);
  const link = root.querySelector(".xfr-text a");
  assert.equal(link.getAttribute("href"), "https://example.com/pad");
  assert.equal(link.getAttribute("target"), "_blank");
});

test("show full post removes the abbreviated treatment", () => {
  const state = baseState({ expandedQuotes: { rocket: true } });
  const { root } = mount(state);
  const quoted = root.querySelector(".xfr-quoted");
  assert.equal(quoted.dataset.abbreviated, "false");
  assert.equal(quoted.classList.contains("xfr-abbreviated"), false);
  assert.equal(quoted.querySelector(".xfr-thumbs"), null);
  assert.ok(quoted.querySelector(".xfr-figure"));
  const collapse = [...quoted.querySelectorAll("button")].find((button) => button.textContent === "Collapse post");
  assert.ok(collapse);
});

test("Open is a real status link on posts, quote comments, and the quoted post", () => {
  const { root } = mount(baseState());
  assert.equal(root.querySelector("button.xfr-action, button")?.textContent === "Pop out", false);
  assert.equal([...root.querySelectorAll("button")].some((button) => button.textContent === "Pop out"), false);

  function link(scope) {
    const anchor = [...scope.querySelectorAll("a.xfr-action")].find((node) => node.textContent === "Open");
    return {
      href: anchor?.getAttribute("href"),
      target: anchor?.getAttribute("target"),
      rel: anchor?.getAttribute("rel"),
    };
  }

  assert.deepEqual(link(root.querySelector('[data-post-id="a"]')), {
    href: "https://x.com/ada/status/a",
    target: "_blank",
    rel: "noopener noreferrer",
  });
  assert.deepEqual(link(root.querySelector('[data-post-id="q1"]')), {
    href: "https://x.com/ada/status/q1",
    target: "_blank",
    rel: "noopener noreferrer",
  });
  assert.deepEqual(link(root.querySelector(".xfr-quoted")), {
    href: "https://x.com/nasa/status/rocket",
    target: "_blank",
    rel: "noopener noreferrer",
  });

  function time(scope) {
    const anchor = scope.querySelector("a.xfr-time");
    return {
      href: anchor?.getAttribute("href"),
      target: anchor?.getAttribute("target"),
      rel: anchor?.getAttribute("rel"),
    };
  }
  assert.deepEqual(time(root.querySelector('[data-post-id="a"]')), {
    href: "https://x.com/ada/status/a",
    target: "_blank",
    rel: "noopener noreferrer",
  });
  assert.deepEqual(time(root.querySelector('[data-post-id="q1"]')), {
    href: "https://x.com/ada/status/q1",
    target: "_blank",
    rel: "noopener noreferrer",
  });
  assert.deepEqual(time(root.querySelector(".xfr-quoted")), {
    href: "https://x.com/nasa/status/rocket",
    target: "_blank",
    rel: "noopener noreferrer",
  });
});

test("clicking and middle-clicking the post surface opens that post", () => {
  const quoted = quotedSnapshot({ id: "rocket", text: "the rocket" });
  const { root, calls } = mount(
    baseState({
      items: [
        {
          type: "post",
          id: "q",
          abbreviated: false,
          post: post({
            id: "q",
            kind: "quote",
            text: "see https://example.com/pad",
            quotedPostId: "rocket",
            quotedPost: quoted,
            author: { id: "u", screenName: "ada", name: "Ada", avatar: "" },
          }),
        },
      ],
    }),
  );
  const win = root.ownerDocument.defaultView;
  const opened = [];
  win.open = (url, target, features) => {
    opened.push({ url, target, features });
    return null;
  };
  const fire = (node, type, button = 0) => {
    const mouse = new win.MouseEvent(type, { bubbles: true, cancelable: true, button, view: win });
    node.dispatchEvent(mouse);
    return mouse;
  };

  fire(root.querySelector(".xfr-post > .xfr-text"), "click");
  assert.deepEqual(opened, [
    { url: "https://x.com/ada/status/q", target: "_blank", features: "noopener,noreferrer" },
  ]);

  const middle = fire(root.querySelector(".xfr-post > .xfr-text"), "mousedown", 1);
  assert.equal(middle.defaultPrevented, true);
  fire(root.querySelector(".xfr-post > .xfr-text"), "auxclick", 1);
  assert.equal(opened.at(-1).url, "https://x.com/ada/status/q");

  const beforeQuoted = opened.length;
  fire(root.querySelector(".xfr-quoted .xfr-text"), "click");
  assert.equal(opened.length, beforeQuoted + 1);
  assert.equal(opened.at(-1).url, "https://x.com/nasa/status/rocket");
  fire(root.querySelector(".xfr-quoted .xfr-text"), "auxclick", 1);
  assert.equal(opened.at(-1).url, "https://x.com/nasa/status/rocket");

  const beforeControls = opened.length;
  const openLink = root.querySelector(".xfr-post > .xfr-actions a.xfr-action");
  const openMiddle = fire(openLink, "mousedown", 1);
  assert.equal(openMiddle.defaultPrevented, false);
  fire(openLink, "click");
  fire(openLink, "auxclick", 1);
  fire(root.querySelector(".xfr-post > .xfr-text a"), "click");
  fire(root.querySelector(".xfr-post button.xfr-action"), "click");
  fire(root.querySelector(".xfr-quoted img"), "click");
  fire(root.querySelector(".xfr-quoted button.xfr-text-button"), "click");
  assert.equal(opened.length, beforeControls);
  assert.equal(calls.some((call) => call[0] === "onLike"), true);

  win.getSelection = () => ({ toString: () => "see" });
  fire(root.querySelector(".xfr-post > .xfr-text"), "click");
  assert.equal(opened.length, beforeControls);
});

test("collapsed sidebar sort button uses distinct icons for oldest, newest, and ranked", () => {
  const iconPaths = (sortOrder, view = "following-recent") => {
    const { root } = mount(baseState({ sidebar: "narrow", sortOrder, view }));
    const label = sortOrder === "ranked" ? "Ranked" : sortOrder === "newest" ? "Newest first" : "Oldest first";
    const btn = root.querySelector(`button[aria-label="${label}"]`);
    assert.ok(btn, `expected button for ${label}`);
    return [...btn.querySelectorAll("path")].map((node) => node.getAttribute("d")).join("|");
  };
  const oldest = iconPaths("oldest");
  const newest = iconPaths("newest");
  const ranked = iconPaths("ranked", "following-ranked");
  assert.notEqual(oldest, newest);
  assert.notEqual(oldest, ranked);
  assert.notEqual(newest, ranked);
});
