function timesOf(values) {
  return (values || []).map((value) => value?.createdAt).filter((time) => Number.isFinite(time));
}

function edgeTime(item, order) {
  if (item.type === "post") return item.post?.createdAt ?? 0;
  const times = item.type === "threadGroup" ? timesOf(item.posts) : timesOf(item.comments);
  if (times.length === 0) return 0;
  return order === "newest" ? Math.max(...times) : Math.min(...times);
}

function rankAnchor(item) {
  if (Number.isFinite(item?.feedRank)) return item.feedRank;
  const values =
    item?.type === "threadGroup"
      ? item.posts
      : item?.type === "quoteGroup"
        ? item.comments
        : item?.post
          ? [item.post]
          : [];
  const ranks = (values || []).map((value) => value?.feedRank).filter((rank) => Number.isFinite(rank));
  if (ranks.length === 0) return null;
  return item?.type === "threadGroup" ? Math.max(...ranks) : Math.min(...ranks);
}

function compareIds(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * Oldest-first is the default. Newest-first reverses posts and, inside a
 * quote group, the comments. The quoted post is not one of the comments;
 * the renderer always places it underneath them. Posts inside a self-thread
 * stay oldest-to-newest either way; the card itself uses the thread's
 * oldest time or newest time to match the outer order.
 */
export function sortItems(items, order = "oldest") {
  if (order === "ranked") {
    const list = [...(items || [])];
    if (!list.some((item) => rankAnchor(item) != null)) return list;
    return list.sort((a, b) => {
      const left = rankAnchor(a);
      const right = rankAnchor(b);
      if (left == null) return 1;
      if (right == null) return -1;
      if (left !== right) return left - right;
      return compareIds(a.id, b.id);
    });
  }
  const newest = order === "newest";
  const direction = newest ? -1 : 1;
  const mode = newest ? "newest" : "oldest";
  const sorted = [...(items || [])].sort((a, b) => {
    const left = edgeTime(a, mode);
    const right = edgeTime(b, mode);
    if (left !== right) return (left - right) * direction;
    return compareIds(a.id, b.id);
  });
  return sorted.map((item) => {
    if (item.type !== "quoteGroup") return item;
    const comments = [...item.comments].sort((a, b) => {
      if (a.createdAt !== b.createdAt) return (a.createdAt - b.createdAt) * direction;
      return compareIds(a.id, b.id);
    });
    return { ...item, comments };
  });
}
