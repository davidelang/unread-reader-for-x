import { identityIds } from "./dedupe.js";
import { parseTimelinePayload } from "./parseTimeline.js";
import { inWindow } from "./watermark.js";

export const DEFAULT_PAGE_COUNT = 20;
export const DEFAULT_MAX_PAGES = 50;

/**
 * Keep paging while the oldest tweet on this page is still newer than the
 * cutoff and X has given us a bottom cursor. `pageIndex` is zero-based.
 */
export function nextPageDecision({
  pageTweets,
  since,
  pageIndex,
  maxPages = DEFAULT_MAX_PAGES,
  bottomCursor,
}) {
  if (!pageTweets || pageTweets.length === 0) return { fetchMore: false, reason: "empty" };
  let oldest = Infinity;
  for (const tweet of pageTweets) {
    if (Number.isFinite(tweet.createdAt) && tweet.createdAt < oldest) oldest = tweet.createdAt;
  }
  if (oldest <= since) return { fetchMore: false, reason: "reached-cutoff" };
  if (!bottomCursor) return { fetchMore: false, reason: "no-cursor" };
  if (pageIndex + 1 >= maxPages) return { fetchMore: false, reason: "max-pages" };
  return { fetchMore: true, reason: "continue" };
}

/**
 * Collapse the same post seen on more than one page.
 * A real post wins over a plain repost of it. Otherwise the earlier
 * timeline event wins, so the first repost in time is the one we keep.
 */
export function mergeTimelinePosts(posts) {
  const byId = new Map();
  for (const post of posts || []) {
    if (!post || post.id == null) continue;
    const existing = byId.get(post.id);
    if (!existing) {
      byId.set(post.id, post);
      continue;
    }
    const existingDirect = !existing.repostedBy;
    const nextDirect = !post.repostedBy;
    if (nextDirect && !existingDirect) {
      byId.set(post.id, post);
      continue;
    }
    if (existingDirect && !nextDirect) continue;
    if (post.createdAt < existing.createdAt) byId.set(post.id, post);
  }
  return [...byId.values()];
}

export function selectPostsInWindow(posts, window) {
  const inRange = (posts || []).filter((post) => post && inWindow(post.createdAt, window));
  return mergeTimelinePosts(inRange);
}

/**
 * Page HomeLatestTimeline until the cutoff, the cursor ends, or the page cap.
 * `fetchPage` returns a raw GraphQL payload and is injected so tests can
 * simulate pages without the network.
 */
export async function collectTimeline({
  fetchPage,
  since,
  until,
  maxPages = DEFAULT_MAX_PAGES,
  count = DEFAULT_PAGE_COUNT,
}) {
  const scanned = [];
  let cursor = null;
  let pages = 0;
  let stopReason = "empty";
  while (pages < maxPages) {
    const payload = await fetchPage({ cursor, count });
    pages += 1;
    const parsed = parseTimelinePayload(payload);
    scanned.push(...parsed.tweets);
    const decision = nextPageDecision({
      pageTweets: parsed.tweets,
      since,
      pageIndex: pages - 1,
      maxPages,
      bottomCursor: parsed.bottomCursor,
    });
    stopReason = decision.reason;
    if (!decision.fetchMore) break;
    cursor = parsed.bottomCursor;
  }
  return {
    posts: selectPostsInWindow(scanned, { since, until }),
    scanned: scanned.length,
    pages,
    stopReason,
  };
}

export const RANKED_MAX_PAGES = 3;
export const RANKED_MAX_TWEETS = 100;
export const PLUS_UNSEEN_TARGET = 50;
export const PLUS_PAGE_CAP = 10;

/**
 * First pages of a ranked home feed. Stops at 3 pages, about 100 tweets,
 * an empty page, or a missing bottom cursor.
 */
export async function collectRankedTimeline({
  fetchPage,
  maxPages = RANKED_MAX_PAGES,
  maxTweets = RANKED_MAX_TWEETS,
  cursor = null,
}) {
  const scanned = [];
  let pages = 0;
  let bottomCursor = cursor || null;
  let stopReason = "empty";
  let nextCursor = cursor || null;
  while (pages < maxPages && scanned.length < maxTweets) {
    const payload = await fetchPage({ cursor: nextCursor });
    pages += 1;
    const parsed = parseTimelinePayload(payload);
    scanned.push(...parsed.tweets);
    bottomCursor = parsed.bottomCursor || null;
    if (!parsed.tweets.length) {
      stopReason = "empty";
      bottomCursor = null;
      break;
    }
    if (!parsed.bottomCursor) {
      stopReason = "no-cursor";
      break;
    }
    if (pages >= maxPages || scanned.length >= maxTweets) {
      stopReason = pages >= maxPages ? "max-pages" : "max-tweets";
      break;
    }
    stopReason = "continue";
    nextCursor = parsed.bottomCursor;
  }
  return {
    posts: mergeTimelinePosts(scanned),
    bottomCursor,
    scanned: scanned.length,
    pages,
    stopReason,
  };
}

/**
 * Page a ranked timeline until `targetCount` posts are new to `seenIds`,
 * the cursor ends, or `maxPages` is reached.
 * With `includeSeen` (filtering off), every loaded post counts toward
 * `targetCount`, including posts already in `seenIds`.
 */
export async function collectPlusBatch({
  fetchPage,
  seenIds,
  targetCount = PLUS_UNSEEN_TARGET,
  maxPages = PLUS_PAGE_CAP,
  cursor = null,
  includeSeen = false,
}) {
  const seen = new Set(seenIds || []);
  // Posts already counted in this batch (by any identity id), so a post that
  // repeats on a later page is not counted twice when seen posts are included.
  const countedIds = new Set();
  const unseen = [];
  let pages = 0;
  let bottomCursor = null;
  let nextCursor = cursor || null;
  let stopReason = "empty";
  while (pages < maxPages && unseen.length < targetCount) {
    const payload = await fetchPage({ cursor: nextCursor });
    pages += 1;
    const parsed = parseTimelinePayload(payload);
    for (const tweet of parsed.tweets) {
      if (unseen.length >= targetCount) break;
      const ids = identityIds(tweet);
      if (includeSeen) {
        if (ids.some((id) => countedIds.has(id))) continue;
      } else if (ids.some((id) => seen.has(id))) continue;
      unseen.push(tweet);
      for (const id of ids) {
        seen.add(id);
        countedIds.add(id);
      }
    }
    bottomCursor = parsed.bottomCursor || null;
    if (!parsed.tweets.length) {
      stopReason = "empty";
      bottomCursor = null;
      break;
    }
    if (!parsed.bottomCursor) {
      stopReason = "no-cursor";
      break;
    }
    if (unseen.length >= targetCount) {
      stopReason = "target";
      break;
    }
    if (pages >= maxPages) {
      stopReason = "max-pages";
      break;
    }
    nextCursor = parsed.bottomCursor;
  }
  return {
    posts: mergeTimelinePosts(unseen).slice(0, targetCount),
    bottomCursor,
    pages,
    stopReason,
    added: Math.min(unseen.length, targetCount),
  };
}
