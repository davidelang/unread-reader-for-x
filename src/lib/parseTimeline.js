import { normalizeRawTweet } from "./normalize.js";

const INSTRUCTION_PATHS = [
  ["data", "home", "home_timeline_urt", "instructions"],
  ["data", "home", "home_timeline", "instructions"],
  ["data", "home_timeline_urt", "instructions"],
];

function getPath(root, path) {
  let current = root;
  for (const key of path) {
    if (!current || typeof current !== "object") return undefined;
    current = current[key];
  }
  return current;
}

function walk(node, visit) {
  if (!node || typeof node !== "object") return;
  visit(node);
  if (Array.isArray(node)) {
    for (const item of node) walk(item, visit);
    return;
  }
  for (const value of Object.values(node)) walk(value, visit);
}

export function extractInstructions(payload) {
  for (const path of INSTRUCTION_PATHS) {
    const value = getPath(payload, path);
    if (Array.isArray(value)) return value;
  }
  let found = null;
  walk(payload, (node) => {
    if (found || !Array.isArray(node) || node.length === 0) return;
    const looksLikeInstructions = node.every(
      (entry) => entry && typeof entry.type === "string" && entry.type.startsWith("Timeline"),
    );
    if (looksLikeInstructions) found = node;
  });
  return found || [];
}

function isPromoted(entry) {
  const entryId = String(entry?.entryId || "");
  if (/promoted/i.test(entryId)) return true;
  if (/who-to-follow|who_to_follow|whoToFollow/i.test(entryId)) return true;
  const content = entry?.content || {};
  if (content.promotedMetadata || content.itemContent?.promotedMetadata) return true;
  const display = `${content.displayType || ""} ${content.itemContent?.displayType || ""}`;
  if (/promoted|who-to-follow|whoToFollow/i.test(display)) return true;
  return false;
}

function conversationModuleId(entry) {
  const entryId = String(entry?.entryId || "");
  if (/home-conversation/i.test(entryId)) return entryId;
  return null;
}

function readCursor(entry) {
  const content = entry?.content;
  if (!content || typeof content !== "object") return null;
  if (content.entryType === "TimelineTimelineCursor" || content.cursorType) {
    return { type: content.cursorType || null, value: content.value || null };
  }
  return null;
}

function tweetResultsFromItem(itemContent) {
  if (!itemContent || itemContent.promotedMetadata) return [];
  const result = itemContent.tweet_results?.result || itemContent.tweetResult?.result;
  return result ? [result] : [];
}

function tweetResultsFromEntry(entry) {
  if (!entry || isPromoted(entry)) return [];
  const content = entry.content || {};
  const results = [...tweetResultsFromItem(content.itemContent)];
  const items = Array.isArray(content.items) ? content.items : [];
  for (const item of items) {
    const inner = item?.item || item;
    if (!inner || inner.promotedMetadata || inner.itemContent?.promotedMetadata) continue;
    results.push(...tweetResultsFromItem(inner.itemContent));
  }
  return results;
}

/** Raw timeline entries from one GraphQL payload, including ads and modules. */
export function timelineEntriesFromPayload(payload) {
  const entries = [];
  for (const instruction of extractInstructions(payload)) {
    if (!instruction || typeof instruction !== "object") continue;
    if (Array.isArray(instruction.entries)) entries.push(...instruction.entries);
    if (instruction.entry) entries.push(instruction.entry);
  }
  return entries;
}

/** Parse a HomeLatestTimeline payload into normalized posts plus the bottom cursor. */
export function parseTimelinePayload(payload) {
  const instructions = extractInstructions(payload);
  const tweets = [];
  let bottomCursor = null;
  let terminated = false;
  for (const instruction of instructions) {
    if (!instruction || typeof instruction !== "object") continue;
    if (instruction.type === "TimelineTerminateTimeline") terminated = true;
    const entries = [];
    if (Array.isArray(instruction.entries)) entries.push(...instruction.entries);
    if (instruction.entry) entries.push(instruction.entry);
    for (const entry of entries) {
      const cursor = readCursor(entry);
      if (cursor?.type === "Bottom" && cursor.value) bottomCursor = cursor.value;
      if (isPromoted(entry)) continue;
      const moduleId = conversationModuleId(entry);
      for (const raw of tweetResultsFromEntry(entry)) {
        const post = normalizeRawTweet(raw);
        if (!post) continue;
        if (moduleId) post.conversationModuleId = moduleId;
        tweets.push(post);
      }
    }
  }
  if (terminated) bottomCursor = null;
  return { tweets, bottomCursor, terminated };
}
