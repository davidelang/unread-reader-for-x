import { groupQuotePosts } from "./groupQuotes.js";

function authorKey(post) {
  const id = post?.author?.id;
  if (id) return `id:${id}`;
  const screen = post?.author?.screenName;
  if (screen) return `sn:${String(screen).toLowerCase()}`;
  return null;
}

function replyTargetKind(post) {
  const authorId = String(post?.author?.id || "");
  const authorScreen = String(post?.author?.screenName || "").toLowerCase();
  const userId = post?.replyToUserId ? String(post.replyToUserId) : "";
  const screen = post?.replyToScreenName ? String(post.replyToScreenName).toLowerCase() : "";
  if (userId && authorId) return userId === authorId ? "self" : "other";
  if (screen && authorScreen) return screen === authorScreen ? "self" : "other";
  return "unknown";
}

/**
 * A conversation mate counts as a self-reply when it points at this author's
 * own post, names that author, or shares the conversation without naming
 * someone else. The last case covers a missing middle post.
 */
function isSelfConversationPart(post, ownIds) {
  const target = post?.replyToStatusId ? String(post.replyToStatusId) : "";
  if (target && ownIds.has(target)) return true;
  const kind = replyTargetKind(post);
  if (kind === "other") return false;
  if (kind === "self") return true;
  return Boolean(post?.conversationId);
}

function byCreated(a, b) {
  if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
  if (String(a.id) < String(b.id)) return -1;
  if (String(a.id) > String(b.id)) return 1;
  return 0;
}

function lookupPost(index, id) {
  if (!id) return null;
  return index.get(String(id)) || null;
}

/** Oldest-to-newest along reply links. Unlinked roots stay in time order. */
function orderChain(posts, index) {
  const children = new Map();
  const hasParent = new Set();
  for (const post of posts) {
    const target = post.replyToStatusId ? String(post.replyToStatusId) : "";
    const parent = lookupPost(index, target);
    if (!parent || String(parent.id) === String(post.id)) continue;
    if (!posts.includes(parent)) continue;
    const list = children.get(String(parent.id)) || [];
    list.push(post);
    children.set(String(parent.id), list);
    hasParent.add(String(post.id));
  }
  const ordered = [];
  const seen = new Set();
  const visit = (post) => {
    const id = String(post.id);
    if (seen.has(id)) return;
    seen.add(id);
    ordered.push(post);
    const kids = (children.get(id) || []).sort(byCreated);
    for (const kid of kids) visit(kid);
  };
  for (const root of posts.filter((post) => !hasParent.has(String(post.id))).sort(byCreated)) visit(root);
  for (const post of [...posts].sort(byCreated)) visit(post);
  return ordered;
}

/**
 * Chains of 2+ original posts. Plain reposts stay out.
 * A link is a loaded in-reply-to id (any author), a home-conversation module,
 * or the same author's conversation when an intermediate self-reply is missing.
 * Mixed authors are a conversation. One author is a thread.
 */
export function findReplyGroups(posts) {
  const list = (posts || []).filter((post) => post && post.id != null && post.id !== "" && !post.repostedBy);
  const index = new Map();
  for (const post of list) {
    index.set(String(post.id), post);
    for (const alias of post.aliasIds || []) index.set(String(alias), post);
  }
  const parent = new Map(list.map((post) => [String(post.id), String(post.id)]));
  const find = (id) => {
    let current = String(id);
    while (parent.get(current) !== current) {
      parent.set(current, parent.get(parent.get(current)));
      current = parent.get(current);
    }
    return current;
  };
  const union = (a, b) => {
    const left = find(a);
    const right = find(b);
    if (left !== right) parent.set(right, left);
  };

  for (const post of list) {
    const target = post.replyToStatusId ? String(post.replyToStatusId) : "";
    const earlier = lookupPost(index, target);
    if (earlier && String(earlier.id) !== String(post.id)) union(post.id, earlier.id);
  }

  const byModule = new Map();
  for (const post of list) {
    if (!post.conversationModuleId) continue;
    const key = String(post.conversationModuleId);
    const group = byModule.get(key) || [];
    group.push(post);
    byModule.set(key, group);
  }
  for (const group of byModule.values()) {
    for (let i = 1; i < group.length; i += 1) union(group[0].id, group[i].id);
  }

  const byAuthor = new Map();
  for (const post of list) {
    const key = authorKey(post);
    if (!key) continue;
    const bucket = byAuthor.get(key) || [];
    bucket.push(post);
    byAuthor.set(key, bucket);
  }
  for (const bucket of byAuthor.values()) {
    const ownIds = new Set();
    for (const post of bucket) {
      ownIds.add(String(post.id));
      for (const alias of post.aliasIds || []) ownIds.add(String(alias));
    }
    const byConversation = new Map();
    for (const post of bucket) {
      if (!post.conversationId || !isSelfConversationPart(post, ownIds)) continue;
      const key = String(post.conversationId);
      const group = byConversation.get(key) || [];
      group.push(post);
      byConversation.set(key, group);
    }
    for (const group of byConversation.values()) {
      for (let i = 1; i < group.length; i += 1) union(group[0].id, group[i].id);
    }
  }

  const clusters = new Map();
  for (const post of list) {
    const root = find(post.id);
    const cluster = clusters.get(root) || [];
    cluster.push(post);
    clusters.set(root, cluster);
  }
  const groups = [];
  for (const cluster of clusters.values()) {
    if (cluster.length < 2) continue;
    const ordered = orderChain(cluster, index);
    const keys = new Set(ordered.map((post) => authorKey(post)));
    const kind = keys.size === 1 ? "thread" : "conversation";
    const ranks = ordered.map((post) => post.feedRank).filter((rank) => Number.isFinite(rank));
    groups.push({
      kind,
      posts: ordered,
      feedRank: ranks.length ? Math.max(...ranks) : null,
    });
  }
  groups.sort((a, b) => byCreated(a.posts[0], b.posts[0]));
  return groups;
}

/**
 * Chains of 2+ original posts by one author. Plain reposts stay out.
 * A link is either a loaded in-reply-to id, or the same conversation when
 * an intermediate self-reply was not in this timeframe.
 */
export function findSelfThreads(posts) {
  return findReplyGroups(posts)
    .filter((group) => group.kind === "thread")
    .map((group) => ({ posts: group.posts }));
}

/**
 * Quote groups and self-threads for one timeframe.
 * A post that belongs to a self-thread stays in that thread, including when
 * it quotes something else. Other people's quote-posts of a thread root still
 * fold together, and the root is not also drawn as its own card.
 */
export function assembleTimeline(posts, { threading = true, combineQuotes = true } = {}) {
  const stamped = (posts || []).map((post, index) =>
    post && !Number.isFinite(post.feedRank) ? { ...post, feedRank: index } : post,
  );
  const groups = threading === false ? [] : findReplyGroups(stamped);
  const holdBackIds = new Set(groups.flatMap((group) => group.posts.map((post) => String(post.id))));
  const quoteItems = groupQuotePosts(stamped, { holdBackIds, combine: combineQuotes !== false });
  const threadItems = groups.map((group) => ({
    type: "threadGroup",
    kind: group.kind,
    id: `${group.kind}:${group.posts[0].id}`,
    feedRank: group.feedRank,
    posts: group.posts.map((post) => ({ ...post })),
  }));
  return [...quoteItems, ...threadItems];
}
