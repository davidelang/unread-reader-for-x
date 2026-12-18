import { applyAbbreviation } from "./abbreviate.js";
import { dedupePlainReposts, dropPriorSeen } from "./dedupe.js";
import { assembleTimeline } from "./groupThreads.js";
import { mergeTimelinePosts } from "./paging.js";
import { priorSeenIdSet, pruneSeenRecords } from "./retention.js";
import { sortItems } from "./sortItems.js";

function addSeen(byId, id, role, { batchId, seenAt }) {
  if (id == null || id === "" || byId.has(id)) return;
  byId.set(id, { id: String(id), seenAt, batchId, role });
}

/** Ids worth remembering from a post we kept, including quote targets and wrapper aliases. */
export function seenUpdatesForPosts(posts, { batchId, seenAt }) {
  const byId = new Map();
  const meta = { batchId, seenAt };
  for (const post of posts || []) {
    if (!post) continue;
    addSeen(byId, post.id, post.repostedBy ? "underlying" : "primary", meta);
    for (const alias of post.aliasIds || []) addSeen(byId, alias, "alias", meta);
    if (post.kind === "quote" && post.quotedPostId) addSeen(byId, post.quotedPostId, "quoted", meta);
    if (post.quotedPost?.id) addSeen(byId, post.quotedPost.id, "quoted", meta);
    for (const alias of post.quotedPost?.aliasIds || []) addSeen(byId, alias, "alias", meta);
  }
  return [...byId.values()];
}

/**
 * Full reader pipeline for one batch:
 * prune expired seen-rows, drop already-seen plain reposts, group quotes
 * and self-threads, abbreviate quotes whose target was seen in a prior batch,
 * then sort.
 * Seen-row updates include every kept post and quoted target, even when a
 * card is folded into a quote group and not drawn on its own.
 */
export function transformTimeline({
  posts,
  seenRecords = [],
  batchId,
  priorSeenIds = null,
  order = "oldest",
  now,
  retentionDays = 5,
}) {
  const { kept: liveRecords, removed } = pruneSeenRecords(seenRecords, now, retentionDays);
  // A snapshot taken before this session's writes is the prior-batch set.
  // Records saved while loading older stay in the same session and must not
  // abbreviate posts that were first loaded by the pull.
  const prior =
    priorSeenIds == null
      ? priorSeenIdSet(liveRecords, batchId, now, retentionDays)
      : priorSeenIds instanceof Set
        ? priorSeenIds
        : new Set(priorSeenIds);
  const unseen = dropPriorSeen(posts, prior);
  const deduped = dedupePlainReposts(unseen.kept, prior);
  const kept = deduped.kept;
  const dropped = [...unseen.dropped, ...deduped.dropped];
  const grouped = applyAbbreviation(assembleTimeline(kept), prior);
  const items = sortItems(grouped, order);
  // Record ids from the posts we kept, not only the cards we drew. A base
  // post folded into a quote group must still be remembered for the next pull.
  const seenUpdates = seenUpdatesForPosts(kept, { batchId, seenAt: now });
  return { items, dropped, seenUpdates, pruned: removed, priorSeenIds: prior };
}

/**
 * Merge posts already on screen with a newly fetched older window, then run
 * dedupe, quote grouping, self-thread grouping, abbreviation, and sort
 * on the whole timeframe.
 */
export function extendLoadedTimeline({
  existingPosts = [],
  addedPosts = [],
  seenRecords = [],
  batchId,
  priorSeenIds = null,
  order = "oldest",
  now,
  retentionDays = 5,
}) {
  const posts = mergeTimelinePosts([...(existingPosts || []), ...(addedPosts || [])]);
  const result = transformTimeline({
    posts,
    seenRecords,
    batchId,
    priorSeenIds,
    order,
    now,
    retentionDays,
  });
  return { ...result, posts };
}
