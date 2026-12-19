import assert from "node:assert/strict";
import test from "node:test";
import { normalizeRawTweet } from "../src/lib/normalize.js";
import { extendLoadedTimeline, transformTimeline } from "../src/lib/transform.js";
import { sessionAfterPull } from "../src/lib/watermark.js";
import { rawTweet } from "./helpers.js";

const DAY = 24 * 60 * 60 * 1000;
const catchupAt = Date.parse("2026-12-17T12:00:00Z");
const laterAt = catchupAt + 6 * 60 * 60 * 1000;

function sarahTweet() {
  return rawTweet({
    id: "sarah",
    text: "https://t.co/nMcXflw80c",
    createdAt: catchupAt - 9 * DAY,
    screenName: "SarahAHoyt",
    name: "Sarah A. Hoyt",
  });
}

function visibilityWrapper(inner, wrapperId) {
  return {
    __typename: "TweetWithVisibilityResults",
    rest_id: wrapperId,
    tweet: inner,
  };
}

function plainRepost({ id, screenName, name, createdAt, target, wrapperId }) {
  const nested = wrapperId ? visibilityWrapper(target, wrapperId) : target;
  const repost = rawTweet({
    id,
    text: "RT @SarahAHoyt: https://t.co/nMcXflw80c",
    createdAt,
    screenName,
    name,
  });
  repost.legacy.retweeted_status_id_str = "sarah";
  repost.legacy.retweeted_status_result = { result: nested };
  return normalizeRawTweet(repost);
}

function quoteOfSarah({ id, createdAt, wrapperId }) {
  const quote = rawTweet({
    id,
    text: "worth reading",
    createdAt,
    screenName: "commenter",
    name: "Commenter",
    quote: sarahTweet(),
  });
  if (wrapperId) {
    quote.quoted_status_result = { result: visibilityWrapper(sarahTweet(), wrapperId) };
    quote.legacy.quoted_status_id_str = "sarah";
    quote.legacy.is_quote_status = true;
  }
  return normalizeRawTweet(quote);
}

test("a visibility wrapper does not hide the underlying repost id", () => {
  const repost = plainRepost({
    id: "nathan-repost",
    screenName: "NathanCBrindle",
    name: "Nathan C. Brindle",
    createdAt: laterAt,
    target: sarahTweet(),
    wrapperId: "visibility-wrapper",
  });
  assert.equal(repost.id, "sarah");
  assert.equal(repost.sourceId, "nathan-repost");
  assert.equal(repost.repostedBy.screenName, "NathanCBrindle");
  assert.ok(repost.aliasIds.includes("visibility-wrapper"));
  assert.equal(repost.aliasIds.includes("nathan-repost"), false);
});

test("Load older persists the underlying id, so a later pull drops a plain repost of it", () => {
  const catchup = extendLoadedTimeline({
    existingPosts: [normalizeRawTweet(sarahTweet())],
    addedPosts: [],
    seenRecords: [],
    batchId: "batch-catchup",
    priorSeenIds: new Set(),
    order: "oldest",
    now: catchupAt,
    retentionDays: 5,
  });
  assert.ok(catchup.seenUpdates.some((record) => record.id === "sarah"));

  const refreshed = transformTimeline({
    posts: [
      plainRepost({
        id: "nathan-repost",
        screenName: "NathanCBrindle",
        name: "Nathan C. Brindle",
        createdAt: laterAt,
        target: sarahTweet(),
        wrapperId: "visibility-wrapper",
      }),
    ],
    seenRecords: catchup.seenUpdates,
    batchId: "batch-refresh",
    now: laterAt,
    retentionDays: 5,
  });
  assert.equal(refreshed.items.length, 0);
  assert.equal(refreshed.dropped[0].reason, "plain-repost-seen");
  assert.equal(refreshed.dropped[0].post.id, "sarah");
});

test("a plain repost of a post already seen as an earlier plain repost is dropped", () => {
  const first = transformTimeline({
    posts: [
      plainRepost({
        id: "first-repost",
        screenName: "earlyfan",
        name: "Early Fan",
        createdAt: catchupAt - 60 * 60 * 1000,
        target: sarahTweet(),
      }),
    ],
    seenRecords: [],
    batchId: "batch-catchup",
    now: catchupAt,
    retentionDays: 5,
  });
  assert.equal(first.items.length, 1);
  assert.ok(first.seenUpdates.some((record) => record.id === "sarah" && record.role === "underlying"));

  const second = transformTimeline({
    posts: [
      plainRepost({
        id: "nathan-repost",
        screenName: "NathanCBrindle",
        name: "Nathan C. Brindle",
        createdAt: laterAt,
        target: sarahTweet(),
        wrapperId: "visibility-wrapper",
      }),
    ],
    seenRecords: first.seenUpdates,
    batchId: "batch-refresh",
    now: laterAt,
    retentionDays: 5,
  });
  assert.equal(second.items.length, 0);
  assert.equal(second.dropped[0].reason, "plain-repost-seen");
});

test("a plain repost of a post already seen inside a quote is dropped", () => {
  const catchup = extendLoadedTimeline({
    existingPosts: [quoteOfSarah({ id: "q-early", createdAt: catchupAt - 2 * 60 * 60 * 1000 })],
    addedPosts: [quoteOfSarah({ id: "q-older", createdAt: catchupAt - 20 * 60 * 60 * 1000, wrapperId: "quoted-wrapper" })],
    seenRecords: [],
    batchId: "batch-catchup",
    priorSeenIds: new Set(),
    order: "oldest",
    now: catchupAt,
    retentionDays: 5,
  });
  assert.equal(catchup.items.length, 1);
  assert.equal(catchup.items[0].type, "quoteGroup");
  assert.equal(catchup.items[0].quotedPost.id, "sarah");
  const storedIds = catchup.seenUpdates.map((record) => record.id);
  assert.ok(storedIds.includes("sarah"));
  assert.ok(storedIds.includes("quoted-wrapper"));

  const refreshed = transformTimeline({
    posts: [
      plainRepost({
        id: "nathan-repost",
        screenName: "NathanCBrindle",
        name: "Nathan C. Brindle",
        createdAt: laterAt,
        target: sarahTweet(),
        wrapperId: "visibility-wrapper",
      }),
    ],
    seenRecords: catchup.seenUpdates,
    batchId: "batch-refresh",
    now: laterAt,
    retentionDays: 5,
  });
  assert.equal(refreshed.items.length, 0);
  assert.equal(refreshed.dropped[0].reason, "plain-repost-seen");
});

test("a repost still matches when an older seen row only stored the visibility wrapper id", () => {
  const refreshed = transformTimeline({
    posts: [
      plainRepost({
        id: "nathan-repost",
        screenName: "NathanCBrindle",
        name: "Nathan C. Brindle",
        createdAt: laterAt,
        target: sarahTweet(),
        wrapperId: "visibility-wrapper",
      }),
    ],
    seenRecords: [{ id: "visibility-wrapper", seenAt: catchupAt, batchId: "batch-catchup", role: "alias" }],
    batchId: "batch-refresh",
    now: laterAt,
    retentionDays: 5,
  });
  assert.equal(refreshed.items.length, 0);
  assert.equal(refreshed.dropped[0].reason, "plain-repost-seen");
});

// Regression coverage for a plain repost ("Reposted by …", no comment) of a
// post that was already seen, in every order and within one batch.
const repostNow = laterAt + 60 * 60 * 1000;

function kurtOriginal() {
  return normalizeRawTweet(
    rawTweet({
      id: "kurt",
      text: "I was forged washing trucks, but otherwise thanks!",
      createdAt: catchupAt - 60 * 60 * 1000,
      screenName: "KurtSchlichter",
      name: "Kurt Schlichter",
    }),
  );
}

function repostOfKurt(id, screenName, createdAt) {
  const repost = rawTweet({
    id,
    text: "RT @KurtSchlichter: I was forged washing trucks, but otherwise thanks!",
    createdAt,
    screenName,
    name: screenName,
    retweetOf: kurtOriginalRaw(),
  });
  return normalizeRawTweet(repost);
}

function kurtOriginalRaw() {
  return rawTweet({
    id: "kurt",
    text: "I was forged washing trucks, but otherwise thanks!",
    createdAt: catchupAt - 60 * 60 * 1000,
    screenName: "KurtSchlichter",
    name: "Kurt Schlichter",
  });
}

function quoteOfKurt(id, createdAt) {
  return normalizeRawTweet(
    rawTweet({
      id,
      text: "classic Kurt",
      createdAt,
      screenName: "commenter",
      name: "Commenter",
      quote: kurtOriginalRaw(),
    }),
  );
}

function batch(posts, seenRecords, batchId, at, extra = {}) {
  return transformTimeline({ posts, seenRecords, batchId, now: at, retentionDays: 5, ...extra });
}

function shownPostIds(result) {
  const ids = [];
  for (const item of result.items) {
    if (item.type === "quoteGroup") {
      for (const comment of item.comments || []) ids.push(comment.id);
    } else if (item.post?.id) ids.push(item.post.id);
    else if (item.id) ids.push(item.id);
  }
  return ids;
}

test("original seen earlier: a later plain repost of it is filtered", () => {
  const first = batch([kurtOriginal()], [], "batch-morning", catchupAt);
  assert.equal(first.items.length, 1);
  assert.ok(first.seenUpdates.some((row) => row.id === "kurt"));
  const later = batch([repostOfKurt("dr-repost", "DataRepublican", laterAt)], first.seenUpdates, "batch-evening", repostNow);
  assert.equal(later.items.length, 0);
  assert.equal(later.dropped[0].reason, "plain-repost-seen");
});

test("plain repost seen earlier: the original post later is filtered", () => {
  const first = batch([repostOfKurt("r1", "earlyfan", catchupAt - 30 * 60 * 1000)], [], "batch-morning", catchupAt);
  assert.equal(first.items.length, 1);
  const later = batch([kurtOriginal()], first.seenUpdates, "batch-evening", repostNow);
  assert.equal(later.items.length, 0);
  assert.equal(later.dropped[0].reason, "already-seen");
});

test("plain repost seen earlier: a different account's plain repost later is filtered", () => {
  const first = batch([repostOfKurt("r1", "earlyfan", catchupAt - 30 * 60 * 1000)], [], "batch-morning", catchupAt);
  const later = batch([repostOfKurt("dr-repost", "DataRepublican", laterAt)], first.seenUpdates, "batch-evening", repostNow);
  assert.equal(later.items.length, 0);
  assert.equal(later.dropped[0].reason, "plain-repost-seen");
});

test("two plain reposts of the same post in one batch keep only one", () => {
  const result = batch(
    [repostOfKurt("r2", "DataRepublican", laterAt), repostOfKurt("r1", "earlyfan", catchupAt)],
    [],
    "batch-evening",
    repostNow,
  );
  assert.equal(result.items.length, 1);
  assert.equal(result.dropped.length, 1);
  assert.equal(result.dropped[0].reason, "plain-repost-seen");
});

test("original and its plain repost in one batch keep the original only", () => {
  const result = batch(
    [repostOfKurt("dr-repost", "DataRepublican", laterAt), kurtOriginal()],
    [],
    "batch-evening",
    repostNow,
  );
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].post?.repostedBy ?? null, null);
});

test("a quote post (repost with comment) of a seen post is still shown", () => {
  const first = batch([kurtOriginal()], [], "batch-morning", catchupAt);
  const later = batch([quoteOfKurt("quote-1", laterAt)], first.seenUpdates, "batch-evening", repostNow);
  assert.equal(later.dropped.length, 0);
  assert.ok(shownPostIds(later).includes("quote-1"), JSON.stringify(later.items));
});

test("a quote post of a post seen earlier as a plain repost is still shown", () => {
  const first = batch([repostOfKurt("r1", "earlyfan", catchupAt - 30 * 60 * 1000)], [], "batch-morning", catchupAt);
  const later = batch([quoteOfKurt("quote-2", laterAt)], first.seenUpdates, "batch-evening", repostNow);
  assert.equal(later.dropped.length, 0);
  assert.ok(shownPostIds(later).includes("quote-2"), JSON.stringify(later.items));
});

test("filtering a repost of an older post leaves the pull window and watermark alone", () => {
  const watermark = catchupAt - 2 * 60 * 60 * 1000;
  const session = sessionAfterPull({ now: repostNow, watermark, initialWindowHours: 6 });
  const first = batch([kurtOriginal()], [], "batch-morning", catchupAt);
  const repost = repostOfKurt("dr-repost", "DataRepublican", laterAt);
  // The repost's timeline time is the repost time, not the older original's time.
  assert.equal(repost.createdAt, laterAt);
  assert.ok(repost.contentCreatedAt < repost.createdAt);
  const later = batch([repost], first.seenUpdates, "batch-evening", repostNow);
  assert.equal(later.items.length, 0);
  assert.equal(session.watermark, repostNow);
  assert.equal(session.window.since, watermark);
});
