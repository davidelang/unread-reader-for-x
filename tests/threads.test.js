import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { updateItemsLiked } from "../src/lib/actions.js";
import { assembleTimeline, findSelfThreads } from "../src/lib/groupThreads.js";
import { normalizeRawTweet } from "../src/lib/normalize.js";
import { parseTimelinePayload } from "../src/lib/parseTimeline.js";
import { groupedThreadsLabel } from "../src/lib/statusLine.js";
import { sortItems } from "../src/lib/sortItems.js";
import { extendLoadedTimeline } from "../src/lib/transform.js";
import { patchLikeButtons, renderReader } from "../src/content/render.js";
import { post, quotedSnapshot, rawTweet, timelinePayload } from "./helpers.js";

const ada = { id: "u-ada", screenName: "ada", name: "Ada", avatar: "" };
const bea = { id: "u-bea", screenName: "bea", name: "Bea", avatar: "" };

function threadPost(id, createdAt, extra = {}) {
  const { author, ...rest } = extra;
  return post({
    id,
    createdAt,
    contentCreatedAt: createdAt,
    text: `part ${id}`,
    author: author || ada,
    conversationId: "100",
    ...rest,
  });
}

test("normalization keeps reply and conversation ids, including inside a conversation module", () => {
  const normalized = normalizeRawTweet(
    rawTweet({
      id: "102",
      text: "second",
      screenName: "ada",
      replyToStatusId: "101",
      replyToUserId: "u-ada",
      replyToScreenName: "ada",
      conversationId: "100",
    }),
  );
  assert.equal(normalized.replyToStatusId, "101");
  assert.equal(normalized.replyToUserId, "u-ada");
  assert.equal(normalized.replyToScreenName, "ada");
  assert.equal(normalized.conversationId, "100");

  const root = rawTweet({ id: "100", text: "one", screenName: "ada", conversationId: "100" });
  const reply = rawTweet({
    id: "102",
    text: "three",
    screenName: "ada",
    replyToStatusId: "101",
    replyToUserId: "user-ada",
    conversationId: "100",
  });
  const parsed = parseTimelinePayload(timelinePayload([], { moduleItems: [root, reply] }));
  assert.deepEqual(parsed.tweets.map((tweet) => tweet.id), ["100", "102"]);
  assert.equal(parsed.tweets[1].replyToStatusId, "101");
  assert.equal(parsed.tweets[1].conversationId, "100");
  const threads = findSelfThreads(parsed.tweets);
  assert.equal(threads.length, 1);
  assert.deepEqual(threads[0].posts.map((part) => part.id), ["100", "102"]);
});

test("self-threads pull an author's parts together and leave other people in between", () => {
  const posts = [
    threadPost("100", 100, { text: "first", replyToStatusId: null }),
    post({ id: "bea-1", createdAt: 150, text: "someone else", author: bea }),
    threadPost("102", 300, { text: "third", replyToStatusId: "101", replyToUserId: "u-ada" }),
    post({ id: "bea-2", createdAt: 250, text: "still someone else", author: bea }),
    threadPost("103", 400, { text: "fourth", replyToStatusId: "102", replyToUserId: "u-ada" }),
  ];
  const items = sortItems(assembleTimeline(posts), "oldest");
  assert.deepEqual(
    items.map((item) => (item.type === "threadGroup" ? item.posts.map((part) => part.id).join(",") : item.id)),
    ["100,102,103", "bea-1", "bea-2"],
  );
  const newest = sortItems(assembleTimeline(posts), "newest");
  assert.deepEqual(
    newest.map((item) => (item.type === "threadGroup" ? item.posts.map((part) => part.id).join(",") : item.id)),
    ["100,102,103", "bea-2", "bea-1"],
  );
  assert.equal(groupedThreadsLabel(items), "Grouped 3 posts into 1 thread");
  assert.equal(groupedThreadsLabel([{ type: "post", id: "a" }]), "");
});

test("replies to someone else and plain reposts are not a self-thread", () => {
  const repliesToBea = [
    threadPost("201", 200, { conversationId: "bea-root", replyToStatusId: "bea-root", replyToUserId: "u-bea", text: "to bea" }),
    threadPost("202", 260, { conversationId: "bea-root", replyToStatusId: "bea-root", replyToUserId: "u-bea", text: "to bea again" }),
  ];
  assert.equal(findSelfThreads(repliesToBea).length, 0);
  const reposts = [
    threadPost("100", 100, { repostedBy: bea, text: "reposted first" }),
    threadPost("103", 400, { repostedBy: bea, replyToStatusId: "100", text: "reposted later" }),
  ];
  assert.equal(findSelfThreads(reposts).length, 0);
  assert.equal(assembleTimeline([threadPost("100", 100)]).every((item) => item.type === "post"), true);
});

test("Load older merges a self-thread that was split across steps", () => {
  const batchId = "batch-session";
  const now = 1_000_000;
  const shared = { batchId, priorSeenIds: new Set(), order: "oldest", now, retentionDays: 5, seenRecords: [] };
  let session = extendLoadedTimeline({
    existingPosts: [],
    addedPosts: [
      threadPost("103", 400, { text: "newest part", replyToStatusId: "102", replyToUserId: "u-ada" }),
      post({ id: "bea-1", createdAt: 250, text: "interlude", author: bea }),
    ],
    ...shared,
  });
  assert.equal(session.items.some((item) => item.type === "threadGroup"), false);

  session = extendLoadedTimeline({
    existingPosts: session.posts,
    addedPosts: [
      threadPost("100", 100, { text: "root" }),
      threadPost("102", 300, { text: "middle", replyToStatusId: "101", replyToUserId: "u-ada" }),
    ],
    ...shared,
  });
  const oldest = session.items;
  assert.equal(oldest.filter((item) => item.type === "threadGroup").length, 1);
  assert.deepEqual(oldest.find((item) => item.type === "threadGroup").posts.map((part) => part.text), [
    "root",
    "middle",
    "newest part",
  ]);
  assert.equal(oldest.find((item) => item.id === "bea-1").type, "post");
  assert.equal(session.seenUpdates.some((row) => row.id === "100"), true);
  assert.equal(session.seenUpdates.some((row) => row.id === "103"), true);

  const newest = sortItems(oldest, "newest");
  assert.deepEqual(newest.find((item) => item.type === "threadGroup").posts.map((part) => part.id), ["100", "102", "103"]);
  assert.equal(newest[0].type, "threadGroup");
  assert.equal(groupedThreadsLabel(newest), "Grouped 3 posts into 1 thread");
});

test("a thread keeps its own quote, and other people's quotes of the root stay a separate group", () => {
  const rocket = quotedSnapshot({ id: "rocket", text: "liftoff" });
  const root = threadPost("100", 100, { text: "root of the thread" });
  const quotingPart = threadPost("102", 200, {
    text: "and this quote",
    kind: "quote",
    quotedPostId: "rocket",
    quotedPost: rocket,
    replyToStatusId: "100",
    replyToUserId: "u-ada",
  });
  const outside = [
    post({
      id: "q1",
      createdAt: 300,
      kind: "quote",
      text: "outside one",
      quotedPostId: "100",
      quotedPost: { ...root, id: "100", text: "root of the thread" },
      author: { id: "u-q1", screenName: "q1", name: "Q1", avatar: "" },
    }),
    post({
      id: "q2",
      createdAt: 360,
      kind: "quote",
      text: "outside two",
      quotedPostId: "100",
      quotedPost: { ...root, id: "100", text: "root of the thread" },
      author: { id: "u-q2", screenName: "q2", name: "Q2", avatar: "" },
    }),
  ];
  const items = assembleTimeline([quotingPart, outside[0], root, outside[1]]);
  const thread = items.find((item) => item.type === "threadGroup");
  const group = items.find((item) => item.type === "quoteGroup");
  assert.deepEqual(thread.posts.map((part) => part.id), ["100", "102"]);
  assert.equal(thread.posts[1].quotedPost.text, "liftoff");
  assert.deepEqual(group.comments.map((comment) => comment.id), ["q1", "q2"]);
  assert.equal(group.quotedPost.text, "root of the thread");
  assert.equal(items.some((item) => item.type === "post" && item.id === "100"), false);
  assert.equal(items.filter((item) => item.id === "100" || item.posts?.some((part) => part.id === "100")).length, 1);
});

test("two threads count on the status line and likes patch a part in place", () => {
  const second = [
    threadPost("500", 500, { conversationId: "500", text: "other thread", author: { ...ada, id: "u-ada" } }),
    threadPost("501", 560, {
      conversationId: "500",
      text: "other reply",
      replyToStatusId: "500",
      replyToUserId: "u-ada",
    }),
  ];
  const items = assembleTimeline([
    threadPost("100", 100, { text: "a" }),
    threadPost("102", 180, { text: "b", replyToStatusId: "100", replyToUserId: "u-ada" }),
    ...second,
  ]);
  assert.equal(groupedThreadsLabel(sortItems(items, "oldest")), "Grouped 4 posts into 2 threads");

  const thread = items.find((item) => item.id === "thread:100");
  thread.posts[1].metrics = { replies: 0, reposts: 0, likes: 4, views: 0 };
  const liked = updateItemsLiked(items, "102", true);
  const likedPart = liked.find((item) => item.id === "thread:100").posts[1];
  assert.equal(likedPart.liked, true);
  assert.equal(likedPart.metrics.likes, 5);
  assert.equal(liked.find((item) => item.id === "thread:500").posts[0].liked, false);

  const dom = new JSDOM("<!doctype html><body><div id='root'></div></body>");
  const root = dom.window.document.getElementById("root");
  const now = Date.parse("2026-12-17T12:00:00Z");
  renderReader(root, {
    items: liked,
    sortOrder: "newest",
    retentionDays: 5,
    initialWindowHours: 6,
    loading: false,
    statusText: "Pulled posts.",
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
  const card = root.querySelector('[data-item-id="thread:100"]');
  const feed = root.querySelector(".xfr-feed");
  feed.scrollTop = 240;
  assert.equal(card.querySelector(".xfr-thread-label").textContent, "Thread · 2 posts");
  assert.deepEqual(
    [...card.querySelectorAll(".xfr-thread-index")].map((node) => node.textContent),
    ["1/2", "2/2"],
  );
  assert.deepEqual(
    [...card.querySelectorAll(".xfr-post .xfr-text")].map((node) => node.textContent),
    ["a", "b"],
  );
  assert.match(root.querySelector(".xfr-status").textContent, /Grouped 4 posts into 2 threads/);
  const button = card.querySelector('[data-like-for="102"]');
  assert.equal(button.querySelector(".xfr-like-label").textContent, "Unlike");
  patchLikeButtons(root, "102", { liked: false, likes: 4 });
  assert.equal(feed.scrollTop, 240);
  assert.equal(button.querySelector(".xfr-like-label").textContent, "Like");
  assert.equal(card.querySelector('[data-post-id="102"] a.xfr-action').getAttribute("href"), "https://x.com/ada/status/102");
  assert.equal(root.querySelector(".xfr-feed"), feed);
});
