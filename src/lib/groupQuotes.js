function quoteTargetId(post) {
  if (post?.kind !== "quote") return null;
  const id = post.quotedPost?.id || post.quotedPostId;
  return id == null || id === "" ? null : String(id);
}

function quotedBody(targetId, comments, posts) {
  const original = (posts || []).find(
    (post) => post && String(post.id) === String(targetId) && quoteTargetId(post) == null,
  );
  if (original) {
    return {
      id: original.id,
      text: original.text,
      author: original.author,
      media: original.media,
      links: Array.isArray(original.links) ? original.links : [],
      createdAt: original.contentCreatedAt ?? original.createdAt,
      metrics: original.metrics,
      liked: original.liked,
      kind: "original",
    };
  }
  const withQuoted = (comments || []).find((comment) => comment.quotedPost);
  return withQuoted ? withQuoted.quotedPost : null;
}

/**
 * When two or more quote-posts reference the same target, fold them into one
 * item: comments first, quoted post once underneath. A single quote stays its
 * own card. If the base post is also in this set, it is not rendered again as
 * its own card — the quote card or group is the one place it appears.
 */
export function groupQuotePosts(posts, options = {}) {
  const list = posts || [];
  const holdBack = options.holdBackIds instanceof Set ? options.holdBackIds : new Set(options.holdBackIds || []);
  const byTarget = new Map();
  for (const post of list) {
    if (holdBack.has(String(post.id))) continue;
    const targetId = quoteTargetId(post);
    if (!targetId) continue;
    const bucket = byTarget.get(targetId);
    if (bucket) bucket.push(post);
    else byTarget.set(targetId, [post]);
  }

  const combine = options.combine !== false;
  const groupedTargets = new Set();
  for (const [targetId, comments] of byTarget) {
    if (combine && comments.length >= 2) groupedTargets.add(targetId);
  }
  // With combining off, a base post quoted in this timeframe keeps its own card.
  const quotedTargets = combine ? new Set(byTarget.keys()) : new Set();
  const emitted = new Set();
  const items = [];

  for (const post of list) {
    if (holdBack.has(String(post.id))) continue;
    const targetId = quoteTargetId(post);
    if (targetId && groupedTargets.has(targetId)) {
      if (emitted.has(targetId)) continue;
      emitted.add(targetId);
      const comments = byTarget.get(targetId);
      items.push({
        type: "quoteGroup",
        id: `group:${targetId}`,
        targetId,
        comments: [...comments],
        quotedPost: quotedBody(targetId, comments, list),
        abbreviated: false,
      });
      continue;
    }
    if (!targetId && quotedTargets.has(String(post.id))) continue;
    if (targetId && quotedTargets.has(targetId)) {
      const body = quotedBody(targetId, byTarget.get(targetId), list);
      items.push({
        type: "post",
        id: String(post.id),
        post: body ? { ...post, quotedPost: body } : post,
        abbreviated: false,
      });
      continue;
    }
    items.push({
      type: "post",
      id: String(post.id),
      post,
      abbreviated: false,
    });
  }
  return items;
}
