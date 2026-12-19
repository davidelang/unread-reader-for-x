/**
 * Read-only live X compatibility self-test for the unpacked-only Testing panel.
 *
 * Every function here only reads: it never writes IndexedDB, sessionStorage,
 * chrome.storage, or reader state, and never sends a request to X.
 *
 * The report lists only failing checks. When a check fails it carries the
 * source data (raw GraphQL entries, DOM snippets, storage errors) needed to
 * reproduce the problem in a unit test. Cookies, authorization, bearer, CSRF
 * and guest tokens are removed from that source data.
 */

import { normalizeRawTweet, unwrapTweetResult } from "./normalize.js";
import { timelineEntriesFromPayload } from "./parseTimeline.js";

export const RAW_BUFFER_LIMIT = 6;
const MAX_SOURCE_CHARS = 60000;
const MAX_STRING_CHARS = 4000;

const SECRET_KEY = /cookie|authorization|csrf|bearer|guest.?token|auth.?token|access.?token|refresh.?token|x-client-transaction-id/i;

/** Deep copy with secret keys and token-looking strings removed. */
export function redactSource(value, depth = 0) {
  if (value == null) return value;
  if (typeof value === "string") {
    let text = value.replace(/Bearer\s+[A-Za-z0-9%._~+/=-]+/gi, "Bearer [redacted]");
    text = text.replace(/\b(ct0|auth_token)=([^;&\s"']+)/gi, "$1=[redacted]");
    if (text.length > MAX_STRING_CHARS) {
      text = text.slice(0, MAX_STRING_CHARS) + "…[truncated " + (text.length - MAX_STRING_CHARS) + " chars]";
    }
    return text;
  }
  if (typeof value !== "object") return value;
  if (depth > 40) return "[max depth]";
  if (Array.isArray(value)) return value.map((item) => redactSource(item, depth + 1));
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    out[key] = SECRET_KEY.test(key) ? "[redacted]" : redactSource(item, depth + 1);
  }
  return out;
}

/** Redact and bound a source snippet; if huge, keep it as truncated JSON text. */
export function boundSource(value) {
  const redacted = redactSource(value);
  let text;
  try {
    text = JSON.stringify(redacted);
  } catch {
    return { unserializable: true };
  }
  if (text && text.length > MAX_SOURCE_CHARS) {
    return { truncated: true, chars: text.length, json: text.slice(0, MAX_SOURCE_CHARS) };
  }
  return redacted;
}

/** Ring buffer of recent raw timeline payloads the reader fetched. */
export function createRawBuffer(limit = RAW_BUFFER_LIMIT) {
  const items = [];
  return {
    push(operationName, payload) {
      if (!payload || typeof payload !== "object") return;
      items.push({ operationName: String(operationName || ""), at: new Date().toISOString(), payload });
      while (items.length > limit) items.shift();
    },
    list() {
      return items.slice();
    },
    get size() {
      return items.length;
    },
  };
}

function entryIdPrefix(entry) {
  const id = String(entry?.entryId || "");
  return id.replace(/-?\d.*$/, "") || id || "(no entryId)";
}

const KNOWN_ENTRY_PREFIX =
  /^(tweet|home-conversation|conversationthread|cursor|promoted|who-to-follow|who_to_follow|messageprompt|label|module|profile-conversation|tombstone)/i;

function tweetResultOf(itemContent) {
  return itemContent?.tweet_results?.result || itemContent?.tweetResult?.result || null;
}

function rawResultsInEntry(entry) {
  const content = entry?.content || {};
  const out = [];
  const direct = tweetResultOf(content.itemContent);
  if (direct) out.push(direct);
  for (const item of Array.isArray(content.items) ? content.items : []) {
    const inner = item?.item || item;
    const result = tweetResultOf(inner?.itemContent);
    if (result) out.push(result);
  }
  return out;
}

function isPromotedEntry(entry) {
  const id = String(entry?.entryId || "");
  const content = entry?.content || {};
  return (
    /promoted|who-to-follow|who_to_follow/i.test(id) ||
    Boolean(content.promotedMetadata || content.itemContent?.promotedMetadata)
  );
}

function noteTextOf(tweet) {
  const note = tweet?.note_tweet?.note_tweet_results?.result;
  return note?.text || note?.note_tweet?.text || "";
}

function check(id, name, status, detail, extra = {}) {
  return { id, name, status, detail, ...extra };
}

function errorInfo(error) {
  return {
    name: error?.name || (error instanceof Error ? "Error" : typeof error),
    message: error?.message ? String(error.message) : String(error ?? ""),
  };
}

function domSource({ doc, pathname, domView, view }) {
  const list = doc?.querySelector?.('[role="tablist"]');
  const header = doc?.querySelector?.("[data-testid='primaryColumn'] > div > div");
  const tabs = [...(doc?.querySelectorAll?.('[role="tab"]') || [])].map((tab) => ({
    text: String(tab.textContent || "").replace(/\s+/g, " ").trim().slice(0, 80),
    ariaSelected: tab.getAttribute("aria-selected"),
    outerHTML: String(tab.outerHTML || "").slice(0, 2000),
  }));
  return boundSource({
    pathname: String(pathname || ""),
    tabs,
    tablistHtml: list ? String(list.outerHTML).slice(0, 8000) : null,
    headerHtml: header ? String(header.outerHTML).slice(0, 8000) : null,
    detected: { tab: domView?.tab ?? null, sort: domView?.sort ?? null, readerView: view ?? null },
  });
}

/** 1. Page & DOM detection. */
export function checkPageDom(input = {}) {
  const { doc, home, domView } = input;
  const name = "Page & DOM detection";
  if (!home) {
    return check("page-dom", name, "fail", "Not on x.com/home, so the home tab bar is not available.", {
      source: domSource(input),
    });
  }
  const tabs = [...(doc?.querySelectorAll?.('[role="tab"]') || [])];
  if (tabs.length === 0) {
    return check("page-dom", name, "fail", 'No [role="tab"] elements found on x.com/home; X may have changed its tab bar markup.', {
      source: domSource(input),
    });
  }
  const labels = tabs.map((tab) => String(tab.textContent || "").toLowerCase());
  const missing = ["for you", "following"].filter((label) => !labels.some((text) => text.includes(label)));
  if (missing.length) {
    return check("page-dom", name, "fail", "Tab(s) not found by label: " + missing.join(", ") + ".", { source: domSource(input) });
  }
  if (!domView?.tab) {
    return check("page-dom", name, "fail", "Tabs exist but none is marked aria-selected, so the active tab could not be detected.", {
      source: domSource(input),
    });
  }
  return check("page-dom", name, "pass", "Home tabs found.");
}

/** 2. GraphQL capture hook. */
export function checkGraphqlHook({ bridgeConnected, capturedOperations = [], signatures = {}, rawResponses = 0 } = {}) {
  const name = "GraphQL capture hook";
  const ops = [...capturedOperations];
  const timelineCaptured = ops.some((op) => /timeline/i.test(op));
  const known = Object.keys(signatures || {});
  const source = () =>
    boundSource({
      bridgeConnected: Boolean(bridgeConnected),
      capturedThisSession: ops,
      storedSignatureOperations: known,
      rawResponsesBuffered: rawResponses,
    });
  if (!bridgeConnected) {
    return check("graphql-hook", name, "fail", "The page hook (bridge.js) did not answer; timeline requests cannot be captured.", {
      source: source(),
    });
  }
  if (!timelineCaptured && known.length === 0) {
    return check("graphql-hook", name, "warn", "No timeline request captured yet. Scroll the home timeline or click Pull unread, then re-run.", {
      source: source(),
    });
  }
  return check("graphql-hook", name, "pass", "Hook connected.");
}

/** 3. Parsed feed & schema health, using loaded posts and the raw payload ring buffer. */
export function inspectFeedSchema({ posts = [], rawBuffer = [] } = {}) {
  const counts = {
    posts: posts.length,
    plainReposts: 0,
    quotePosts: 0,
    noteTweetLongPosts: 0,
    linkSummaryCards: 0,
    mediaItems: 0,
    replies: 0,
  };
  const anomalies = [];
  for (const post of posts) {
    if (post?.repostedBy) counts.plainReposts += 1;
    if (post?.kind === "quote") counts.quotePosts += 1;
    if (post?.replyToStatusId) counts.replies += 1;
    counts.mediaItems += Array.isArray(post?.media) ? post.media.length : 0;
    const links = Array.isArray(post?.links) ? post.links : [];
    counts.linkSummaryCards += links.filter((link) => link?.kind === "card").length;
    const missing = [];
    if (!post?.id) missing.push("id");
    if (!post?.author || typeof post.author !== "object") missing.push("author");
    else if (!post.author.screenName) missing.push("author.screenName");
    if (typeof post?.text !== "string") missing.push("text");
    if (missing.length) anomalies.push({ problem: "parsed post missing " + missing.join(", "), post: boundSource(post) });
    if (typeof post?.text === "string" && /https?:\/\/t\.co\/\w+/.test(post.text)) {
      anomalies.push({ problem: "unexpanded t.co link left in parsed text", post: boundSource(post) });
    }
  }

  const entryTypes = {};
  let rawEntries = 0;
  let rawTweets = 0;
  const unexpected = new Map();
  for (const record of rawBuffer) {
    const entries = timelineEntriesFromPayload(record.payload);
    for (const entry of entries) {
      rawEntries += 1;
      const prefix = entryIdPrefix(entry);
      entryTypes[prefix] = (entryTypes[prefix] || 0) + 1;
      const results = rawResultsInEntry(entry);
      if (!KNOWN_ENTRY_PREFIX.test(String(entry?.entryId || "")) && results.length === 0) {
        if (!unexpected.has(prefix)) unexpected.set(prefix, entry);
      }
      if (isPromotedEntry(entry)) continue;
      for (const raw of results) {
        rawTweets += 1;
        const tweet = unwrapTweetResult(raw);
        if (noteTextOf(tweet)) counts.noteTweetLongPosts += 1;
        const typename = tweet?.__typename;
        if (typename === "TweetTombstone" || typename === "TweetUnavailable") continue;
        const normalized = normalizeRawTweet(raw);
        if (!normalized) {
          anomalies.push({
            problem: "timeline entry holds a tweet the parser dropped",
            operationName: record.operationName,
            entryId: entry?.entryId || null,
            entry: boundSource(entry),
          });
          continue;
        }
        if (!normalized.author?.screenName) {
          anomalies.push({
            problem: "raw tweet parsed without an author handle (user shape may have changed)",
            operationName: record.operationName,
            entryId: entry?.entryId || null,
            entry: boundSource(entry),
          });
        }
        if (tweet?.card && !(normalized.links || []).some((link) => link?.kind === "card")) {
          const cardName = String(tweet.card?.legacy?.name || tweet.card?.name || "");
          if (/summary/i.test(cardName)) {
            anomalies.push({
              problem: "raw tweet has a link card (" + cardName + ") but no card summary was parsed",
              operationName: record.operationName,
              entryId: entry?.entryId || null,
              card: boundSource(tweet.card),
              entry: boundSource(entry),
            });
          }
        }
        const note = noteTextOf(tweet);
        if (note && typeof normalized.text === "string" && !normalized.text.includes(note.slice(0, 30))) {
          anomalies.push({
            problem: "note_tweet long post text was not used",
            operationName: record.operationName,
            entryId: entry?.entryId || null,
            entry: boundSource(entry),
          });
        }
      }
      const item = entry?.content?.itemContent;
      if (!isPromotedEntry(entry) && item && "tweet_results" in item && !item.tweet_results?.result) {
        anomalies.push({ problem: "tweet_results without a result", entryId: entry?.entryId || null, entry: boundSource(entry) });
      }
    }
  }
  for (const [prefix, entry] of unexpected) {
    anomalies.push({ problem: "unexpected timeline entry type: " + prefix, entry: boundSource(entry) });
  }
  return { counts, rawEntries, rawTweets, entryTypes, anomalies };
}

export function checkFeedSchema(input = {}) {
  const name = "Parsed feed & schema health";
  const result = inspectFeedSchema(input);
  const summary = {
    ...result.counts,
    rawEntries: result.rawEntries,
    rawTweets: result.rawTweets,
    entryTypes: result.entryTypes,
  };
  if (result.anomalies.length) {
    return check("feed-schema", name, "fail", result.anomalies.length + " anomaly(ies) in parsed posts or raw timeline entries.", {
      counts: summary,
      source: result.anomalies.slice(0, 10),
    });
  }
  if (result.counts.posts === 0 && result.rawEntries === 0) {
    return check("feed-schema", name, "warn", "No posts loaded yet. Click Pull unread, then re-run.", { counts: summary });
  }
  return check("feed-schema", name, "pass", "Parsed posts look healthy.", { counts: summary });
}

/** 4. Storage & session health, strictly read-only. */
export async function checkStorage({
  store,
  memoryFallback = false,
  indexedDB: factory,
  sessionStorage: session,
  dbName = "unread-reader-for-x",
} = {}) {
  const name = "Storage & session health";
  const info = {
    dbName,
    objectStores: ["seen", "meta"],
    seenCount: null,
    legacyMigration: null,
    sessionKey: "xfr-session",
    sessionReadable: false,
    sessionHasState: false,
  };
  const fail = (detail, error) =>
    check("storage", name, "fail", detail, {
      source: boundSource({ ...info, error: error ? errorInfo(error) : null }),
    });
  if (memoryFallback || !store) {
    return fail("IndexedDB could not be opened; the reader is using in-memory seen storage.");
  }
  try {
    if (factory && typeof factory.databases === "function") {
      const list = await factory.databases();
      const found = (list || []).find((db) => db && db.name === dbName);
      info.databaseListed = Boolean(found);
      if (found && found.version != null) info.databaseVersion = found.version;
    }
    const seen = await store.allSeen();
    info.seenCount = Array.isArray(seen) ? seen.length : 0;
    const flag = await store.getMeta("legacySeenMigratedFrom");
    info.legacyMigration = flag ? { done: true, copied: flag.copied ?? null } : { done: false };
  } catch (error) {
    return fail("Reading seen posts from IndexedDB failed.", error);
  }
  if (!session) return fail("sessionStorage is not available in this tab.");
  try {
    const saved = session.getItem("xfr-session");
    info.sessionReadable = true;
    info.sessionHasState = saved != null;
    if (saved != null) {
      try {
        JSON.parse(saved);
      } catch (error) {
        return fail("The saved xfr-session value is not valid JSON.", error);
      }
    }
    if (typeof session.setItem !== "function" || typeof session.removeItem !== "function") {
      return fail("sessionStorage cannot be written in this tab.");
    }
  } catch (error) {
    return fail("Reading sessionStorage failed.", error);
  }
  return check("storage", name, "pass", "Storage readable.", { counts: info });
}

/** Build the failure-only report from check results. */
export function buildSelfTestReport(checks, { version = "", now = new Date() } = {}) {
  const list = Array.isArray(checks) ? checks : [];
  const failures = list
    .filter((item) => item && item.status === "fail")
    .map((item) => {
      const out = { id: item.id, name: item.name, status: "fail", detail: item.detail };
      if (item.counts) out.counts = item.counts;
      if (item.source !== undefined) out.source = item.source;
      return out;
    });
  const warnings = list.filter((item) => item && item.status === "warn").length;
  const report = {
    report: "Unread Reader for X live compatibility self-test",
    version,
    generatedAt: now.toISOString(),
    checksRun: list.length,
    failureCount: failures.length,
    warningCount: warnings,
    summary:
      failures.length === 0
        ? "All " + list.length + " checks passed" + (warnings ? " (" + warnings + " not conclusive yet)" : "")
        : failures.length + " of " + list.length + " checks failed",
    failures,
  };
  if (failures.length) {
    report.personalInformationNotice = "This report probably contains personal information from the live X timeline or page.";
  }
  return report;
}

export function formatSelfTestReport(report) {
  return JSON.stringify(report, null, 2);
}

/** Run all checks. Read-only. */
export async function runSelfTest(input = {}) {
  const checks = [];
  checks.push(checkPageDom(input.page || {}));
  checks.push(checkGraphqlHook(input.hook || {}));
  checks.push(checkFeedSchema(input.feed || {}));
  checks.push(await checkStorage(input.storage || {}));
  return buildSelfTestReport(checks, { version: input.version, now: input.now });
}
