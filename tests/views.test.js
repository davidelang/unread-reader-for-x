import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { dropPriorSeen } from "../src/lib/dedupe.js";
import { collectPlusBatch } from "../src/lib/paging.js";
import { parseTimelinePayload } from "../src/lib/parseTimeline.js";
import { buildTimelineRequest } from "../src/lib/requests.js";
import { priorSeenIdSet } from "../src/lib/retention.js";
import { transformTimeline } from "../src/lib/transform.js";
import { sessionAfterPull } from "../src/lib/watermark.js";
import {
  inspectHomeDom,
  resolveHomeView,
  viewFromRequest,
  viewHeading,
} from "../src/lib/views.js";
import { renderReader } from "../src/content/render.js";
import { post, rawTweet, timelinePayload } from "./helpers.js";

function domFrom(html) {
  return new JSDOM(html).window.document;
}

test("home view detection uses the selected tab, the sort state, and captured requests", () => {
  const forYou = domFrom(`
    <div role="tablist">
      <a role="tab" aria-selected="true">For you</a>
      <a role="tab" aria-selected="false">Following</a>
    </div>
  `);
  const recent = domFrom(`
    <div role="tablist">
      <a role="tab" aria-selected="false">For you</a>
      <a role="tab" aria-selected="true">Following</a>
    </div>
    <button aria-pressed="true">Recent</button>
    <button aria-pressed="false">Most relevant</button>
  `);
  const relevant = domFrom(`
    <div role="tablist">
      <a role="tab" aria-selected="true">Following</a>
    </div>
    <div role="menuitemradio" aria-checked="true">Most relevant</div>
  `);
  assert.equal(inspectHomeDom(forYou).tab, "for-you");
  assert.equal(resolveHomeView({ ...inspectHomeDom(forYou), capturedView: "following-recent" }), "for-you");
  assert.equal(inspectHomeDom(recent).sort, "recent");
  assert.equal(resolveHomeView(inspectHomeDom(recent)), "following-recent");
  assert.equal(inspectHomeDom(relevant).sort, "relevant");
  assert.equal(resolveHomeView(inspectHomeDom(relevant)), "following-relevant");
  assert.equal(
    resolveHomeView({ tab: "following", sort: null, capturedView: "following-relevant" }),
    "following-relevant",
  );
  assert.equal(viewFromRequest({ operationName: "HomeTimeline", variables: {} }), "for-you");
  assert.equal(
    viewFromRequest({ operationName: "HomeLatestTimeline", variables: { enableRanking: false } }),
    "following-recent",
  );
  assert.equal(
    viewFromRequest({ operationName: "HomeLatestTimeline", variables: { enableRanking: true } }),
    "following-relevant",
  );
  assert.equal(viewHeading("for-you"), "For you");
  assert.equal(viewHeading("following-recent"), "Following · Recent");
  assert.equal(viewHeading("following-relevant"), "Following · Relevant");
});

test("a post seen on For you is filtered from Following recent without moving the watermark", () => {
  const now = Date.parse("2026-12-17T18:00:00Z");
  const watermark = now - 6 * 60 * 60 * 1000;
  const seenInForYou = transformTimeline({
    posts: [post({ id: "seen-there", createdAt: now - 60 * 60 * 1000, text: "already in for you" })],
    seenRecords: [],
    batchId: "batch-for-you",
    order: "ranked",
    now,
    retentionDays: 5,
  });
  assert.equal(seenInForYou.seenUpdates.some((row) => row.id === "seen-there"), true);
  const recentWindow = sessionAfterPull({ now, watermark, initialWindowHours: 6 });
  assert.equal(recentWindow.watermark, now);
  assert.equal(recentWindow.window.since, watermark);
  const prior = priorSeenIdSet(
    seenInForYou.seenUpdates.map((row) => ({ ...row, seenAt: now })),
    "batch-recent",
    now,
    5,
  );
  const recent = transformTimeline({
    posts: [
      post({ id: "seen-there", createdAt: now - 30 * 60 * 1000, text: "already in for you" }),
      post({ id: "fresh", createdAt: now - 20 * 60 * 1000, text: "still unread" }),
    ],
    seenRecords: [],
    batchId: "batch-recent",
    priorSeenIds: prior,
    order: "oldest",
    now,
    retentionDays: 5,
  });
  assert.deepEqual(
    recent.items.map((item) => item.id),
    ["fresh"],
  );
  assert.equal(recent.dropped.some((item) => item.post.id === "seen-there"), true);
  assert.equal(dropPriorSeen([post({ id: "seen-there" })], prior).kept.length, 0);
  assert.equal(sessionAfterPull({ now: now + 1000, watermark, initialWindowHours: 6 }).window.since, watermark);
});

test("HomeTimeline drops promoted and who-to-follow entries", () => {
  const keep = rawTweet({ id: "1", text: "organic" });
  const ad = rawTweet({ id: "2", text: "ad" });
  const parsed = parseTimelinePayload({
    data: {
      home: {
        home_timeline_urt: {
          instructions: [
            {
              type: "TimelineAddEntries",
              entries: [
                {
                  entryId: "tweet-1",
                  content: { entryType: "TimelineTimelineItem", itemContent: { tweet_results: { result: keep } } },
                },
                {
                  entryId: "promoted-tweet-2",
                  content: {
                    entryType: "TimelineTimelineItem",
                    promotedMetadata: { advertiser: "ad" },
                    itemContent: { tweet_results: { result: ad } },
                  },
                },
                {
                  entryId: "who-to-follow-0",
                  content: {
                    entryType: "TimelineTimelineModule",
                    displayType: "WhoToFollow",
                    itemContent: { tweet_results: { result: rawTweet({ id: "3", text: "suggestion" }) } },
                  },
                },
                {
                  entryId: "cursor-bottom",
                  content: { entryType: "TimelineTimelineCursor", cursorType: "Bottom", value: "next-page" },
                },
              ],
            },
          ],
        },
      },
    },
  });
  assert.deepEqual(parsed.tweets.map((tweet) => tweet.id), ["1"]);
  assert.equal(parsed.bottomCursor, "next-page");
});

test("ranked feeds show +50 and Following recent keeps Pull unread and the time rows", () => {
  const dom = new JSDOM("<!doctype html><body><div id='root'></div></body>");
  const root = dom.window.document.getElementById("root");
  const base = {
    items: [],
    sidebar: "wide",
    retentionDays: 5,
    initialWindowHours: 6,
    loading: false,
    statusText: "Ready",
    errorText: "",
    windowLabel: "",
    droppedCount: 0,
    signature: { timeline: "live", forYou: "live", relevant: "missing", like: "missing", unlike: "missing", reply: "missing", note: "missing", auth: "missing", csrf: false },
    expandedQuotes: {},
    expandedMedia: {},
    replyingId: null,
    drafts: {},
    replyNotes: {},
    now: Date.now(),
    watermark: 1,
    storageWarning: "",
  };
  renderReader(root, { ...base, view: "for-you", sortOrder: "ranked", sidebar: "wide" }, {});
  assert.equal(root.querySelector("h1").textContent, "For you");
  assert.equal(root.querySelector(".xfr-plus").textContent, "Load +50");
  assert.equal(root.querySelector(".xfr-plus").getAttribute("data-action"), "plus");
  assert.equal(root.querySelector(".xfr-pull"), null);
  assert.equal(root.querySelector(".xfr-older"), null);
  assert.equal(root.querySelector(".xfr-ghost").textContent, "Ranked");
  renderReader(root, { ...base, view: "for-you", sortOrder: "ranked", sidebar: "narrow" }, {});
  const pill = root.querySelector(".xfr-plus-pill");
  assert.equal(pill.textContent, "+50");
  assert.equal(pill.getAttribute("data-action"), "plus");
  assert.equal(pill.getAttribute("title"), "Load next 50 unseen posts");
  assert.equal(root.querySelector(".xfr-pull"), null);
  assert.equal(root.querySelector(".xfr-older"), null);
  renderReader(root, { ...base, view: "following-relevant", sortOrder: "ranked", sidebar: "wide" }, {});
  assert.equal(root.querySelector("h1").textContent, "Following · Relevant");
  assert.equal(root.querySelector(".xfr-plus").textContent, "Load +50");
  renderReader(root, { ...base, view: "following-recent", sortOrder: "oldest", sidebar: "wide" }, {});
  assert.equal(root.querySelector("h1").textContent, "Following · Recent");
  assert.equal(root.querySelector(".xfr-plus"), null);
  assert.equal(root.querySelector(".xfr-pull").textContent, "Pull unread");
  assert.ok(root.querySelector('.xfr-older input[aria-label="Hours"]'));
  assert.ok(root.querySelector('.xfr-older input[aria-label="Since date"]'));
  const request = buildTimelineRequest(
    {
      queryId: "gAjp1FPX2H4BOg7InW6LUA",
      method: "GET",
      variables: {
        count: 20,
        includePromotedContent: true,
        requestContext: "launch",
        topicIds: ["123", "456"],
        withCommunity: true,
      },
      features: { view_counts_everywhere_api_enabled: true },
    },
    { operationName: "HomeTimeline", count: 20 },
  );
  assert.equal(request.method, "GET");
  assert.equal(request.body, null);
  const variables = JSON.parse(new URL(request.url).searchParams.get("variables"));
  assert.deepEqual(variables.topicIds, ["123", "456"]);
  assert.equal(variables.withCommunity, true);
  assert.equal(variables.includePromotedContent, true);
  assert.equal("enableRanking" in variables, false);
  assert.match(request.url, /\/gAjp1FPX2H4BOg7InW6LUA\/HomeTimeline\?/);
});

test("+50 pages until 50 unseen posts and the next click continues from the cursor", async () => {
  const watermark = 1_700_000_000_000;
  const seen = new Set(["2", "4"]);
  let calls = 0;
  const first = await collectPlusBatch({
    seenIds: seen,
    targetCount: 3,
    maxPages: 10,
    fetchPage: async ({ cursor }) => {
      calls += 1;
      const index = cursor ? Number(cursor) : 0;
      const id = String(index + 1);
      return timelinePayload([rawTweet({ id, text: id })], {
        cursor: String(index + 1),
        promoted: [rawTweet({ id: `promo-${id}`, text: "promo" })],
      });
    },
  });
  assert.deepEqual(first.posts.map((item) => item.id), ["1", "3", "5"]);
  assert.equal(first.added, 3);
  assert.ok(calls >= 5);
  assert.equal(first.bottomCursor, String(calls));
  const next = await collectPlusBatch({
    seenIds: seen,
    targetCount: 2,
    cursor: first.bottomCursor,
    fetchPage: async ({ cursor }) => {
      const index = Number(cursor);
      return timelinePayload([rawTweet({ id: String(index + 1), text: "more" })], { cursor: null });
    },
  });
  assert.equal(next.posts[0].id, String(Number(first.bottomCursor) + 1));
  assert.equal(next.bottomCursor, null);
  assert.equal(watermark, 1_700_000_000_000);
});
