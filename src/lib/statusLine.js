/** Plain-text count of quotes folded into groups. Empty when nothing was combined. */
export function combinedQuotesLabel(items) {
  const groups = (items || []).filter(
    (item) => item?.type === "quoteGroup" && (item.comments?.length || 0) >= 2,
  );
  if (groups.length === 0) return "";
  const quotes = groups.reduce((sum, group) => sum + group.comments.length, 0);
  const quoteWord = quotes === 1 ? "quote" : "quotes";
  const groupWord = groups.length === 1 ? "group" : "groups";
  return `Combined ${quotes} ${quoteWord} into ${groups.length} ${groupWord}`;
}

function countWord(count, singular, plural) {
  return `${count} ${count === 1 ? singular : plural}`;
}

/** Plain-text count of posts folded into threads and cross-author conversations. */
export function groupedThreadsLabel(items) {
  const groups = (items || []).filter(
    (item) => item?.type === "threadGroup" && (item.posts?.length || 0) >= 2,
  );
  if (groups.length === 0) return "";
  const threads = groups.filter((group) => group.kind !== "conversation");
  const conversations = groups.filter((group) => group.kind === "conversation");
  const posts = groups.reduce((sum, group) => sum + group.posts.length, 0);
  const parts = [];
  if (threads.length) parts.push(countWord(threads.length, "thread", "threads"));
  if (conversations.length) parts.push(countWord(conversations.length, "conversation", "conversations"));
  return `Grouped ${countWord(posts, "post", "posts")} into ${parts.join(" and ")}`;
}
