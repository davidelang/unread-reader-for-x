/**
 * Per-tab reader session, kept in sessionStorage.
 *
 * sessionStorage belongs to one browser tab (and survives reloads and
 * discard/restore of that tab), so every x.com tab keeps its own reader mode,
 * loaded posts, cursor, and scroll position. Nothing here touches
 * chrome.storage, which is shared by all tabs.
 */

export const SESSION_OPEN_KEY = "xfr-open";
export const SESSION_STATE_KEY = "xfr-session";
export const SESSION_VERSION = 1;

const VIEWS = new Set(["for-you", "following-relevant", "following-recent"]);
const ORDERS = new Set(["ranked", "oldest", "newest"]);

function finiteOrNull(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function plainObject(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function toArray(value) {
  if (value instanceof Set) return [...value];
  return Array.isArray(value) ? value : null;
}

/** Snapshot of the reader's tab-local state. `postsIncluded` is false in the slim form. */
export function snapshotSession(state, { scrollTop = null, slim = false } = {}) {
  const snapshot = {
    v: SESSION_VERSION,
    view: VIEWS.has(state?.view) ? state.view : "following-recent",
    rankedOrder: ORDERS.has(state?.rankedOrder) ? state.rankedOrder : "ranked",
    floor: finiteOrNull(state?.floor),
    until: finiteOrNull(state?.until),
    batchId: state?.batchId == null ? null : String(state.batchId),
    bottomCursor: typeof state?.bottomCursor === "string" ? state.bottomCursor : null,
    caughtUp: Boolean(state?.caughtUp),
    droppedCount: Number.isFinite(state?.droppedCount) ? state.droppedCount : 0,
    statusText: typeof state?.statusText === "string" ? state.statusText : "",
    scrollTop: finiteOrNull(scrollTop),
    savedAt: Date.now(),
    postsIncluded: !slim,
  };
  if (!slim) {
    snapshot.posts = Array.isArray(state?.posts) ? state.posts : [];
    // Every post loaded for this batch, including ones filtering hid, so the
    // filtering toggle can bring them back after a reload.
    snapshot.loadedPosts =
      Array.isArray(state?.loadedPosts) && state.loadedPosts.length ? state.loadedPosts : snapshot.posts;
    snapshot.sessionPriorSeenIds = toArray(state?.sessionPriorSeenIds);
    snapshot.expandedQuotes = plainObject(state?.expandedQuotes);
    snapshot.expandedMedia = plainObject(state?.expandedMedia);
  }
  return snapshot;
}

function isQuotaError(error) {
  if (!error) return false;
  const name = String(error.name || "");
  return (
    name === "QuotaExceededError" ||
    name === "NS_ERROR_DOM_QUOTA_REACHED" ||
    error.code === 22 ||
    error.code === 1014
  );
}

function trySet(storage, key, value) {
  try {
    storage.setItem(key, value);
    return { ok: true };
  } catch (error) {
    return { ok: false, quota: isQuotaError(error) };
  }
}

/**
 * Save the session. Never throws. When the full payload does not fit, the
 * previous (larger) copy is removed first and a slim copy without posts is
 * saved, so at least the mode, cursor, and window survive.
 * Returns "full", "slim", or "none".
 */
export function saveSession(storage, state, options = {}) {
  if (!storage) return "none";
  let full;
  try {
    full = JSON.stringify(snapshotSession(state, options));
  } catch {
    full = null;
  }
  if (full != null) {
    const result = trySet(storage, SESSION_STATE_KEY, full);
    if (result.ok) return "full";
  }
  try {
    storage.removeItem(SESSION_STATE_KEY);
  } catch {
    /* ignore */
  }
  try {
    const slim = JSON.stringify(snapshotSession(state, { ...options, slim: true }));
    if (trySet(storage, SESSION_STATE_KEY, slim).ok) return "slim";
  } catch {
    /* ignore */
  }
  return "none";
}

/** Parsed saved session, or null when missing or unreadable. Never throws. */
export function loadSession(storage) {
  if (!storage) return null;
  let raw;
  try {
    raw = storage.getItem(SESSION_STATE_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || !VIEWS.has(parsed.view)) return null;
  return {
    view: parsed.view,
    rankedOrder: ORDERS.has(parsed.rankedOrder) ? parsed.rankedOrder : "ranked",
    floor: finiteOrNull(parsed.floor),
    until: finiteOrNull(parsed.until),
    batchId: parsed.batchId == null ? null : String(parsed.batchId),
    bottomCursor: typeof parsed.bottomCursor === "string" ? parsed.bottomCursor : null,
    caughtUp: Boolean(parsed.caughtUp),
    droppedCount: Number.isFinite(parsed.droppedCount) ? parsed.droppedCount : 0,
    statusText: typeof parsed.statusText === "string" ? parsed.statusText : "",
    scrollTop: finiteOrNull(parsed.scrollTop),
    postsIncluded: parsed.postsIncluded !== false && Array.isArray(parsed.posts),
    posts: Array.isArray(parsed.posts) ? parsed.posts.filter((post) => post && post.id != null) : [],
    loadedPosts: Array.isArray(parsed.loadedPosts)
      ? parsed.loadedPosts.filter((post) => post && post.id != null)
      : null,
    sessionPriorSeenIds: Array.isArray(parsed.sessionPriorSeenIds)
      ? new Set(parsed.sessionPriorSeenIds.map(String))
      : null,
    expandedQuotes: plainObject(parsed.expandedQuotes),
    expandedMedia: plainObject(parsed.expandedMedia),
  };
}

export function clearSession(storage) {
  if (!storage) return;
  try {
    storage.removeItem(SESSION_STATE_KEY);
  } catch {
    /* ignore */
  }
}

export function sessionStorageOrNull() {
  try {
    return globalThis.sessionStorage || null;
  } catch {
    return null;
  }
}
