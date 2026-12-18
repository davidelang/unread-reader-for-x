function patchOne(post, tweetId, liked) {
  if (!post || post.id !== tweetId || post.liked === liked) return post;
  const delta = liked ? 1 : -1;
  return {
    ...post,
    liked,
    metrics: {
      ...post.metrics,
      likes: Math.max(0, (Number(post.metrics?.likes) || 0) + delta),
    },
  };
}

/** Optimistic like/unlike for a post and any embedded copy of the same quoted post. */
export function updateLiked(posts, tweetId, liked) {
  return (posts || []).map((post) => {
    if (!post) return post;
    const next = patchOne(post, tweetId, liked);
    if (!next.quotedPost) return next;
    return { ...next, quotedPost: patchOne(next.quotedPost, tweetId, liked) };
  });
}

export function updateItemsLiked(items, tweetId, liked) {
  return (items || []).map((item) => {
    if (item.type === "quoteGroup") {
      return {
        ...item,
        comments: updateLiked(item.comments, tweetId, liked),
        quotedPost: patchOne(item.quotedPost, tweetId, liked),
      };
    }
    if (item.type === "threadGroup") {
      return { ...item, posts: updateLiked(item.posts, tweetId, liked) };
    }
    const [post] = updateLiked([item.post], tweetId, liked);
    return { ...item, post };
  });
}

/** Standard posts show 280 characters. X Premium note replies go to 25,000. */
export const STANDARD_REPLY_LIMIT = 280;
export const PREMIUM_REPLY_LIMIT = 25000;
export const LONG_REPLY_WARNING =
  'Past 280 characters: part of this reply will be collapsed behind "Show more" (requires X Premium)';

export function replyLength(text) {
  return [...String(text ?? "")].length;
}

/** Live composer label. Over 280 this warns; it does not block typing or sending. */
export function replyCounterLabel(text) {
  const count = replyLength(text);
  if (count > PREMIUM_REPLY_LIMIT) return `${count} chars · Replies are limited to 25,000 characters.`;
  if (count > STANDARD_REPLY_LIMIT) return `${count} chars · ${LONG_REPLY_WARNING}`;
  return `${count}/${STANDARD_REPLY_LIMIT}`;
}

export function validateReply(text) {
  const trimmed = String(text ?? "").trim();
  if (!trimmed) return { ok: false, error: "Write a reply first." };
  const length = replyLength(trimmed);
  if (length > PREMIUM_REPLY_LIMIT) {
    return { ok: false, error: "Replies are limited to 25,000 characters." };
  }
  const long = length > STANDARD_REPLY_LIMIT;
  return { ok: true, text: trimmed, long, warning: long ? LONG_REPLY_WARNING : "" };
}

/** Shown in the composer when X rejects a reply. The draft itself stays put. */
export function replyFailureNote(message, { long = false } = {}) {
  const detail = message || "Reply failed.";
  if (!long) return detail;
  return `${detail} Long replies need X Premium. Your draft is still in the box.`;
}
