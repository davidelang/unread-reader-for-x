import assert from "node:assert/strict";
import test from "node:test";
import { updateItemsLiked, updateLiked, validateReply } from "../src/lib/actions.js";
import { applyAbbreviation } from "../src/lib/abbreviate.js";
import { dedupePlainReposts } from "../src/lib/dedupe.js";
import { groupQuotePosts } from "../src/lib/groupQuotes.js";
import { collectTimeline, mergeTimelinePosts, nextPageDecision } from "../src/lib/paging.js";
import {
  clampRetentionDays,
  isExpired,
  isPriorBatchSeen,
  pruneSeenRecords,
} from "../src/lib/retention.js";
import { normalizeSettings, parseExtraHours, isHomePath } from "../src/lib/settings.js";
import { sortItems } from "../src/lib/sortItems.js";
import { transformTimeline } from "../src/lib/transform.js";
import { inWindow, sessionAfterOlder, sessionAfterPull } from "../src/lib/watermark.js";
import { pruneStore } from "../src/storage/applyRetention.js";
import { createMemoryStore } from "../src/storage/memoryStore.js";
import { post, quotedSnapshot, rawTweet, timelinePayload } from "./helpers.js";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

test("plain repost dedupe keeps the first sighting and drops later copies and prior-seen targets", () => {
  const original = post({ id: "a", createdAt: 100, text: "original" });
  const earlyRepost = post({
    id: "a",
    sourceId: "r1",
    createdAt: 50,
    repostedBy: { id: "u", screenName: "grace", name: "Grace" },
  });
  const laterRepost = post({
    id: "a",
    sourceId: "r2",
    createdAt: 200,
    repostedBy: { id: "u2", screenName: "bea", name: "Bea" },
  });
  const withOriginal = dedupePlainReposts([laterRepost, earlyRepost, original], []);
  assert.deepEqual(withOriginal.kept.map((item) => item.id), ["a"]);
  assert.equal(withOriginal.kept[0].repostedBy, null);
  assert.equal(withOriginal.dropped.length, 2);
  assert.ok(withOriginal.dropped.every((item) => item.reason === "plain-repost-seen"));

  const onlyReposts = dedupePlainReposts([laterRepost, earlyRepost], []);
  assert.equal(onlyReposts.kept.length, 1);
  assert.equal(onlyReposts.kept[0].sourceId, "r1");
  assert.equal(onlyReposts.dropped[0].post.sourceId, "r2");

  const prior = dedupePlainReposts([earlyRepost, laterRepost], new Set(["a"]));
  assert.equal(prior.kept.length, 0);
  assert.equal(prior.dropped.length, 2);
});

test("quote grouping keeps a single quote intact and folds two comments over one target", () => {
  const target = quotedSnapshot();
  const one = post({
    id: "q1",
    kind: "quote",
    createdAt: 300,
    text: "only comment",
    quotedPostId: "p",
    quotedPost: target,
  });
  const twoA = post({ id: "q2", kind: "quote", createdAt: 400, text: "nice", quotedPostId: "p", quotedPost: target });
  const twoB = post({ id: "q3", kind: "quote", createdAt: 500, text: "wow", quotedPostId: "p", quotedPost: target });
  const single = groupQuotePosts([one]);
  assert.equal(single[0].type, "post");
  const grouped = groupQuotePosts([post({ id: "other", createdAt: 100 }), twoA, twoB]);
  assert.equal(grouped.length, 2);
  const group = grouped.find((item) => item.type === "quoteGroup");
  assert.equal(group.targetId, "p");
  assert.deepEqual(group.comments.map((comment) => comment.id), ["q2", "q3"]);
  assert.equal(group.quotedPost.text, "launch photo");
  assert.equal(group.comments.filter((comment) => comment.quotedPost).length, 2);
});

test("abbreviation is only for a quoted post seen in a prior retained batch", () => {
  const quote = {
    type: "post",
    id: "q1",
    post: post({ id: "q1", kind: "quote", quotedPostId: "p" }),
    abbreviated: false,
  };
  const group = {
    type: "quoteGroup",
    id: "group:p",
    targetId: "p",
    comments: [post({ id: "q1" }), post({ id: "q2" })],
    quotedPost: quotedSnapshot(),
    abbreviated: false,
  };
  const marked = applyAbbreviation([quote, group, { type: "post", id: "a", post: post({ id: "a" }) }], ["p"]);
  assert.equal(marked[0].abbreviated, true);
  assert.equal(marked[1].abbreviated, true);
  assert.equal(marked[2].abbreviated, false);
  const sameBatch = applyAbbreviation([group], []);
  assert.equal(sameBatch[0].abbreviated, false);
});

test("sort is oldest-first by default and newest-first reverses comments but leaves the quoted post below", () => {
  const target = quotedSnapshot();
  const items = groupQuotePosts([
    post({ id: "late", createdAt: 500, text: "late" }),
    post({ id: "q-early", kind: "quote", createdAt: 200, text: "early comment", quotedPostId: "p", quotedPost: target }),
    post({ id: "q-late", kind: "quote", createdAt: 400, text: "late comment", quotedPostId: "p", quotedPost: target }),
    post({ id: "early", createdAt: 100, text: "early" }),
  ]);
  const oldest = sortItems(items, "oldest");
  assert.deepEqual(
    oldest.map((item) => (item.type === "quoteGroup" ? item.comments.map((c) => c.id).join(",") : item.id)),
    ["early", "q-early,q-late", "late"],
  );
  const newest = sortItems(items, "newest");
  assert.deepEqual(
    newest.map((item) => (item.type === "quoteGroup" ? item.comments.map((c) => c.id).join(",") : item.id)),
    ["late", "q-late,q-early", "early"],
  );
  const group = newest.find((item) => item.type === "quoteGroup");
  assert.equal(group.quotedPost.id, "p");
  assert.ok(!group.comments.some((comment) => comment.id === "p"));
});

test("the reader pipeline dedupes, groups, abbreviates prior quotes, sorts, and records seen ids", () => {
  const now = Date.parse("2026-12-12T18:00:00Z");
  const rocket = quotedSnapshot({ id: "rocket" });
  const posts = [
    post({ id: "a", createdAt: now - 5 * HOUR, text: "new original" }),
    post({
      id: "rocket",
      sourceId: "repost-1",
      createdAt: now - 4 * HOUR,
      repostedBy: { id: "u1", screenName: "fan1", name: "Fan 1" },
      text: "launch photo",
    }),
    post({
      id: "rocket",
      sourceId: "repost-2",
      createdAt: now - 3 * HOUR,
      repostedBy: { id: "u2", screenName: "fan2", name: "Fan 2" },
      text: "launch photo",
    }),
    post({
      id: "q1",
      kind: "quote",
      createdAt: now - 2 * HOUR,
      text: "nice",
      quotedPostId: "rocket",
      quotedPost: rocket,
    }),
    post({
      id: "q2",
      kind: "quote",
      createdAt: now - HOUR,
      text: "wow",
      quotedPostId: "rocket",
      quotedPost: rocket,
    }),
    post({
      id: "a",
      sourceId: "repost-a",
      createdAt: now - 30 * 60 * 1000,
      repostedBy: { id: "u3", screenName: "fan3", name: "Fan 3" },
    }),
    post({ id: "b", createdAt: now - 20 * 60 * 1000, text: "another post" }),
    post({
      id: "q3",
      kind: "quote",
      createdAt: now - 10 * 60 * 1000,
      text: "fresh quote",
      quotedPostId: "fresh",
      quotedPost: quotedSnapshot({ id: "fresh", text: "brand new" }),
    }),
  ];
  const seenRecords = [
    { id: "rocket", seenAt: now - DAY, batchId: "batch-old", role: "primary" },
    { id: "expired", seenAt: now - 6 * DAY, batchId: "batch-ancient", role: "primary" },
  ];
  const result = transformTimeline({
    posts,
    seenRecords,
    batchId: "batch-now",
    order: "oldest",
    now,
    retentionDays: 5,
  });
  assert.equal(result.pruned.length, 1);
  assert.equal(result.pruned[0].id, "expired");
  assert.equal(result.dropped.filter((item) => item.post.id === "rocket").length, 2);
  assert.equal(result.dropped.some((item) => item.post.sourceId === "repost-a"), true);
  const ids = result.items.map((item) => item.id);
  assert.deepEqual(ids, ["a", "group:rocket", "b", "q3"]);
  const group = result.items[1];
  assert.equal(group.abbreviated, true);
  assert.deepEqual(group.comments.map((comment) => comment.text), ["nice", "wow"]);
  assert.equal(group.quotedPost.id, "rocket");
  const fresh = result.items.find((item) => item.id === "q3");
  assert.equal(fresh.abbreviated, false);
  const seenIds = result.seenUpdates.map((record) => record.id).sort();
  assert.deepEqual(seenIds, ["a", "b", "fresh", "q1", "q2", "q3", "rocket"]);
  assert.equal(result.seenUpdates.every((record) => record.batchId === "batch-now"), true);
  assert.equal(result.priorSeenIds.has("rocket"), true);
  assert.equal(result.priorSeenIds.has("expired"), false);
});

test("a seen row from the current batch does not abbreviate or count as prior", () => {
  const now = 10_000_000;
  const result = transformTimeline({
    posts: [
      post({
        id: "q",
        kind: "quote",
        createdAt: 2_000,
        quotedPostId: "p",
        quotedPost: quotedSnapshot(),
        text: "comment",
      }),
    ],
    seenRecords: [{ id: "p", seenAt: now - 1000, batchId: "batch-now", role: "quoted" }],
    batchId: "batch-now",
    now,
    retentionDays: 5,
    order: "newest",
  });
  assert.equal(result.items[0].abbreviated, false);
  assert.equal(result.priorSeenIds.has("p"), false);
});

test("retention clamps to 1-14 days and prunes strictly after the TTL", async () => {
  assert.equal(clampRetentionDays(0), 1);
  assert.equal(clampRetentionDays(15), 14);
  assert.equal(clampRetentionDays("nope"), 5);
  assert.equal(clampRetentionDays(5.4), 5);
  const now = 1_000_000_000_000;
  const ttl = 5 * DAY;
  const records = [
    { id: "kept-edge", seenAt: now - ttl, batchId: "b" },
    { id: "dropped", seenAt: now - ttl - 1, batchId: "b" },
    { id: "fresh", seenAt: now - DAY, batchId: "b" },
  ];
  assert.equal(isExpired(records[0], now, 5), false);
  assert.equal(isExpired(records[1], now, 5), true);
  const pruned = pruneSeenRecords(records, now, 5);
  assert.deepEqual(pruned.kept.map((record) => record.id), ["kept-edge", "fresh"]);
  assert.equal(isPriorBatchSeen(records[0], "other", now, 5), true);
  assert.equal(isPriorBatchSeen(records[0], "b", now, 5), false);
  assert.equal(isPriorBatchSeen(records[1], "other", now, 5), false);

  const store = createMemoryStore({ seen: records });
  const applied = await pruneStore(store, now, 5);
  assert.deepEqual(applied.removed.map((record) => record.id), ["dropped"]);
  assert.deepEqual((await store.allSeen()).map((record) => record.id), ["kept-edge", "fresh"]);
});

test("settings, home path, and custom load-older hours", () => {
  assert.deepEqual(normalizeSettings({ sortOrder: "newest", retentionDays: 9, initialWindowHours: 4 }), {
    sortOrder: "newest",
    retentionDays: 9,
    initialWindowHours: 4,
    sidebar: "wide",
    filtering: true,
    threading: true,
    combineQuotes: true,
  });
  assert.equal(normalizeSettings({ sortOrder: "sideways", initialWindowHours: 3 }).sortOrder, "oldest");
  assert.equal(normalizeSettings({}).initialWindowHours, 6);
  assert.equal(normalizeSettings({}).retentionDays, 5);
  assert.equal(normalizeSettings({}).sidebar, "wide");
  assert.equal(normalizeSettings({ sidebar: "narrow" }).sidebar, "narrow");
  assert.equal(normalizeSettings({ sidebar: "nope" }).sidebar, "wide");
  assert.equal(parseExtraHours(" 4 ").hours, 4);
  assert.equal(parseExtraHours(2.5).ok, true);
  assert.equal(parseExtraHours(0).ok, false);
  assert.equal(parseExtraHours(169).ok, false);
  assert.equal(isHomePath("/home"), true);
  assert.equal(isHomePath("/home/"), true);
  assert.equal(isHomePath("/explore"), false);
  assert.equal(isHomePath("/ada/status/10"), false);
  assert.equal(isHomePath("/i/status/10"), false);
  assert.equal(isHomePath("/ada/status/10/photo/1"), false);
});

test("pull windows, watermark advance, and load-older do not rewind the caught-up marker", () => {
  const now = Date.parse("2026-12-12T18:00:00Z");
  const first = sessionAfterPull({ now, watermark: null, initialWindowHours: 6 });
  assert.equal(first.window.since, now - 6 * HOUR);
  assert.equal(first.window.until, now);
  assert.equal(first.watermark, now);
  assert.equal(first.floor, now - 6 * HOUR);

  const second = sessionAfterPull({ now: now + 2 * HOUR, watermark: first.watermark, initialWindowHours: 6 });
  assert.equal(second.window.since, now);
  assert.equal(second.watermark, now + 2 * HOUR);
  assert.equal(inWindow(now, second.window), false);
  assert.equal(inWindow(now + 1, second.window), true);
  assert.equal(inWindow(now + 2 * HOUR, second.window), true);
  assert.equal(inWindow(now + 2 * HOUR + 1, second.window), false);

  const older = sessionAfterOlder({ watermark: second.watermark, floor: now, extraHours: 6 });
  assert.equal(older.watermark, second.watermark);
  assert.equal(older.floor, now - 6 * HOUR);
  assert.equal(older.window.until, now);
  assert.equal(inWindow(now, older.window), true);
  assert.equal(inWindow(now - 6 * HOUR, older.window), false);

  assert.throws(() => sessionAfterOlder({ watermark: now, floor: now, extraHours: 0 }));
  assert.equal(sessionAfterPull({ now: now - DAY, watermark: now, initialWindowHours: 6 }).watermark, now);
});

test("paging stops at the cutoff, merges reposts, and respects the page cap", () => {
  const since = 1_000;
  assert.equal(
    nextPageDecision({ pageTweets: [{ createdAt: 2_000 }], since, pageIndex: 0, bottomCursor: "c" }).reason,
    "continue",
  );
  assert.equal(
    nextPageDecision({ pageTweets: [{ createdAt: 1_000 }], since, pageIndex: 0, bottomCursor: "c" }).reason,
    "reached-cutoff",
  );
  assert.equal(
    nextPageDecision({ pageTweets: [{ createdAt: 5_000 }], since, pageIndex: 0, bottomCursor: null }).reason,
    "no-cursor",
  );
  assert.equal(nextPageDecision({ pageTweets: [], since, pageIndex: 0, bottomCursor: "c" }).reason, "empty");
  assert.equal(
    nextPageDecision({
      pageTweets: [{ createdAt: 5_000 }],
      since,
      pageIndex: 1,
      maxPages: 2,
      bottomCursor: "c",
    }).reason,
    "max-pages",
  );

  const direct = post({ id: "a", createdAt: 300, text: "direct" });
  const repost = post({
    id: "a",
    sourceId: "r",
    createdAt: 100,
    repostedBy: { screenName: "grace" },
    text: "via repost",
  });
  const merged = mergeTimelinePosts([repost, direct]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].text, "direct");
  const earliest = mergeTimelinePosts([
    post({ id: "b", sourceId: "late", createdAt: 400, repostedBy: { screenName: "a" } }),
    post({ id: "b", sourceId: "early", createdAt: 200, repostedBy: { screenName: "b" } }),
  ]);
  assert.equal(earliest[0].sourceId, "early");
});

test("collectTimeline pages until the cutoff and hides anything older than it", async () => {
  const t0 = Date.parse("2026-12-12T12:00:00Z");
  const pages = [
    timelinePayload(
      [
        rawTweet({ id: "new", text: "newest", createdAt: t0 + 3 * HOUR }),
        rawTweet({ id: "mid", text: "middle", createdAt: t0 + 2 * HOUR }),
      ],
      { cursor: "page-2" },
    ),
    timelinePayload(
      [
        rawTweet({ id: "edge", text: "still inside", createdAt: t0 + 10 * 60 * 1000 }),
        rawTweet({ id: "old", text: "too old", createdAt: t0 - HOUR }),
      ],
      { cursor: "page-3" },
    ),
    timelinePayload([rawTweet({ id: "should-not-fetch", text: "nope", createdAt: t0 - 2 * HOUR })]),
  ];
  let calls = 0;
  const collected = await collectTimeline({
    since: t0,
    until: t0 + 4 * HOUR,
    fetchPage: async () => pages[calls++],
  });
  assert.equal(calls, 2);
  assert.equal(collected.stopReason, "reached-cutoff");
  assert.deepEqual(collected.posts.map((item) => item.id), ["new", "mid", "edge"]);
});

test("collectTimeline stops at the max page count", async () => {
  let calls = 0;
  const collected = await collectTimeline({
    since: 1_700_000_000_000,
    until: 1_700_000_000_000 + 60_000,
    maxPages: 2,
    fetchPage: async ({ cursor }) => {
      calls += 1;
      const id = cursor || "start";
      return timelinePayload(
        [rawTweet({ id, text: id, createdAt: 1_700_000_000_000 + calls * 1000 })],
        { cursor: `next-${calls}` },
      );
    },
  });
  assert.equal(calls, 2);
  assert.equal(collected.stopReason, "max-pages");
  assert.equal(collected.posts.length, 2);
});

test("likes update the post and the embedded quote once, and replies are bounded", () => {
  const posts = [
    post({
      id: "q",
      kind: "quote",
      liked: false,
      metrics: { replies: 0, reposts: 0, likes: 4, views: 0 },
      quotedPostId: "p",
      quotedPost: quotedSnapshot({ id: "p", liked: false, metrics: { likes: 1, replies: 0, reposts: 0, views: 0 } }),
    }),
  ];
  const liked = updateLiked(posts, "p", true);
  assert.equal(liked[0].quotedPost.liked, true);
  assert.equal(liked[0].quotedPost.metrics.likes, 2);
  assert.equal(liked[0].metrics.likes, 4);
  const twice = updateLiked(liked, "p", true);
  assert.equal(twice[0].quotedPost.metrics.likes, 2);
  const unliked = updateLiked(liked, "p", false);
  assert.equal(unliked[0].quotedPost.metrics.likes, 1);
  const items = updateItemsLiked(
    [{ type: "quoteGroup", id: "group:p", targetId: "p", comments: posts, quotedPost: posts[0].quotedPost }],
    "q",
    true,
  );
  assert.equal(items[0].comments[0].liked, true);
  assert.equal(items[0].comments[0].metrics.likes, 5);
  assert.equal(validateReply("  hello ").text, "hello");
  assert.equal(validateReply("   ").ok, false);
  assert.equal(validateReply("x".repeat(281)).long, true);
  assert.equal(validateReply("🚀".repeat(280)).long, false);
});
