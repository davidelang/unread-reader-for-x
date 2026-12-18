function byTime(a, b) {
  if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
  const aKey = a.sourceId || a.id;
  const bKey = b.sourceId || b.id;
  if (aKey < bKey) return -1;
  if (aKey > bKey) return 1;
  return 0;
}

/** Every id that refers to this same underlying post, including visibility-wrapper ids. */
export function identityIds(post) {
  const ids = [];
  const seen = new Set();
  const add = (value) => {
    if (value == null || value === "") return;
    const id = String(value);
    if (seen.has(id)) return;
    seen.add(id);
    ids.push(id);
  };
  add(post?.id);
  for (const alias of post?.aliasIds || []) add(alias);
  return ids;
}

function intersects(ids, set) {
  for (const id of ids) if (set.has(id)) return true;
  return false;
}

/**
 * Drop plain reposts whose underlying post is already in this batch
 * or was stored from an earlier batch.
 *
 * A plain repost is any item with `repostedBy` set. Matching uses the
 * canonical post id and any alias ids (visibility wrappers, legacy id strings).
 * The first time that underlying post shows up, the earliest repost is kept.
 * If the post itself is also in the batch, the post is kept and every plain
 * repost of it is dropped.
 */
/** Drop originals and reposts already stored from any view. */
export function dropPriorSeen(posts, priorSeenIds) {
  const prior = priorSeenIds instanceof Set ? priorSeenIds : new Set(priorSeenIds || []);
  const kept = [];
  const dropped = [];
  for (const post of posts || []) {
    if (!post) continue;
    if (!post.repostedBy && intersects(identityIds(post), prior)) dropped.push({ post, reason: "already-seen" });
    else kept.push(post);
  }
  return { kept, dropped };
}

export function dedupePlainReposts(posts, priorSeenIds) {
  const prior = priorSeenIds instanceof Set ? priorSeenIds : new Set(priorSeenIds || []);
  const directs = new Map();
  const reposts = [];
  for (const post of posts || []) {
    if (!post || post.id == null || post.id === "") continue;
    if (post.repostedBy) reposts.push(post);
    else {
      const list = directs.get(post.id) || [];
      list.push(post);
      directs.set(post.id, list);
    }
  }

  const kept = [];
  const dropped = [];
  const batchContent = new Set();
  for (const [, list] of directs) {
    const sorted = list.sort(byTime);
    kept.push(sorted[0]);
    for (const id of identityIds(sorted[0])) batchContent.add(id);
    for (const post of sorted.slice(1)) dropped.push({ post, reason: "duplicate-id" });
  }

  const keptRepostContent = new Set();
  for (const post of reposts.sort(byTime)) {
    const ids = identityIds(post);
    if (intersects(ids, prior) || intersects(ids, batchContent) || intersects(ids, keptRepostContent)) {
      dropped.push({ post, reason: "plain-repost-seen" });
      continue;
    }
    kept.push(post);
    for (const id of ids) keptRepostContent.add(id);
  }
  return { kept, dropped };
}
