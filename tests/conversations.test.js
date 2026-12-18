import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { assembleTimeline } from "../src/lib/groupThreads.js";
import { parseTimelinePayload } from "../src/lib/parseTimeline.js";
import { groupedThreadsLabel } from "../src/lib/statusLine.js";
import { sortItems } from "../src/lib/sortItems.js";
import { transformTimeline } from "../src/lib/transform.js";
import { renderReader } from "../src/content/render.js";
import { post, rawTweet, timelinePayload } from "./helpers.js";

const ada = { id: "u-ada", screenName: "ada", name: "Ada", avatar: "" };

function modulePosts() {
  const parent = rawTweet({
    id: "parent",
    text: "the original point",
    screenName: "stranger",
    name: "Stranger",
    createdAt: 1_000,
    conversationId: "parent",
  });
  const reply = rawTweet({
    id: "reply",
    text: "and the reply",
    screenName: "followed",
    name: "Followed",
    createdAt: 2_000,
    conversationId: "parent",
    replyToStatusId: "parent",
    replyToUserId: "user-stranger",
    replyToScreenName: "stranger",
  });
  return parseTimelinePayload(
    timelinePayload([], { moduleItems: [parent, reply], moduleEntryId: "home-conversation-parent" }),
  ).tweets;
}

function cards(posts, order) {
  return sortItems(assembleTimeline(posts), order);
}

function render(items) {
  const dom = new JSDOM("<!doctype html><body><div id='root'></div></body>");
  const root = dom.window.document.getElementById("root");
  renderReader(
    root,
    {
      items,
      sortOrder: "oldest",
      retentionDays: 5,
      initialWindowHours: 6,
      loading: false,
      statusText: "Ready",
      errorText: "",
      windowLabel: "",
      droppedCount: 0,
      signature: { timeline: "live", like: "live", unlike: "live", reply: "live", auth: "captured", csrf: true },
      expandedQuotes: {},
      expandedMedia: {},
      replyingId: null,
      drafts: {},
      replyNotes: {},
      now: Date.parse("2026-12-17T12:00:00Z"),
      watermark: 1,
      storageWarning: "",
    },
    {},
  );
  return root;
}

test("a home-conversation module stays one card across oldest, newest, and ranked sorts", () => {
  const neighborBefore = post({ id: "before", createdAt: 9_000, text: "ranked earlier", author: ada });
  const neighborAfter = post({ id: "after", createdAt: 100, text: "ranked later", author: ada });
  const loaded = [neighborBefore, ...modulePosts(), neighborAfter];
  for (const order of ["oldest", "newest", "ranked"]) {
    const items = cards(loaded, order);
    const conversations = items.filter((item) => item.kind === "conversation");
    assert.equal(conversations.length, 1, order);
    assert.deepEqual(conversations[0].posts.map((part) => part.author.screenName), ["stranger", "followed"], order);
    assert.equal(items.filter((item) => item.type === "post" && /parent|reply/.test(item.id)).length, 0, order);
    const root = render(items);
    const card = root.querySelector(".xfr-conversation");
    assert.equal(card.querySelector(".xfr-thread-label").textContent, "Conversation · 2 posts");
    assert.equal(root.querySelectorAll(".xfr-conversation").length, 1);
    assert.deepEqual(
      [...card.querySelectorAll(".xfr-handle")].map((node) => node.textContent.split(" · ")[0]),
      ["@stranger", "@followed"],
    );
    assert.equal(card.querySelectorAll(".xfr-name").length, 2);
    assert.equal(card.querySelectorAll("a.xfr-action").length, 2);
    assert.equal(card.querySelector('[data-like-for="parent"]'), card.querySelector("button.xfr-like, button"));
  }
  const oldest = cards(loaded, "oldest").map((item) => item.id);
  assert.deepEqual(oldest, ["after", "conversation:parent", "before"]);
  const newest = cards(loaded, "newest").map((item) => item.id);
  assert.deepEqual(newest, ["before", "conversation:parent", "after"]);
  const ranked = cards(loaded, "ranked").map((item) => item.id);
  assert.deepEqual(ranked, ["before", "conversation:parent", "after"]);
  assert.equal(groupedThreadsLabel(cards(loaded, "oldest")), "Grouped 2 posts into 1 conversation");

  const seen = transformTimeline({
    posts: modulePosts(),
    seenRecords: [],
    batchId: "batch-convo",
    order: "ranked",
    now: 2_000,
    retentionDays: 5,
  });
  assert.equal(seen.seenUpdates.some((row) => row.id === "parent"), true);
  assert.equal(seen.seenUpdates.some((row) => row.id === "reply"), true);
  assert.equal(seen.items.length, 1);
});

test("a home-conversation module stays together when the reply id is missing", () => {
  const parent = rawTweet({ id: "p", text: "parent", screenName: "stranger", createdAt: 1_000, conversationId: "p" });
  const reply = rawTweet({ id: "r", text: "reply", screenName: "followed", createdAt: 1_500, conversationId: "p" });
  const tweets = parseTimelinePayload(
    timelinePayload([], { moduleItems: [parent, reply], moduleEntryId: "home-conversation-p" }),
  ).tweets;
  assert.equal(tweets[1].replyToStatusId, null);
  assert.equal(tweets[0].conversationModuleId, "home-conversation-p");
  const items = cards(tweets, "oldest");
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, "conversation");
  assert.deepEqual(items[0].posts.map((part) => part.id), ["p", "r"]);
});

test("same-author chains stay threads and a three-author reply chain stays one conversation", () => {
  const thread = cards(
    [
      post({ id: "100", createdAt: 100, text: "root", author: ada, conversationId: "100" }),
      post({
        id: "102",
        createdAt: 180,
        text: "self",
        author: ada,
        conversationId: "100",
        replyToStatusId: "100",
        replyToUserId: "u-ada",
      }),
    ],
    "oldest",
  );
  const threadRoot = render(thread);
  assert.equal(threadRoot.querySelector(".xfr-thread-label").textContent, "Thread · 2 posts");
  assert.equal(threadRoot.querySelector(".xfr-conversation"), null);
  assert.deepEqual(
    [...threadRoot.querySelectorAll(".xfr-thread-index")].map((node) => node.textContent),
    ["1/2", "2/2"],
  );

  const chain = [
    post({ id: "a", createdAt: 10, text: "A", author: { id: "u-a", screenName: "ann", name: "Ann", avatar: "" } }),
    post({
      id: "b",
      createdAt: 20,
      text: "B",
      author: { id: "u-b", screenName: "bea", name: "Bea", avatar: "" },
      replyToStatusId: "a",
      replyToUserId: "u-a",
    }),
    post({
      id: "c",
      createdAt: 30,
      text: "C",
      author: { id: "u-c", screenName: "cam", name: "Cam", avatar: "" },
      replyToStatusId: "b",
      replyToUserId: "u-b",
    }),
  ];
  for (const order of ["oldest", "newest", "ranked"]) {
    const items = cards(chain, order);
    assert.equal(items.length, 1, order);
    assert.equal(items[0].kind, "conversation");
    assert.deepEqual(items[0].posts.map((part) => part.id), ["a", "b", "c"], order);
  }
  assert.equal(groupedThreadsLabel(cards(chain, "oldest")), "Grouped 3 posts into 1 conversation");
});
