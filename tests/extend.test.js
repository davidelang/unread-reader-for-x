import assert from "node:assert/strict";
import test from "node:test";
import { groupQuotePosts } from "../src/lib/groupQuotes.js";
import { extendLoadedTimeline } from "../src/lib/transform.js";
import { post, quotedSnapshot } from "./helpers.js";

const rocket = quotedSnapshot({ id: "rocket", text: "liftoff" });

function quote(id, createdAt, text) {
  return post({
    id,
    kind: "quote",
    createdAt,
    text,
    quotedPostId: "rocket",
    quotedPost: rocket,
    author: { id: `u-${id}`, screenName: id, name: id, avatar: "" },
  });
}

test("a base post quoted in the same timeframe is rendered once", () => {
  const items = groupQuotePosts([
    post({ id: "rocket", createdAt: 100, text: "liftoff" }),
    quote("q1", 300, "only comment"),
  ]);
  assert.equal(items.length, 1);
  assert.equal(items[0].type, "post");
  assert.equal(items[0].post.quotedPost.text, "liftoff");
  assert.equal(items.some((item) => item.id === "rocket"), false);
});

test("several Load older steps combine every quote of one post into a single group", () => {
  const priorSeenIds = new Set();
  const batchId = "batch-session";
  const now = 1_000_000;
  const shared = { batchId, priorSeenIds, order: "oldest", now, retentionDays: 5 };

  let session = extendLoadedTimeline({
    existingPosts: [],
    addedPosts: [quote("q1", 800, "from the pull")],
    seenRecords: [],
    ...shared,
  });
  assert.equal(session.items.length, 1);
  assert.equal(session.items[0].type, "post");
  assert.equal(session.items[0].abbreviated, false);

  const seenDuringSession = [
    { id: "rocket", batchId, seenAt: now, role: "quoted" },
    { id: "q1", batchId, seenAt: now, role: "primary" },
  ];
  session = extendLoadedTimeline({
    existingPosts: session.posts,
    addedPosts: [quote("q2", 500, "from the first older step")],
    seenRecords: seenDuringSession,
    ...shared,
  });
  assert.equal(session.items.length, 1);
  assert.equal(session.items[0].type, "quoteGroup");
  assert.deepEqual(session.items[0].comments.map((comment) => comment.id), ["q2", "q1"]);
  assert.equal(session.items[0].quotedPost.id, "rocket");
  assert.equal(session.items[0].abbreviated, false);

  session = extendLoadedTimeline({
    existingPosts: session.posts,
    addedPosts: [
      quote("q3", 200, "from the next older step"),
      quote("q4", 250, "same step, same target"),
      post({ id: "rocket", createdAt: 50, text: "liftoff" }),
    ],
    seenRecords: [
      ...seenDuringSession,
      { id: "q2", batchId, seenAt: now, role: "primary" },
    ],
    ...shared,
  });
  assert.equal(session.items.length, 1);
  assert.equal(session.items[0].type, "quoteGroup");
  assert.equal(session.items[0].targetId, "rocket");
  assert.deepEqual(
    session.items[0].comments.map((comment) => comment.id),
    ["q3", "q4", "q2", "q1"],
  );
  assert.equal(session.items[0].quotedPost.text, "liftoff");
  assert.equal(session.items.filter((item) => item.id === "rocket" || item.targetId === "rocket").length, 1);
  assert.equal(session.items[0].abbreviated, false);
  assert.equal(session.posts.some((item) => item.id === "q1"), true);
  assert.equal(session.posts.some((item) => item.id === "q4"), true);
});

test("quotes seen before the session stay abbreviated after Load older extends the timeframe", () => {
  const session = extendLoadedTimeline({
    existingPosts: [quote("q1", 800, "already on screen")],
    addedPosts: [quote("q2", 100, "loaded older")],
    seenRecords: [{ id: "rocket", batchId: "batch-yesterday", seenAt: 10, role: "primary" }],
    batchId: "batch-session",
    priorSeenIds: new Set(["rocket"]),
    order: "newest",
    now: 1_000_000,
    retentionDays: 5,
  });
  assert.equal(session.items.length, 1);
  assert.equal(session.items[0].type, "quoteGroup");
  assert.equal(session.items[0].abbreviated, true);
  assert.deepEqual(
    session.items[0].comments.map((comment) => comment.id),
    ["q1", "q2"],
  );
});
