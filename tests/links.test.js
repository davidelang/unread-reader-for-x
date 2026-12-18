import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { normalizeRawTweet } from "../src/lib/normalize.js";
import { linksFromResult, sanitizeLinks } from "../src/lib/links.js";
import { renderReader } from "../src/content/render.js";
import { loadSession, saveSession, SESSION_STATE_KEY } from "../src/lib/sessionState.js";
import { rawTweet, post } from "./helpers.js";

const S = (value) => ({ type: "STRING", string_value: value });

function withUrls(result, urls, extra = {}) {
  result.legacy.entities = { ...(result.legacy.entities || {}), urls };
  Object.assign(result, extra);
  return result;
}

function card(name, bindings) {
  return {
    card: {
      legacy: {
        name,
        url: bindings.card_url?.string_value,
        binding_values: Object.entries(bindings).map(([key, value]) => ({ key, value })),
      },
    },
  };
}

test("summary card: title, description, domain, and card_url resolved from t.co", () => {
  const raw = rawTweet({ id: "1", text: "Great read https://t.co/abc123" });
  withUrls(
    raw,
    [{ url: "https://t.co/abc123", expanded_url: "https://example.com/posts/great-read", display_url: "example.com/posts/great-read" }],
    card("summary", {
      title: S("A great read"),
      description: S("The first few lines of the article, as X cached them."),
      domain: S("example.com"),
      card_url: S("https://t.co/abc123"),
    }),
  );
  const p = normalizeRawTweet(raw);
  assert.equal(p.text, "Great read example.com/posts/great-read");
  assert.equal(p.links.length, 1);
  assert.deepEqual(
    { url: p.links[0].url, title: p.links[0].title, description: p.links[0].description, domain: p.links[0].domain, kind: p.links[0].kind },
    {
      url: "https://example.com/posts/great-read",
      title: "A great read",
      description: "The first few lines of the article, as X cached them.",
      domain: "example.com",
      kind: "card",
    },
  );
});

test("summary_large_image card keeps its image and vanity domain", () => {
  const raw = rawTweet({ id: "2", text: "https://t.co/img999" });
  withUrls(
    raw,
    [{ url: "https://t.co/img999", expanded_url: "https://www.nasa.gov/artemis", display_url: "nasa.gov/artemis" }],
    card("summary_large_image", {
      title: S("Artemis"),
      description: S("Moon program overview"),
      vanity_url: S("nasa.gov"),
      card_url: S("https://t.co/img999"),
      summary_photo_image_large: { type: "IMAGE", image_value: { url: "https://pbs.twimg.com/card_img/1/x.jpg", width: 800, height: 419 } },
    }),
  );
  const p = normalizeRawTweet(raw);
  assert.equal(p.links[0].title, "Artemis");
  assert.equal(p.links[0].domain, "nasa.gov");
  assert.equal(p.links[0].image, "https://pbs.twimg.com/card_img/1/x.jpg");
  assert.equal(p.text, "nasa.gov/artemis");
});

test("unified_card link card is read from its stringified JSON binding", () => {
  const unified = {
    type: "image_website",
    components: ["media_1", "details_1"],
    component_objects: {
      details_1: { type: "details", data: { title: { content: "Unified title" }, subtitle: { content: "news.example.org" }, destination: "browser_1" } },
      media_1: { type: "media", data: { id: "3_1" } },
    },
    destination_objects: { browser_1: { type: "browser", data: { url_data: { url: "https://news.example.org/story", vanity: "news.example.org" } } } },
    media_entities: { "3_1": { media_url_https: "https://pbs.twimg.com/media/unified.jpg" } },
  };
  const raw = rawTweet({ id: "3", text: "see https://t.co/uni123" });
  withUrls(
    raw,
    [{ url: "https://t.co/uni123", expanded_url: "https://news.example.org/story", display_url: "news.example.org/story" }],
    card("unified_card", { unified_card: S(JSON.stringify(unified)), card_url: S("https://t.co/uni123") }),
  );
  const p = normalizeRawTweet(raw);
  assert.equal(p.links.length, 1);
  assert.equal(p.links[0].title, "Unified title");
  assert.equal(p.links[0].domain, "news.example.org");
  assert.equal(p.links[0].url, "https://news.example.org/story");
  assert.equal(p.links[0].image, "https://pbs.twimg.com/media/unified.jpg");
  assert.equal(p.links[0].kind, "card");
});

test("malformed unified_card JSON is ignored without throwing", () => {
  const raw = rawTweet({ id: "4", text: "https://t.co/bad" });
  withUrls(raw, [{ url: "https://t.co/bad", expanded_url: "https://bit.ly/xyz", display_url: "bit.ly/xyz" }], card("unified_card", { unified_card: S("{nope") }));
  const p = normalizeRawTweet(raw);
  assert.equal(p.links.length, 1);
  assert.equal(p.links[0].url, "https://bit.ly/xyz");
  assert.equal(p.links[0].kind, "link");
});

test("long note_tweet posts expand t.co links from entity_set.urls", () => {
  const raw = rawTweet({ id: "5", text: "Long post https://t.co/trunc…", noteText: "Long post with a short link https://t.co/note77 and more text" });
  raw.note_tweet.note_tweet_results.result.entity_set = {
    urls: [{ url: "https://t.co/note77", expanded_url: "https://tinyurl.com/2p9abcde", display_url: "tinyurl.com/2p9abcde" }],
  };
  const p = normalizeRawTweet(raw);
  assert.equal(p.text, "Long post with a short link tinyurl.com/2p9abcde and more text");
  assert.equal(p.links.length, 1);
  assert.equal(p.links[0].url, "https://tinyurl.com/2p9abcde");
  assert.equal(p.links[0].domain, "tinyurl.com");
});

test("bare external link without a card gets a resolved destination strip; media and quote links are dropped", () => {
  const quoted = rawTweet({ id: "900", text: "quoted body", screenName: "bob" });
  const raw = rawTweet({
    id: "6",
    text: "look https://t.co/bare1 pic https://t.co/media1 https://t.co/quote1",
    quote: quoted,
    media: [{ type: "photo", url: "https://t.co/media1", media_url_https: "https://pbs.twimg.com/media/a.jpg", expanded_url: "https://x.com/ada/status/6/photo/1" }],
  });
  raw.legacy.quoted_status_permalink = { url: "https://t.co/quote1", expanded: "https://x.com/bob/status/900", display: "x.com/bob/status/900" };
  withUrls(raw, [
    { url: "https://t.co/bare1", expanded_url: "https://buff.ly/3abcdef", display_url: "buff.ly/3abcdef" },
    { url: "https://t.co/quote1", expanded_url: "https://x.com/bob/status/900", display_url: "x.com/bob/status/900" },
  ]);
  const p = normalizeRawTweet(raw);
  assert.equal(p.kind, "quote");
  assert.deepEqual(p.links.map((l) => [l.url, l.kind]), [["https://buff.ly/3abcdef", "link"]]);
  assert.equal(p.text, "look buff.ly/3abcdef pic");
  assert.ok(!/t\.co/.test(p.text));
  assert.ok(Array.isArray(p.quotedPost.links));
});

test("quoted post carries its own link summaries and its permalink is not a link of the quoting post", () => {
  const quoted = rawTweet({ id: "901", text: "read https://t.co/q123", screenName: "carol" });
  withUrls(quoted, [{ url: "https://t.co/q123", expanded_url: "https://example.org/q", display_url: "example.org/q" }]);
  const raw = rawTweet({ id: "7", text: "nice https://t.co/qp901", quote: quoted });
  raw.legacy.quoted_status_permalink = { url: "https://t.co/qp901", expanded: "https://x.com/carol/status/901" };
  const p = normalizeRawTweet(raw);
  assert.equal(p.links.length, 0);
  assert.equal(p.text, "nice");
  assert.equal(p.quotedPost.text, "read example.org/q");
  assert.equal(p.quotedPost.links[0].url, "https://example.org/q");
});

test("a link to a different X post stays a link", () => {
  const raw = rawTweet({ id: "8", text: "thread: https://t.co/other" });
  withUrls(raw, [{ url: "https://t.co/other", expanded_url: "https://x.com/dave/status/555", display_url: "x.com/dave/status/555" }]);
  const p = normalizeRawTweet(raw);
  assert.equal(p.links.length, 1);
  assert.equal(p.links[0].url, "https://x.com/dave/status/555");
});

test("X articles show title and preview text", () => {
  const raw = rawTweet({ id: "9", text: "My article" });
  raw.article = { article_results: { result: { title: "Deep dive", preview_text: "Opening paragraph of the article." } } };
  const p = normalizeRawTweet(raw);
  assert.equal(p.links.length, 1);
  assert.equal(p.links[0].kind, "article");
  assert.equal(p.links[0].title, "Deep dive");
  assert.equal(p.links[0].description, "Opening paragraph of the article.");
  assert.equal(p.links[0].url, "https://x.com/i/article/9");
});

test("reposts keep the underlying post's links", () => {
  const inner = rawTweet({ id: "10", text: "https://t.co/rt1" });
  withUrls(inner, [{ url: "https://t.co/rt1", expanded_url: "https://example.net/a", display_url: "example.net/a" }]);
  const p = normalizeRawTweet(rawTweet({ id: "11", retweetOf: inner, screenName: "erin" }));
  assert.equal(p.links[0].url, "https://example.net/a");
  assert.equal(p.text, "example.net/a");
});

test("unsafe schemes are never used as link targets", () => {
  const raw = rawTweet({ id: "12", text: "x https://t.co/js" });
  withUrls(raw, [{ url: "https://t.co/js", expanded_url: "javascript:alert(1)", display_url: "bad" }]);
  const { links } = linksFromResult(raw, { text: raw.legacy.full_text });
  for (const link of links) assert.match(link.url, /^https?:\/\//);
  assert.deepEqual(sanitizeLinks([{ url: "javascript:alert(1)" }, { url: "https://ok.example/" }]).map((l) => l.url), ["https://ok.example/"]);
});

function render(posts) {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  const root = dom.window.document.createElement("div");
  dom.window.document.body.append(root);
  renderReader(
    root,
    {
      open: true,
      view: "following-recent",
      now: Date.now(),
      items: posts.map((p) => ({ type: "post", id: p.id, abbreviated: false, post: p })),
      settings: {},
    },
    {},
  );
  return root;
}

test("renders card summaries with domain, bold title, description, and a safe new-tab link", () => {
  const root = render([
    post({
      id: "r1",
      text: "see example.com/a",
      links: [
        {
          url: "https://example.com/a",
          display: "example.com/a",
          domain: "example.com",
          title: "<b>Title</b> & more",
          description: "First lines <script>alert(1)<\/script>",
          image: null,
          kind: "card",
        },
      ],
    }),
  ]);
  const block = root.querySelector('[data-post-id="r1"] .xfr-links a.xfr-link');
  assert.ok(block);
  assert.equal(block.getAttribute("href"), "https://example.com/a");
  assert.equal(block.getAttribute("target"), "_blank");
  assert.equal(block.getAttribute("rel"), "noopener noreferrer");
  assert.equal(block.querySelector(".xfr-link-site").textContent, "example.com");
  assert.equal(block.querySelector(".xfr-link-title").textContent, "<b>Title</b> & more");
  assert.equal(block.querySelector(".xfr-link-desc").textContent, "First lines <script>alert(1)<\/script>");
  assert.equal(block.querySelectorAll("script, b").length, 0);
  const text = root.querySelector('[data-post-id="r1"] .xfr-text');
  assert.equal(text.nextElementSibling.className, "xfr-links");
});

test("renders a compact destination strip for links without card data, and quoted post links", () => {
  const root = render([
    post({
      id: "r2",
      kind: "quote",
      quotedPostId: "q2",
      text: "bit.ly/abc",
      links: [{ url: "https://bit.ly/abc", display: "bit.ly/abc", domain: "bit.ly", title: "", description: "", image: null, kind: "link" }],
      quotedPost: {
        id: "q2",
        text: "quoted",
        author: { id: "u", screenName: "q", name: "Q", avatar: "" },
        media: [],
        createdAt: 1,
        links: [{ url: "https://example.com/q", display: "example.com/q", domain: "example.com", title: "Quoted link", description: "Snippet", image: null, kind: "card" }],
      },
    }),
  ]);
  const bare = root.querySelector('[data-post-id="r2"] > .xfr-links a.xfr-link-bare');
  assert.ok(bare);
  assert.equal(bare.getAttribute("href"), "https://bit.ly/abc");
  assert.equal(bare.querySelector(".xfr-link-url").textContent, "bit.ly/abc");
  assert.equal(bare.querySelector(".xfr-link-title"), null);
  const quoted = root.querySelector('.xfr-quoted .xfr-links .xfr-link-title');
  assert.equal(quoted.textContent, "Quoted link");
});

test("posts without links render no link block", () => {
  const root = render([post({ id: "r3" })]);
  assert.equal(root.querySelector(".xfr-links"), null);
});

test("per-tab session keeps link summaries across a reload", () => {
  const data = new Map();
  const storage = {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: (k) => data.delete(k),
  };
  const links = [{ url: "https://example.com/a", display: "example.com/a", domain: "example.com", title: "T", description: "D", image: null, kind: "card" }];
  const state = { view: "for-you", rankedOrder: "ranked", posts: [post({ id: "s1", links })] };
  assert.equal(saveSession(storage, state), "full");
  const loaded = loadSession(storage);
  assert.deepEqual(loaded.posts[0].links, links);
  assert.ok(storage.getItem(SESSION_STATE_KEY).length < 2000);
});
