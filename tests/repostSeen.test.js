import assert from "node:assert/strict";
import test from "node:test";
import { normalizeRawTweet } from "../src/lib/normalize.js";
import { extendLoadedTimeline, transformTimeline } from "../src/lib/transform.js";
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
