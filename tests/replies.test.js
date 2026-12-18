import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import {
  LONG_REPLY_WARNING,
  replyCounterLabel,
  replyFailureNote,
  validateReply,
} from "../src/lib/actions.js";
import {
  buildNoteReplyRequest,
  buildReplyRequest,
  routeReplyRequest,
} from "../src/lib/requests.js";
import {
  FALLBACK_QUERY_IDS,
  describeSignatures,
  extractOperationsFromBundle,
  fallbackSignature,
  mergeCapture,
} from "../src/lib/signatures.js";
import { renderReader, updateReplyCounter } from "../src/content/render.js";
import { post } from "./helpers.js";
import { READER_VERSION } from "../src/lib/version.js";

const signature = { queryId: "qid", features: { view_counts_everywhere_api_enabled: true } };

test("validateReply allows long replies up to 25,000 characters", () => {
  assert.equal(validateReply("  ").ok, false);
  const short = validateReply("  hello ");
  assert.equal(short.ok, true);
  assert.equal(short.text, "hello");
  assert.equal(short.long, false);
  assert.equal(short.warning, "");

  const exact = validateReply("x".repeat(280));
  assert.equal(exact.ok, true);
  assert.equal(exact.long, false);
  assert.equal(validateReply("🚀".repeat(280)).long, false);

  const longer = validateReply(`  ${"x".repeat(281)}  `);
  assert.equal(longer.ok, true);
  assert.equal(longer.long, true);
  assert.equal(longer.warning, LONG_REPLY_WARNING);
  assert.equal(longer.text.length, 281);

  const premium = validateReply("y".repeat(25000));
  assert.equal(premium.ok, true);
  assert.equal(premium.long, true);
  const tooLong = validateReply("y".repeat(25001));
  assert.equal(tooLong.ok, false);
  assert.match(tooLong.error, /25,000/);
});

test("reply counters warn past 280 and note-tweet routing uses CreateNoteTweet", () => {
  assert.equal(replyCounterLabel("x".repeat(120)), "120/280");
  assert.equal(replyCounterLabel("x".repeat(280)), "280/280");
  assert.equal(
    replyCounterLabel("x".repeat(340)),
    `340 chars · ${LONG_REPLY_WARNING}`,
  );
  assert.match(replyCounterLabel("x".repeat(25001)), /25,000/);

  const short = buildReplyRequest(signature, { tweetId: 55, text: "hi" });
  assert.match(short.url, /\/qid\/CreateTweet$/);
  assert.equal(short.body.variables.reply.in_reply_to_tweet_id, "55");
  assert.deepEqual(short.body.variables.reply.exclude_reply_user_ids, []);
  assert.equal(short.body.variables.tweet_text, "hi");

  const note = buildNoteReplyRequest(signature, { tweetId: "55", text: "x".repeat(340) });
  assert.match(note.url, /\/qid\/CreateNoteTweet$/);
  assert.equal(note.body.variables.reply.in_reply_to_tweet_id, "55");
  assert.deepEqual(note.body.variables.reply.exclude_reply_user_ids, []);
  assert.equal(note.body.variables.tweet_text.length, 340);
  assert.equal(note.body.features.longform_notetweets_creation_enabled, true);
  assert.equal(note.body.features.view_counts_everywhere_api_enabled, true);

  assert.match(routeReplyRequest(signature, { tweetId: "9", text: "x".repeat(280) }).url, /CreateTweet$/);
  assert.match(routeReplyRequest(signature, { tweetId: "9", text: "x".repeat(281) }).url, /CreateNoteTweet$/);
  assert.match(replyFailureNote("You are not subscribed.", { long: true }), /draft is still in the box/);
  assert.equal(replyFailureNote("Reply failed.", { long: false }), "Reply failed.");
});

test("CreateNoteTweet is captured, scanned, and shown in Connection", () => {
  assert.equal(FALLBACK_QUERY_IDS.CreateNoteTweet, "_eeuQKX1-VyRP_ROM-GN7g");
  assert.equal(fallbackSignature("CreateNoteTweet").queryId, FALLBACK_QUERY_IDS.CreateNoteTweet);
  const found = extractOperationsFromBundle(
    '{queryId:"_eeuQKX1-VyRP_ROM-GN7g",operationName:"CreateNoteTweet"}',
  );
  assert.equal(found.CreateNoteTweet, "_eeuQKX1-VyRP_ROM-GN7g");
  const merged = mergeCapture({}, { operationName: "CreateNoteTweet", queryId: "live-note" }, 1);
  assert.equal(describeSignatures(merged.signatures, {}).note, "live");
  assert.equal(describeSignatures({}, {}).note, "missing");
});

test("the composer counter updates past 280 without blocking input or rebuilding the feed", () => {
  const dom = new JSDOM("<!doctype html><body><div id='root'></div></body>");
  const root = dom.window.document.getElementById("root");
  const now = Date.parse("2026-12-17T12:00:00Z");
  const state = {
    items: [
      {
        type: "post",
        id: "a",
        post: post({ id: "a", text: "hello", createdAt: now, contentCreatedAt: now }),
      },
    ],
    sortOrder: "oldest",
    retentionDays: 5,
    initialWindowHours: 6,
    loading: false,
    statusText: "Ready",
    errorText: "",
    windowLabel: "",
    droppedCount: 0,
    signature: { timeline: "live", like: "missing", unlike: "missing", reply: "live", note: "fallback", auth: "captured", csrf: true },
    expandedQuotes: {},
    expandedMedia: {},
    replyingId: "a",
    drafts: { a: "hi" },
    replyNotes: {},
    now,
    watermark: now,
    storageWarning: "",
  };
  renderReader(root, state, {
    onDraft: (id, text) => updateReplyCounter(root, id, text),
    onReply: () => {},
    onCancelReply: () => {},
  });
  const feed = root.querySelector(".xfr-feed");
  feed.scrollTop = 180;
  const box = root.querySelector('textarea[data-reply-for="a"]');
  const count = root.querySelector(".xfr-reply-count");
  assert.equal(box.getAttribute("maxlength"), null);
  assert.equal(count.textContent, "2/280");
  assert.equal(root.querySelector('[data-connection-value="note"]').textContent, "built-in fallback");
  assert.equal(root.querySelector('[data-connection-value="version"]').textContent, READER_VERSION);

  const long = "x".repeat(340);
  box.value = long;
  box.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  assert.equal(box.value, long);
  assert.equal(count.textContent, `340 chars · ${LONG_REPLY_WARNING}`);
  assert.equal(count.classList.contains("is-long"), true);
  assert.equal(root.querySelector(".xfr-feed"), feed);
  assert.equal(feed.scrollTop, 180);
  assert.equal(root.querySelector('button[type="submit"]').disabled, false);
});
