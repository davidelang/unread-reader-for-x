/**
 * Abbreviate a quoted post only when that post was seen in a prior batch
 * (still inside the retention window). Seeing it earlier in the current
 * batch does not abbreviate it.
 */
export function applyAbbreviation(items, priorSeenIds) {
  const prior = priorSeenIds instanceof Set ? priorSeenIds : new Set(priorSeenIds || []);
  return (items || []).map((item) => {
    if (item.type === "quoteGroup") {
      return { ...item, abbreviated: prior.has(item.targetId) };
    }
    if (item.type === "threadGroup") {
      return {
        ...item,
        posts: (item.posts || []).map((part) => ({
          ...part,
          abbreviated: Boolean(part?.kind === "quote" && part.quotedPostId && prior.has(String(part.quotedPostId))),
        })),
      };
    }
    if (item.type === "post" && item.post?.kind === "quote" && item.post.quotedPostId) {
      return { ...item, abbreviated: prior.has(item.post.quotedPostId) };
    }
    return { ...item, abbreviated: false };
  });
}
