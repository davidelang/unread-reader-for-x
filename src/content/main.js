import { replyFailureNote, updateItemsLiked, updateLiked, validateReply } from "../lib/actions.js";
import { collectPlusBatch, collectTimeline, DEFAULT_PAGE_COUNT } from "../lib/paging.js";
import {
  buildAuthHeaders,
  buildLikeRequest,
  buildTimelineRequest,
  formatAttemptFailure,
  interpretGraphqlResponse,
  routeReplyRequest,
} from "../lib/requests.js";
import { isHomePath, normalizeSettings, parseExtraHours } from "../lib/settings.js";
import {
  describeSignatures,
  extractFeatureFlags,
  extractOperationsFromBundle,
  extractScriptUrls,
  FALLBACK_FEATURES,
  fallbackSignature,
  mergeCapture,
  overlayKnownFeatures,
  parseCapturedRequest,
  readCookie,
  resolveAuthorization,
  runWithSignatures,
  signatureCandidates,
  TRACKED_OPERATIONS,
} from "../lib/signatures.js";
import { sortItems } from "../lib/sortItems.js";
import { formatClock } from "../lib/time.js";
import { extendLoadedTimeline, transformTimeline } from "../lib/transform.js";
import { priorSeenIdSet } from "../lib/retention.js";
import { parseSinceDate, sessionAfterOlder, sessionAfterPull, sessionAfterSince } from "../lib/watermark.js";
import {
  inspectHomeDom,
  isRankedView,
  nextRankedOrder,
  resolveHomeView,
  viewFromRequest,
  VIEW_FOLLOWING_RELEVANT,
  VIEW_FOR_YOU,
} from "../lib/views.js";
import {
  clearSession,
  loadSession,
  saveSession,
  sessionStorageOrNull,
} from "../lib/sessionState.js";
import { pruneStore } from "../storage/applyRetention.js";
import { createIdbStore, openReaderDb } from "../storage/idb.js";
import { createMemoryStore } from "../storage/memoryStore.js";
import { buildDiagnosticsReport } from "../lib/diagnostics.js";
import { buildTopicMetadataReport, sanitizeFilterRequest } from "../lib/topicMetadata.js";
import { timelineEntriesFromPayload } from "../lib/parseTimeline.js";
import { isEditableTarget, nextFeedScroll } from "../lib/feedKeys.js";
import { captureScrollAnchor, restoreScrollAnchor } from "../lib/scrollAnchor.js";
import { READER_VERSION } from "../lib/version.js";
import { isUnpackedBuild } from "../lib/buildChannel.js";
import { createRawBuffer, formatSelfTestReport, runSelfTest } from "../lib/selfTest.js";
import { patchLikeButtons, patchQuietChrome, quietChromeKey, renderReader, updateReplyCounter } from "./render.js";
import { disposeReaderVideos, removeOrphanedSpeedControllers } from "./videoCleanup.js";

const state = {
  open: false,
  restoring: false,
  home: false,
  settings: normalizeSettings({}),
  signatures: {},
  bundleIds: {},
  featureOverlay: null,
  auth: {},
  watermark: null,
  floor: null,
  until: null,
  batchId: null,
  sessionPriorSeenIds: null,
  posts: [],
  // Every post loaded for the current batch, including posts that filtering
  // hid, so turning filtering off can show them again.
  loadedPosts: [],
  items: [],
  droppedCount: 0,
  loading: false,
  statusText: "",
  errorText: "",
  storageWarning: "",
  expandedQuotes: {},
  expandedMedia: {},
  replyingId: null,
  drafts: {},
  replyNotes: {},
  focusReply: false,
  focusSidebar: null,
  advancedOpen: false,
  caughtUp: false,
  view: "following-recent",
  rankedOrder: "ranked",
  bottomCursor: null,
  viewCaptures: {},
  lastCaptureView: null,
  topicEntries: [],
  filterRequests: [],
  pendingLikes: new Set(),
  store: null,
  // Unpacked-only Testing panel (read-only self-test).
  testingOpen: false,
  testingRunning: false,
  testingReport: null,
  testingNote: "",
  bridgeConnected: false,
  capturedOperations: [],
};

const handlers = {
  onClose: () => closeReader(),
  onPull: () => void pull(),
  onToggleSort: () => void toggleSort(),
  onSetAdvanced: (key, enabled) => void setAdvancedOption(key, enabled),
  onAdvancedToggle: (open) => {
    state.advancedOpen = Boolean(open);
  },
  onOpenAdvanced: () => void openSidebarSection("advanced"),
  onToggleSidebar: () => void toggleSidebar(),
  onOpenLoadOlder: () => void openSidebarSection("hours"),
  onOpenConnection: () => void openSidebarSection("connection"),
  onOpenAbout: () => void openSidebarSection("about"),
  onRetention: (days) => void setRetention(days),
  onInitialWindow: (hours) => void setInitialWindow(hours),
  onLoadOlder: (hours) => void loadOlder(hours),
  onLoadSince: (value) => void loadSince(value),
  onLoadMore: () => void loadMore(),
  onLike: (id) => void like(id),
  onCopyDiagnostics: () => void copyDiagnostics(),
  onCopyTopicMetadata: () => void copyTopicMetadata(),
  onReply: (id, text) => void reply(id, text),
  onToggleQuote: (id) => {
    state.expandedQuotes = { ...state.expandedQuotes, [id]: !state.expandedQuotes[id] };
    render("expand-quote");
  },
  onToggleMedia: (key) => {
    state.expandedMedia = { ...state.expandedMedia, [key]: !state.expandedMedia[key] };
    render("expand-image");
  },
  onStartReply: (id) => {
    state.replyingId = id;
    state.focusReply = true;
    render("reply");
  },
  onCancelReply: () => {
    state.replyingId = null;
    render("reply");
  },
  onDraft: (id, text) => {
    state.drafts = { ...state.drafts, [id]: text };
    updateReplyCounter(document.getElementById("xfr-root"), id, text);
  },
  onScan: () => void scanAndReport(),
  onOpenTesting: () => void openTesting(),
  onRerunTesting: () => void runTesting(),
  onCloseTesting: () => closeTesting(),
  onCopyTestingReport: () => void copyTestingReport(),
  onDownloadTestingReport: () => downloadTestingReport(),
  onResetWatermark: () => void resetWatermark(),
  onClearSignatures: () => void clearSignatures(),
};

export function start() {
  if (globalThis.__xfrStarted) return;
  globalThis.__xfrStarted = true;
  window.addEventListener("message", onPageMessage);
  document.addEventListener("keydown", onKeydown);
  document.addEventListener("click", onReaderClick);
  document.addEventListener("visibilitychange", handleVisibilityChange);
  window.addEventListener("blur", handleWindowBlur);
  window.addEventListener("focus", handleWindowFocus);
  window.addEventListener("pagehide", handlePageHide);
  const boot = () => {
    void init();
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
}

async function init() {
  const stored = await localGet(["xfr-settings", "xfr-meta", "xfr-signatures", "xfr-auth", "xfr-bundle"]);
  state.settings = normalizeSettings(stored["xfr-settings"]);
  const watermark = stored["xfr-meta"]?.watermark;
  state.watermark = Number.isFinite(watermark) ? watermark : null;
  state.signatures = stored["xfr-signatures"] || {};
  state.auth = stored["xfr-auth"] || {};
  state.bundleIds = stored["xfr-bundle"]?.ids || {};
  state.featureOverlay = stored["xfr-bundle"]?.features || null;
  refreshCsrf();
  try {
    state.store = createIdbStore(await openReaderDb());
  } catch {
    state.store = createMemoryStore();
    state.storageWarning = "Seen posts could not be saved in IndexedDB. Deduping lasts until you reload.";
  }
  try {
    await pruneStore(state.store, Date.now(), state.settings.retentionDays);
  } catch {
    /* a failed prune should not block the reader */
  }
  syncPath();
  let wasOpen = false;
  try {
    wasOpen = sessionStorage.getItem("xfr-open") === "1";
  } catch {
    /* private mode can refuse session storage */
  }
  if (state.home && wasOpen) await openReader({ restore: true });
  window.setInterval(syncPath, 1000);
}

export function handleReaderKeydown(event) {
  onKeydown(event);
}

function onKeydown(event) {
  if (!state.open) return;
  if (event.key === "Escape" && state.testingOpen) {
    event.preventDefault?.();
    closeTesting();
    return;
  }
  if (event.key === "Escape") {
    if (state.replyingId) {
      state.replyingId = null;
      render();
      return;
    }
    closeReader();
    return;
  }
  const feed = feedNode();
  if (!feed || isEditableTarget(event.target) || isEditableTarget(document.activeElement)) return;
  const next = nextFeedScroll({
    key: event.key,
    altKey: event.altKey,
    ctrlKey: event.ctrlKey,
    metaKey: event.metaKey,
    scrollTop: feed.scrollTop,
    scrollHeight: feed.scrollHeight,
    clientHeight: feed.clientHeight,
  });
  if (next == null) return;
  event.preventDefault();
  feed.scrollTop = next;
}

export function handleReaderClick(event) {
  onReaderClick(event);
}

function onReaderClick(event) {
  if (!state.open || event.button !== 0) return;
  const root = document.getElementById("xfr-root");
  if (!root?.contains(event.target) || isEditableTarget(event.target)) return;
  if (!event.target.closest("button, a")) return;
  const feed = feedNode();
  if (!feed) return;
  feed.focus({ preventScroll: true });
}

function onPageMessage(event) {
  if (event.source !== window) return;
  acceptPageMessage(event.data);
}

/**
 * Page-world traffic and navigation. A captured X request must never rebuild
 * the feed: focus and visibility changes make X refetch, and a full redraw
 * jumps the scroll position.
 */
export function acceptPageMessage(data) {
  if (!data || data.source !== "xfr-page" || data.id) return { ignored: true };
  if (data.type === "captured-filter") {
    noteFilterRequest(data);
    return { kind: "filter" };
  }
  if (data.type === "bridge-pong") {
    state.bridgeConnected = true;
    return { kind: "bridge-pong" };
  }
  if (data.type === "captured-request") return acceptCapturedRequest(data);
  if (data.type === "navigate") {
    syncPath();
    return { kind: "navigate" };
  }
  return { ignored: true };
}

function acceptCapturedRequest(data) {
  const parsed = parseCapturedRequest(data);
  const feed = feedNode();
  const scrollTop = feed?.scrollTop ?? 0;
  const capturedView = parsed ? viewFromRequest(parsed) : null;
  if (parsed?.operationName && !state.capturedOperations.includes(parsed.operationName)) {
    state.capturedOperations = [...state.capturedOperations, parsed.operationName];
  }
  if (parsed) state.bridgeConnected = true;
  if (!parsed || (!TRACKED_OPERATIONS.includes(parsed.operationName) && !capturedView)) {
    logScroll(feedSnapshot("captured-request", "ignored", scrollTop));
    return { applied: false, rebuilt: false };
  }
  noteFilterRequest({ ...data, operationName: parsed?.operationName });
  if (capturedView) {
    state.viewCaptures = {
      ...state.viewCaptures,
      [capturedView]: {
        queryId: parsed.queryId,
        operationName: parsed.operationName,
        method: parsed.method,
        features: parsed.features,
        variables: parsed.variables,
        fieldToggles: parsed.fieldToggles,
        source: "live",
      },
    };
    state.lastCaptureView = capturedView;
  }
  const before = quietChromeKey(currentSignature(), state.errorText);
  const merged = mergeCapture(
    { signatures: state.signatures, auth: state.auth },
    parsed,
    Date.now(),
  );
  state.signatures = merged.signatures;
  state.auth = { ...state.auth, ...merged.auth };
  persistSoon();
  const signature = currentSignature();
  const after = quietChromeKey(signature, state.errorText);
  let patched = false;
  if (state.open && before !== after) {
    patched = patchQuietChrome(document.getElementById("xfr-root"), {
      signature,
      errorText: state.errorText,
    });
  }
  logScroll({
    ...feedSnapshot("captured-request", patched ? "connection" : "unchanged", scrollTop),
    anchorId: parsed.operationName,
    after: feed?.scrollTop ?? scrollTop,
  });
  return { applied: true, patched, rebuilt: false };
}

function feedNode() {
  return document.querySelector("#xfr-root .xfr-feed");
}

function feedSnapshot(reason, note, before) {
  const feed = feedNode();
  const top = feed?.scrollTop ?? 0;
  return {
    reason,
    note,
    anchorId: null,
    before: before ?? top,
    after: top,
    scrollHeight: feed?.scrollHeight ?? 0,
    clientHeight: feed?.clientHeight ?? 0,
  };
}

function rememberFeedScroll() {
  const feed = feedNode();
  if (!feed || !state.open) return;
  state.pinnedScroll = feed.scrollTop;
}

let pinTimer = 0;
let activePinCleanup = null;

const SCROLL_GESTURE_KEYS = new Set([
  "ArrowUp",
  "ArrowDown",
  "PageUp",
  "PageDown",
  "Home",
  "End",
  " ",
  "Spacebar",
]);

/** Drop the current scroll pin: timer and every listener it attached. */
export function clearActivePin() {
  window.clearTimeout(pinTimer);
  pinTimer = 0;
  const cleanup = activePinCleanup;
  activePinCleanup = null;
  if (cleanup) cleanup();
}

/** Put the feed back if the browser scrolled a focused control into view. */
export function pinFeedScroll(reason) {
  if (!state.open) {
    logScroll(feedSnapshot(reason, "ignored"));
    return;
  }
  const feed = feedNode();
  if (!feed || !Number.isFinite(state.pinnedScroll)) {
    clearActivePin();
    rememberFeedScroll();
    logScroll(feedSnapshot(reason, "visible"));
    return;
  }
  clearActivePin();
  const top = state.pinnedScroll;
  const before = feed.scrollTop;
  const fix = () => {
    if (feed.isConnected && feed.scrollTop !== top) feed.scrollTop = top;
  };
  const onScroll = () => fix();
  const release = () => clearActivePin();
  const onKey = (event) => {
    if (SCROLL_GESTURE_KEYS.has(event.key)) release();
  };
  feed.addEventListener("scroll", onScroll);
  feed.addEventListener("wheel", release, { passive: true });
  feed.addEventListener("touchstart", release, { passive: true });
  feed.addEventListener("pointerdown", release);
  document.addEventListener("keydown", onKey);
  activePinCleanup = () => {
    feed.removeEventListener("scroll", onScroll);
    feed.removeEventListener("wheel", release);
    feed.removeEventListener("touchstart", release);
    feed.removeEventListener("pointerdown", release);
    document.removeEventListener("keydown", onKey);
  };
  fix();
  pinTimer = window.setTimeout(() => {
    fix();
    clearActivePin();
  }, 180);
  const active = document.activeElement;
  if (active && feed.contains(active) && typeof active.focus === "function") {
    active.focus({ preventScroll: true });
  }
  if (typeof window.requestAnimationFrame === "function") window.requestAnimationFrame(fix);
  logScroll({ ...feedSnapshot(reason, "pinned", before), after: feed.scrollTop });
}

export function handleVisibilityChange() {
  if (document.visibilityState === "hidden") {
    rememberFeedScroll();
    saveReaderSession();
    logScroll(feedSnapshot("visibility", "hidden"));
    return;
  }
  pinFeedScroll("visibility");
}

export function handleWindowBlur() {
  rememberFeedScroll();
  saveReaderSession();
  logScroll(feedSnapshot("blur", "hidden"));
}

export function handleWindowFocus() {
  pinFeedScroll("focus");
}

/**
 * The 1s path check closes the reader off /home and updates the toggle.
 * It must not paint the feed.
 */
export function handlePageHide() {
  rememberFeedScroll();
  saveReaderSession();
}

function currentScrollTop() {
  const feed = feedNode();
  if (feed) return feed.scrollTop;
  return Number.isFinite(state.pinnedScroll) ? state.pinnedScroll : null;
}

/** Remember this tab's reader mode and loaded session. Per tab, never throws. */
function saveReaderSession() {
  if (!state.open || state.restoring) return;
  saveSession(sessionStorageOrNull(), state, { scrollTop: currentScrollTop() });
}

function clearReaderSession() {
  clearSession(sessionStorageOrNull());
}

function syncPath() {
  const home = isHomePath(window.location.pathname);
  state.home = home;
  if (!home && state.open) closeReader();
  else updateToggle();
}

async function openReader({ restore = false } = {}) {
  if (!isHomePath(window.location.pathname)) {
    closeReader();
    return;
  }
  state.open = true;
  state.home = true;
  try {
    sessionStorage.setItem("xfr-open", "1");
  } catch {
    /* private mode can refuse session storage */
  }
  document.documentElement.classList.add("xfr-lock");
  ensureRoot();
  refreshCsrf();
  // After a reload or discard/restore of this tab, continue the session this
  // tab saved instead of re-reading X's Home tabs, which may not be rendered
  // yet and would fall back to Following · Recent with an empty list.
  const saved = restore ? loadSession(sessionStorageOrNull()) : null;
  if (saved) {
    state.restoring = true;
    try {
      await restoreSavedSession(saved);
    } finally {
      state.restoring = false;
    }
    if (!state.open) return;
    render("restore");
    restoreScrollTop(saved.scrollTop);
    saveReaderSession();
    return;
  }
  const domView = inspectHomeDom(document);
  const nextView = resolveHomeView({
    tab: domView.tab,
    sort: domView.sort,
    capturedView: state.lastCaptureView,
  });
  if (nextView !== state.view) {
    resetLoadedSession();
    state.view = nextView;
    state.rankedOrder = "ranked";
    state.statusText = "";
  }
  if (!state.statusText) {
    state.statusText = state.watermark
      ? "Pull unread to fetch posts since you last caught up."
      : `First pull loads the last ${state.settings.initialWindowHours} hours.`;
  }
  render();
}

function filteringEnabled() {
  return state.settings.filtering !== false;
}

/** Source posts for re-running the pipeline (includes posts filtering hid). */
function loadedSourcePosts() {
  return Array.isArray(state.loadedPosts) && state.loadedPosts.length ? state.loadedPosts : state.posts;
}

/**
 * Drop every copy of the posts filtering removed. Plain reposts share the
 * underlying post id, so copies are matched by timeline entry (sourceId).
 */
function withoutDropped(posts, dropped) {
  if (!dropped.length) return posts;
  const keys = new Set(dropped.map((entry) => String(entry.post?.sourceId || entry.post?.id)));
  return posts.filter((post) => !keys.has(String(post?.sourceId || post?.id)));
}

function displayOrder() {
  if (isRankedView(state.view)) return state.rankedOrder || "ranked";
  return state.settings.sortOrder;
}

/**
 * Put back the mode and loaded session saved by this tab. Posts that another
 * tab (or a later pull) marked seen in IndexedDB meanwhile are dropped, the
 * same way a fresh pull would drop them. The mode never changes here.
 */
function isFetchProgress(text) {
  return typeof text === "string" && (
    /^(Fetching Following · page \d+|Requesting Following · .*|Scanning X's scripts for the Following query…|That signature was rejected\. Scanning X's scripts…|Pulling unread posts…|Loading 50 (?:unseen )?posts…)$/.test(text)
  );
}

async function restoreSavedSession(saved) {
  resetLoadedSession();
  state.view = saved.view;
  state.rankedOrder = saved.rankedOrder;
  state.floor = saved.floor;
  state.until = saved.until;
  state.batchId = saved.batchId;
  state.bottomCursor = saved.bottomCursor;
  state.caughtUp = saved.caughtUp;
  state.droppedCount = saved.droppedCount;
  state.statusText = isFetchProgress(saved.statusText)
    ? "The previous load was interrupted. Pull or load again to continue."
    : saved.statusText;
  state.errorText = "";
  state.loading = false;
  state.expandedQuotes = { ...saved.expandedQuotes };
  state.expandedMedia = { ...saved.expandedMedia };
  state.sessionPriorSeenIds = saved.sessionPriorSeenIds;
  const loaded =
    Array.isArray(saved.loadedPosts) && saved.loadedPosts.length >= saved.posts.length && saved.loadedPosts.length
      ? saved.loadedPosts
      : saved.posts;
  state.loadedPosts = loaded;
  state.posts = loaded;
  state.items = [];
  if (!saved.postsIncluded) {
    if (state.posts.length === 0 && saved.batchId) {
      state.statusText = "This tab's loaded posts could not be kept across the reload. Pull or load again to continue.";
    }
    return;
  }
  if (!state.posts.length || !state.batchId) {
    if (!filteringEnabled()) state.droppedCount = 0;
    return;
  }
  let seenRecords = [];
  try {
    seenRecords = state.store ? await state.store.allSeen() : [];
  } catch {
    seenRecords = [];
  }
  const now = Date.now();
  const prior = new Set(state.sessionPriorSeenIds || []);
  for (const id of priorSeenIdSet(seenRecords, state.batchId, now, state.settings.retentionDays)) prior.add(id);
  state.sessionPriorSeenIds = prior;
  const result = extendLoadedTimeline({
    existingPosts: [],
    addedPosts: state.posts,
    seenRecords,
    batchId: state.batchId,
    priorSeenIds: prior,
    order: displayOrder(),
    now,
    retentionDays: state.settings.retentionDays,
    filtering: filteringEnabled(),
    threading: state.settings.threading !== false,
    combineQuotes: state.settings.combineQuotes !== false,

  });
  state.loadedPosts = result.posts;
  state.posts = withoutDropped(result.posts, result.dropped);
  state.items = result.items;
  if (!filteringEnabled()) state.droppedCount = 0;
  else if (result.dropped.length) state.droppedCount += result.dropped.length;
}

function restoreScrollTop(scrollTop) {
  if (!Number.isFinite(scrollTop) || scrollTop <= 0) return;
  const feed = feedNode();
  if (!feed) return;
  feed.scrollTop = scrollTop;
  state.pinnedScroll = feed.scrollTop;
}

function resetLoadedSession() {
  state.posts = [];
  state.loadedPosts = [];
  state.items = [];
  state.floor = null;
  state.until = null;
  state.batchId = null;
  state.sessionPriorSeenIds = null;
  state.droppedCount = 0;
  state.bottomCursor = null;
  state.expandedQuotes = {};
  state.expandedMedia = {};
  state.caughtUp = false;
  state.replyingId = null;
}

function closeReader() {
  clearActivePin();
  state.open = false;
  state.restoring = false;
  try {
    sessionStorage.removeItem("xfr-open");
  } catch {
    /* ignore */
  }
  clearReaderSession();
  document.documentElement.classList.remove("xfr-lock");
  const root = document.getElementById("xfr-root");
  if (root) {
    disposeReaderVideos(root, { close: true });
    removeOrphanedSpeedControllers(root);
    root.remove();
  }
  updateToggle();
}

function ensureRoot() {
  let root = document.getElementById("xfr-root");
  if (!root) {
    root = document.createElement("div");
    root.id = "xfr-root";
    document.documentElement.append(root);
  }
  return root;
}

function updateToggle() {
  let button = document.getElementById("xfr-toggle");
  if (!state.home || state.open) {
    if (button) button.hidden = true;
    return;
  }
  if (!button) {
    button = document.createElement("button");
    button.id = "xfr-toggle";
    button.type = "button";
    button.textContent = "Reader";
    button.addEventListener("click", () => openReader());
    document.documentElement.append(button);
  }
  button.hidden = false;
}

function currentSignature() {
  refreshCsrf();
  const signature = describeSignatures(state.signatures, state.auth);
  if (signature.auth === "missing") signature.auth = resolveAuthorization(state.auth).source;
  const applyCapture = (key, view) => {
    const capture = state.viewCaptures?.[view];
    if (capture?.queryId) signature[key] = capture.source || "live";
  };
  applyCapture("forYou", VIEW_FOR_YOU);
  applyCapture("timeline", "following-recent");
  applyCapture("relevant", VIEW_FOLLOWING_RELEVANT);
  return signature;
}

function viewState() {
  const signature = currentSignature();
  const windowLabel =
    state.floor != null && state.until != null
      ? `Showing ${formatClock(state.floor)} – ${formatClock(state.until)}`
      : "";
  return {
    items: state.items,
    view: state.view,
    sortOrder: isRankedView(state.view) ? state.rankedOrder || "ranked" : state.settings.sortOrder,
    sidebar: state.settings.sidebar,
    filtering: filteringEnabled(),
    threading: state.settings.threading !== false,
    combineQuotes: state.settings.combineQuotes !== false,
    advancedOpen: Boolean(state.advancedOpen) || state.focusSidebar === "advanced",

    caughtUp: state.caughtUp,
    connectionOpen: state.focusSidebar === "connection",
    aboutOpen: state.focusSidebar === "about",
    retentionDays: state.settings.retentionDays,
    initialWindowHours: state.settings.initialWindowHours,
    loading: state.loading,
    statusText: state.statusText,
    errorText: state.errorText,
    windowLabel,
    droppedCount: state.droppedCount,
    signature,
    expandedQuotes: state.expandedQuotes,
    expandedMedia: state.expandedMedia,
    replyingId: state.replyingId,
    drafts: state.drafts,
    replyNotes: state.replyNotes,
    now: Date.now(),
    watermark: state.watermark,
    storageWarning: state.storageWarning,
    testingOpen: state.testingOpen,
    testingRunning: state.testingRunning,
    testingReport: state.testingReport,
    testingNote: state.testingNote,
  };
}

function pingBridge(timeoutMs = 700) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      window.removeEventListener("message", onPong);
      resolve(value);
    };
    function onPong(event) {
      if (event.source !== window) return;
      if (event.data?.source === "xfr-page" && event.data?.type === "bridge-pong") {
        state.bridgeConnected = true;
        finish(true);
      }
    }
    window.addEventListener("message", onPong);
    try {
      window.postMessage({ source: "xfr-content", type: "bridge-ping" }, window.location.origin);
    } catch {
      /* ignore */
    }
    setTimeout(() => finish(state.bridgeConnected), timeoutMs);
  });
}

async function openTesting() {
  if (!isUnpackedBuild()) return;
  state.testingOpen = true;
  state.testingNote = "";
  render("testing");
  await runTesting();
}

function closeTesting() {
  if (!state.testingOpen) return;
  state.testingOpen = false;
  state.testingNote = "";
  render("testing-close");
}

/** Run the read-only self-test and show the failure-only report. */
async function runTesting() {
  if (!isUnpackedBuild()) return null;
  state.testingRunning = true;
  render("testing-run");
  const bridgeConnected = await pingBridge();
  let report;
  try {
    const domView = inspectHomeDom(document);
    report = await runSelfTest({
      version: READER_VERSION,
      page: {
        doc: document,
        pathname: window.location.pathname,
        home: isHomePath(window.location.pathname),
        domView,
        view: state.view,
      },
      hook: {
        bridgeConnected,
        capturedOperations: state.capturedOperations,
        signatures: state.signatures,
        rawResponses: rawGraphqlBuffer.size,
      },
      feed: { posts: state.posts, rawBuffer: rawGraphqlBuffer.list() },
      storage: {
        store: state.store,
        memoryFallback: Boolean(state.storageWarning),
        indexedDB: globalThis.indexedDB,
        sessionStorage: sessionStorageOrNull(),
      },
    });
  } catch (error) {
    report = {
      report: "Unread Reader for X live compatibility self-test",
      version: READER_VERSION,
      generatedAt: new Date().toISOString(),
      checksRun: 4,
      failureCount: 1,
      warningCount: 0,
      summary: "1 of 4 checks failed",
      failures: [
        {
          id: "self-test",
          name: "Self-test",
          status: "fail",
          detail: "The self-test itself threw an error.",
          source: { name: error?.name || "Error", message: String(error?.message || error) },
        },
      ],
      personalInformationNotice:
        "This report probably contains personal information from the live X timeline or page.",
    };
  }
  state.testingReport = report;
  state.testingRunning = false;
  if (state.testingOpen) render("testing-done");
  return report;
}

export function runTestingForTest() {
  return runTesting();
}

async function copyTestingReport() {
  if (!state.testingReport) return;
  try {
    await navigator.clipboard.writeText(formatSelfTestReport(state.testingReport));
    state.testingNote = "Report copied.";
  } catch {
    state.testingNote = "Could not copy the report. Use Download report instead.";
  }
  render("testing-copy");
}

function downloadTestingReport() {
  if (!state.testingReport) return;
  try {
    const blob = new Blob([formatSelfTestReport(state.testingReport)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "unread-reader-for-x-testing-" + new Date().toISOString().replace(/[:.]/g, "-") + ".json";
    document.documentElement.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    state.testingNote = "Report downloaded.";
  } catch {
    state.testingNote = "Could not download the report. Use Copy report instead.";
  }
  render("testing-download");
}


const scrollEvents = [];

function logScroll(entry) {
  scrollEvents.push({
    at: new Date().toISOString(),
    reason: entry.reason,
    note: entry.note,
    anchorId: entry.anchorId,
    before: entry.before,
    after: entry.after,
    scrollHeight: entry.scrollHeight,
    clientHeight: entry.clientHeight,
  });
  if (scrollEvents.length > 20) scrollEvents.shift();
}

let paintCount = 0;

export function readerPaintCount() {
  return paintCount;
}

export function diagnosticEvents() {
  return scrollEvents.map((event) => ({ ...event }));
}

export function replaceReaderState(partial) {
  Object.assign(state, partial);
  // Tests that replace `posts` without `loadedPosts` start from those posts.
  if (partial && "posts" in partial && !("loadedPosts" in partial)) state.loadedPosts = partial.posts;
}

export function runSyncPath() {
  syncPath();
}

export function paintReaderForTest() {
  render("test");
}

export function closeReaderForTest() {
  closeReader();
}

export function openReaderForTest(options) {
  return openReader(options);
}

export function saveReaderSessionForTest() {
  saveReaderSession();
}

/** What this tab would boot with after a reload: sessionStorage survives. */
export function readerStateForTest() {
  return {
    open: state.open,
    view: state.view,
    rankedOrder: state.rankedOrder,
    posts: state.posts,
    items: state.items,
    floor: state.floor,
    until: state.until,
    batchId: state.batchId,
    bottomCursor: state.bottomCursor,
    caughtUp: state.caughtUp,
    droppedCount: state.droppedCount,
    statusText: state.statusText,
  };
}

/** The successful Pull unread render starts the new batch at the top. */
export function finishPullScrollForTest() {
  state.scrollToTop = true;
  render("pull");
}

function render(reason = "render") {
  paintCount += 1;
  updateToggle();
  if (!state.open) return;
  if (!state.restoring) saveReaderSession();
  const jumpTop = Boolean(state.scrollToTop);
  state.scrollToTop = false;
  const root = ensureRoot();
  const previous = root.querySelector(".xfr-feed");
  const anchor = jumpTop ? null : captureScrollAnchor(previous);
  const before = previous?.scrollTop ?? 0;
  renderReader(root, viewState(), handlers);
  const feed = root.querySelector(".xfr-feed");
  if (jumpTop && feed) {
    clearActivePin();
    state.pinnedScroll = null;
    feed.scrollTop = 0;
    logScroll({
      reason,
      anchorId: null,
      before,
      after: 0,
      scrollHeight: feed.scrollHeight,
      clientHeight: feed.clientHeight,
    });
  } else {
    const restored = restoreScrollAnchor(feed, anchor);
    if (feed && anchor) reapplyAnchorWhenMediaLoads(feed, anchor);
    logScroll({
      reason,
      anchorId: restored.id || anchor?.id || null,
      before,
      after: feed?.scrollTop ?? restored.scrollTop,
      scrollHeight: feed?.scrollHeight ?? 0,
      clientHeight: feed?.clientHeight ?? 0,
    });
  }
  if (state.focusReply && state.replyingId) {
    const box = root.querySelector(`textarea[data-reply-for="${CSS.escape(state.replyingId)}"]`);
    if (box) box.focus({ preventScroll: true });
    state.focusReply = false;
  }
  if (state.focusSidebar === "hours") {
    root.querySelector('.xfr-older input[type="number"]')?.focus({ preventScroll: true });
  } else if (["connection", "about", "advanced"].includes(state.focusSidebar)) {
    const details = root.querySelector(`.xfr-${state.focusSidebar}`);
    if (details) details.open = true;
    details?.querySelector("summary")?.focus({ preventScroll: true });
  }
  state.focusSidebar = null;
}

function reapplyAnchorWhenMediaLoads(feed, anchor) {
  const media = feed.querySelectorAll("img, video");
  for (const node of media) {
    if (node instanceof HTMLImageElement && node.complete) continue;
    const apply = () => restoreScrollAnchor(feed, anchor);
    node.addEventListener("load", apply, { once: true });
    node.addEventListener("error", apply, { once: true });
  }
}

function refreshCsrf() {
  const csrf = readCookie(document.cookie, "ct0");
  state.auth = { ...state.auth, csrfToken: csrf || state.auth.csrfToken || null };
  if (!csrf) state.auth = { ...state.auth, csrfToken: null };
}

function candidatesFor(operationName) {
  const stored = state.signatures[operationName];
  const fallback = fallbackSignature(operationName);
  if (fallback && state.featureOverlay) fallback.features = { ...state.featureOverlay };
  return signatureCandidates({
    live: stored?.queryId ? stored : null,
    bundledQueryId: state.bundleIds[operationName],
    fallback,
  });
}

async function sendOperation(request) {
  refreshCsrf();
  const authorization = resolveAuthorization(state.auth);
  const headers = buildAuthHeaders({
    authorization: authorization.value,
    csrfToken: state.auth.csrfToken,
    authType: state.auth.authType,
    language: state.auth.language,
  });
  if (String(request.method || "").toUpperCase() === "GET") delete headers["content-type"];
  if (!headers["x-csrf-token"]) {
    return {
      ok: false,
      retryable: false,
      code: "auth",
      status: 0,
      message: "No X session cookie (ct0). Sign in on x.com and reload this tab.",
    };
  }
  let message;
  try {
    message = await callPage("graphql", {
      url: request.url,
      method: request.method,
      headers,
      body: request.body ? JSON.stringify(request.body) : null,
    });
  } catch (error) {
    return {
      ok: false,
      retryable: false,
      code: "network",
      status: 0,
      message: error instanceof Error ? error.message : "The page did not answer.",
    };
  }
  let payload = null;
  if (typeof message.body === "string" && message.body) {
    try {
      payload = JSON.parse(message.body);
    } catch {
      payload = null;
    }
  }
  return { ...interpretGraphqlResponse(message.status ?? 0, payload), status: message.status ?? 0, payload };
}

async function fetchWindow(windowRange, onProgress) {
  let candidates = candidatesFor("HomeLatestTimeline");
  if (!state.signatures.HomeLatestTimeline && !state.bundleIds.HomeLatestTimeline) {
    onProgress?.("Scanning X's scripts for the Following query…");
    await scanBundles();
    candidates = candidatesFor("HomeLatestTimeline");
  }
  if (candidates.length === 0) {
    throw new Error("The Following timeline signature has not been seen yet. Scroll the Following tab, or scan X's scripts, then pull again.");
  }
  const attempt = (list) =>
    runWithSignatures(list, async (signature) => {
      onProgress?.(`Requesting Following · ${signature.source}`);
      return sendOperation(buildTimelineRequest(signature, { count: DEFAULT_PAGE_COUNT }));
    });
  let first = await attempt(candidates);
  if (!first.ok && first.attempts.every((item) => item.code === "query-id" || item.code === "features")) {
    onProgress?.("That signature was rejected. Scanning X's scripts…");
    await scanBundles();
    const failed = new Set(first.attempts.map((item) => item.queryId));
    const fresh = candidatesFor("HomeLatestTimeline").filter((item) => !failed.has(item.queryId));
    if (fresh.length > 0) first = await attempt(fresh);
  }
  if (!first.ok) throw new Error(formatAttemptFailure(first.attempts));
  await rememberSignature("HomeLatestTimeline", first.signature);

  let page = 0;
  let usedFirst = false;
  return collectTimeline({
    since: windowRange.since,
    until: windowRange.until,
    fetchPage: async ({ cursor }) => {
      page += 1;
      onProgress?.(`Fetching Following · page ${page}`);
      if (!usedFirst && !cursor) {
        usedFirst = true;
        rememberTopicPayload(first.result.payload);
        return first.result.payload;
      }
      const next = await sendOperation(
        buildTimelineRequest(first.signature, { cursor, count: DEFAULT_PAGE_COUNT }),
      );
      if (!next.ok) throw new Error(next.message || "Failed while loading the next page.");
      rememberTopicPayload(next.payload);
      return next.payload;
    },
  });
}

function noteFilterRequest(data) {
  const record = sanitizeFilterRequest(data);
  if (!record) return;
  state.filterRequests.push(record);
  if (state.filterRequests.length > 20) state.filterRequests.shift();
}

const rawGraphqlBuffer = createRawBuffer();

function rememberTopicPayload(payload, operationName = "timeline") {
  if (!payload) return;
  if (isUnpackedBuild()) rawGraphqlBuffer.push(operationName, payload);
  state.topicEntries.push(...timelineEntriesFromPayload(payload));
}

function rankedOperationName() {
  const capture = state.viewCaptures?.[state.view];
  if (capture?.operationName) return capture.operationName;
  return state.view === VIEW_FOR_YOU ? "HomeTimeline" : "HomeLatestTimeline";
}

function withViewCapture(signature) {
  const capture = state.viewCaptures?.[state.view];
  if (!capture) return signature;
  return {
    ...signature,
    method: capture.method || signature.method,
    variables: capture.variables || signature.variables,
    features: capture.features || signature.features,
    fieldToggles: capture.fieldToggles || signature.fieldToggles,
  };
}

async function fetchRanked(startCursor) {
  const operationName = rankedOperationName();
  const ranked = state.view === VIEW_FOLLOWING_RELEVANT;
  let candidates = candidatesFor(operationName);
  if (candidates.length === 0) {
    await scanBundles();
    candidates = candidatesFor(operationName);
  }
  if (candidates.length === 0) {
    throw new Error("This timeline has not been seen yet. Open that tab on x.com and scroll once, or scan X's scripts.");
  }
  const first = await runWithSignatures(candidates, (signature) =>
    sendOperation(
      buildTimelineRequest(withViewCapture(signature), {
        cursor: startCursor,
        count: DEFAULT_PAGE_COUNT,
        operationName,
        ranked,
      }),
    ),
  );
  if (!first.ok) throw new Error(formatAttemptFailure(first.attempts));
  await rememberSignature(operationName, first.signature);
  let usedFirst = false;
  const seenRecords = await state.store.allSeen();
  const seenIds = seenRecords.map((record) => record.id);
  return collectPlusBatch({
    cursor: startCursor,
    seenIds,
    includeSeen: !filteringEnabled(),
    fetchPage: async ({ cursor }) => {
      if (!usedFirst && cursor === (startCursor || null)) {
        usedFirst = true;
        rememberTopicPayload(first.result.payload);
        return first.result.payload;
      }
      const next = await sendOperation(
        buildTimelineRequest(withViewCapture(first.signature), {
          cursor,
          count: DEFAULT_PAGE_COUNT,
          operationName,
          ranked,
        }),
      );
      if (!next.ok) throw new Error(next.message || "Failed while loading the next page.");
      rememberTopicPayload(next.payload);
      return next.payload;
    },
  });
}

async function loadPlusFifty() {
  if (state.loading || !isRankedView(state.view)) return;
  const appending = state.posts.length > 0 || loadedSourcePosts().length > 0;
  state.loading = true;
  state.caughtUp = false;
  state.topicEntries = [];
  state.errorText = "";
  state.statusText = filteringEnabled() ? "Loading 50 unseen posts…" : "Loading 50 posts…";
  render("plus");
  const watermark = state.watermark;
  const now = Date.now();
  try {
    const collected = await fetchRanked(state.bottomCursor);
    const seenRecords = await state.store.allSeen();
    const batchId = appending && state.batchId ? state.batchId : `batch-${now}`;
    const prior =
      appending && state.sessionPriorSeenIds
        ? state.sessionPriorSeenIds
        : priorSeenIdSet(seenRecords, batchId, now, state.settings.retentionDays);
    const order = state.rankedOrder === "ranked" ? "ranked" : state.rankedOrder || "ranked";
    const result = appending
      ? extendLoadedTimeline({
          existingPosts: loadedSourcePosts(),
          addedPosts: collected.posts,
          seenRecords,
          batchId,
          priorSeenIds: prior,
          order,
          now,
          retentionDays: state.settings.retentionDays,
          filtering: filteringEnabled(),
          threading: state.settings.threading !== false,
          combineQuotes: state.settings.combineQuotes !== false,

        })
      : transformTimeline({
          posts: collected.posts,
          seenRecords,
          batchId,
          priorSeenIds: prior,
          order,
          now,
          retentionDays: state.settings.retentionDays,
          filtering: filteringEnabled(),
          threading: state.settings.threading !== false,
          combineQuotes: state.settings.combineQuotes !== false,

        });
    await state.store.upsertSeen(result.seenUpdates);
    state.sessionPriorSeenIds = prior;
    state.loadedPosts = result.posts || collected.posts;
    state.posts = withoutDropped(state.loadedPosts, result.dropped);
    state.items = result.items;
    state.droppedCount = result.dropped.length;
    state.batchId = batchId;
    state.bottomCursor = collected.bottomCursor;
    state.watermark = watermark;
    if (collected.added === 0 && collected.stopReason === "empty") {
      state.statusText = `${rankedOperationName()} returned 0 entries.`;
    } else if (collected.added === 0 && !collected.bottomCursor) {
      state.statusText = filteringEnabled() ? "No more unseen posts." : "No more posts.";
    } else if (collected.added === 0) {
      state.statusText = "No new posts in those pages.";
    } else {
      state.statusText = `Loaded ${collected.added} new ${collected.added === 1 ? "post" : "posts"}.`;
    }
    if (!appending) state.scrollToTop = true;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not load more posts.";
    state.errorText = message;
    state.statusText = message;
    state.watermark = watermark;
  } finally {
    state.loading = false;
    render("plus");
  }
}

async function loadMore() {
  logScroll(feedSnapshot("plus"));
  await loadPlusFifty();
}

async function pull() {
  if (state.loading) return;
  if (isRankedView(state.view)) {
    await loadPlusFifty();
    return;
  }
  state.loading = true;
  state.caughtUp = false;
  state.topicEntries = [];
  state.errorText = "";
  state.statusText = "Pulling unread posts…";
  render("pull");
  const now = Date.now();
  const session = sessionAfterPull({
    now,
    watermark: state.watermark,
    initialWindowHours: state.settings.initialWindowHours,
  });
  const batchId = `batch-${now}`;
  try {
    const collected = await fetchWindow(session.window, (text) => {
      state.statusText = text;
      render("pull");
    });
    const seenRecords = await state.store.allSeen();
    const priorSeenIds = priorSeenIdSet(seenRecords, batchId, now, state.settings.retentionDays);
    const result = extendLoadedTimeline({
      existingPosts: [],
      addedPosts: collected.posts,
      seenRecords,
      batchId,
      priorSeenIds,
      order: state.settings.sortOrder,
      now,
      retentionDays: state.settings.retentionDays,
      filtering: filteringEnabled(),
      threading: state.settings.threading !== false,
      combineQuotes: state.settings.combineQuotes !== false,

    });
    if (result.pruned.length) await state.store.removeSeen(result.pruned.map((record) => record.id));
    await state.store.upsertSeen(result.seenUpdates);
    await setWatermark(session.watermark);
    state.sessionPriorSeenIds = priorSeenIds;
    state.loadedPosts = result.posts;
    state.posts = withoutDropped(result.posts, result.dropped);
    state.items = result.items;
    state.droppedCount = result.dropped.length;
    state.batchId = batchId;
    state.floor = session.floor;
    state.until = session.window.until;
    state.watermark = session.watermark;
    state.expandedQuotes = {};
    state.expandedMedia = {};
    const noun = result.items.length === 1 ? "post" : "posts";
    if (collected.scanned === 0) {
      state.statusText = "X returned no posts. Scroll the Following tab once so the reader can capture a fresh request, then pull again.";
    } else {
      state.caughtUp = result.items.length === 0;
      state.statusText = result.items.length
        ? `Pulled ${result.items.length} ${noun}.`
        : "Nothing new. You're caught up.";
    }
    if (collected.stopReason === "max-pages") {
      state.statusText += " Stopped before the full window because it was very large.";
    }
    state.scrollToTop = true;
  } catch (error) {
    state.errorText = error instanceof Error ? error.message : "Pull failed.";
    state.statusText = "Pull failed. Try pulling unread posts again.";
  } finally {
    state.loading = false;
    render("pull");
  }
}

async function loadOlder(rawHours) {
  if (state.loading) return;
  const parsed = parseExtraHours(rawHours);
  if (!parsed.ok) {
    state.errorText = parsed.error;
    render();
    return;
  }
  if (state.floor == null || !state.batchId) {
    state.errorText = "Pull unread before loading older posts.";
    render();
    return;
  }
  const session = sessionAfterOlder({
    watermark: state.watermark,
    floor: state.floor,
    extraHours: parsed.hours,
  });
  await applyOlderWindow({
    window: session.window,
    nextFloor: session.floor,
    describe: (collected) =>
      collected.posts.length
        ? `Loaded ${parsed.hours}h older · ${collected.posts.length} posts.`
        : `No posts in that ${parsed.hours}h window. The floor moved back, so you can step again.`,
  });
}

async function loadSince(rawDate) {
  if (state.loading) return;
  if (state.floor == null || !state.batchId) {
    state.errorText = "Pull unread before loading older posts.";
    render();
    return;
  }
  const parsed = parseSinceDate({ value: rawDate, now: Date.now(), floor: state.floor });
  if (!parsed.ok) {
    state.errorText = parsed.error;
    render();
    return;
  }
  const session = sessionAfterSince({
    watermark: state.watermark,
    floor: state.floor,
    since: parsed.since,
  });
  const label = String(rawDate).trim();
  await applyOlderWindow({
    window: session.window,
    nextFloor: session.floor,
    describe: (collected) =>
      collected.posts.length
        ? `Loaded back to ${label} · ${collected.posts.length} posts.`
        : `No posts between the current floor and ${label}. The floor moved back, so you can step again.`,
  });
}

async function applyOlderWindow({ window, nextFloor, describe }) {
  const watermark = state.watermark;
  state.loading = true;
  state.topicEntries = [];
  state.errorText = "";
  render("load-older");
  try {
    const collected = await fetchWindow(window, (text) => {
      state.statusText = text;
      render("load-older");
    });
    const seenRecords = await state.store.allSeen();
    const now = Date.now();
    const result = extendLoadedTimeline({
      existingPosts: loadedSourcePosts(),
      addedPosts: collected.posts,
      seenRecords,
      batchId: state.batchId,
      priorSeenIds: state.sessionPriorSeenIds,
      order: state.settings.sortOrder,
      now,
      retentionDays: state.settings.retentionDays,
      filtering: filteringEnabled(),
      threading: state.settings.threading !== false,
      combineQuotes: state.settings.combineQuotes !== false,

    });
    await state.store.upsertSeen(result.seenUpdates);
    state.loadedPosts = result.posts;
    state.posts = withoutDropped(result.posts, result.dropped);
    state.items = result.items;
    state.droppedCount = result.dropped.length;
    state.floor = nextFloor;
    state.watermark = watermark;
    state.statusText = describe(collected);
    if (collected.stopReason === "max-pages") {
      state.statusText += " Stopped before the full window because it was very large.";
    }
  } catch (error) {
    state.errorText = error instanceof Error ? error.message : "Could not load older posts.";
    state.statusText = "Could not load older posts. Try again.";
  } finally {
    state.loading = false;
    render("load-older");
  }
}

let didScanForMutations = false;

async function runMutation(operationName, build) {
  let candidates = candidatesFor(operationName);
  const unseen = !state.signatures[operationName]?.queryId && !state.bundleIds[operationName];
  if (unseen && !didScanForMutations) {
    didScanForMutations = true;
    await scanBundles();
    candidates = candidatesFor(operationName);
  }
  let outcome = await runWithSignatures(candidates, (signature) => sendOperation(build(signature)));
  if (!outcome.ok && outcome.attempts.every((item) => item.code === "query-id" || item.code === "features")) {
    await scanBundles();
    const failed = new Set(outcome.attempts.map((item) => item.queryId));
    const fresh = candidatesFor(operationName).filter((item) => !failed.has(item.queryId));
    if (fresh.length) outcome = await runWithSignatures(fresh, (signature) => sendOperation(build(signature)));
  }
  if (!outcome.ok) throw new Error(formatAttemptFailure(outcome.attempts));
  await rememberSignature(operationName, outcome.signature);
  return outcome;
}

function likedSnapshot(items, tweetId) {
  let found = null;
  const consider = (post) => {
    if (post?.id === tweetId) found = post;
  };
  for (const item of items || []) {
    if (item.type === "quoteGroup") {
      for (const comment of item.comments || []) {
        consider(comment);
        consider(comment.quotedPost);
      }
      consider(item.quotedPost);
    } else if (item.type === "threadGroup") {
      for (const part of item.posts || []) {
        consider(part);
        consider(part.quotedPost);
      }
    } else {
      consider(item.post);
      consider(item.post?.quotedPost);
    }
  }
  return found;
}

async function like(tweetId) {
  if (!tweetId || state.pendingLikes.has(tweetId)) return;
  const current = likedSnapshot(state.items, tweetId);
  if (!current) return;
  state.pendingLikes.add(tweetId);
  const nextLiked = !current.liked;
  const previousPosts = state.posts;
  const previousLoadedPosts = state.loadedPosts;
  const previousItems = state.items;
  state.posts = updateLiked(state.posts, tweetId, nextLiked);
  state.loadedPosts = updateLiked(state.loadedPosts, tweetId, nextLiked);
  state.items = updateItemsLiked(state.items, tweetId, nextLiked);
  const next = likedSnapshot(state.items, tweetId);
  const root = document.getElementById("xfr-root");
  const feed = root?.querySelector(".xfr-feed");
  const scrollTop = feed?.scrollTop ?? 0;
  patchLikeButtons(root, tweetId, { liked: Boolean(next?.liked), likes: next?.metrics?.likes || 0 });
  logScroll({
    reason: nextLiked ? "like" : "unlike",
    anchorId: null,
    before: scrollTop,
    after: feed?.scrollTop ?? scrollTop,
    scrollHeight: feed?.scrollHeight ?? 0,
    clientHeight: feed?.clientHeight ?? 0,
  });
  state.errorText = "";
  try {
    const operation = nextLiked ? "FavoriteTweet" : "UnfavoriteTweet";
    await runMutation(operation, (signature) => buildLikeRequest(signature, { tweetId, unlike: !nextLiked }));
  } catch (error) {
    state.posts = previousPosts;
    state.loadedPosts = previousLoadedPosts;
    state.items = previousItems;
    const previous = likedSnapshot(previousItems, tweetId);
    patchLikeButtons(root, tweetId, {
      liked: Boolean(previous?.liked),
      likes: previous?.metrics?.likes || 0,
    });
    state.errorText = error instanceof Error ? error.message : "Like failed.";
    render("like");
  } finally {
    state.pendingLikes.delete(tweetId);
  }
}

async function copyDiagnostics() {
  const feed = document.querySelector("#xfr-root .xfr-feed");
  const items = state.items || [];
  const text = buildDiagnosticsReport({
    version: READER_VERSION,
    sortOrder: state.settings.sortOrder,
    itemCount: items.length,
    postCount: state.posts.length,
    quoteGroupCount: items.filter((item) => item.type === "quoteGroup").length,
    scrollTop: feed?.scrollTop ?? 0,
    scrollHeight: feed?.scrollHeight ?? 0,
    clientHeight: feed?.clientHeight ?? 0,
    events: scrollEvents,
  });
  try {
    await navigator.clipboard.writeText(text);
    state.statusText = "Copied diagnostics.";
    state.errorText = "";
  } catch {
    state.errorText = "Could not copy diagnostics.";
  }
  render("diagnostics");
}

async function copyTopicMetadata() {
  const text = buildTopicMetadataReport({
    view: state.view,
    entries: state.topicEntries,
    requests: state.filterRequests,
  });
  try {
    await navigator.clipboard.writeText(text);
    state.statusText = "Copied topic metadata.";
    state.errorText = "";
  } catch {
    state.errorText = "Could not copy topic metadata.";
  }
  render("topic");
}

async function reply(tweetId, text) {
  const valid = validateReply(text);
  if (!valid.ok) {
    state.replyNotes = { ...state.replyNotes, [tweetId]: valid.error };
    render();
    return;
  }
  state.loading = true;
  state.errorText = "";
  render();
  try {
    const operation = valid.long ? "CreateNoteTweet" : "CreateTweet";
    await runMutation(operation, (signature) => routeReplyRequest(signature, { tweetId, text: valid.text }));
    state.replyNotes = { ...state.replyNotes, [tweetId]: "Reply sent." };
    state.drafts = { ...state.drafts, [tweetId]: "" };
    state.replyingId = null;
  } catch (error) {
    state.replyNotes = {
      ...state.replyNotes,
      [tweetId]: replyFailureNote(error instanceof Error ? error.message : "Reply failed.", { long: valid.long }),
    };
  } finally {
    state.loading = false;
    render();
  }
}

async function toggleSidebar() {
  state.settings = normalizeSettings({
    ...state.settings,
    sidebar: state.settings.sidebar === "narrow" ? "wide" : "narrow",
  });
  await localSet({ "xfr-settings": state.settings });
  render("sidebar");
}

async function openSidebarSection(section) {
  state.settings = normalizeSettings({ ...state.settings, sidebar: "wide" });
  await localSet({ "xfr-settings": state.settings });
  state.focusSidebar = section;
  render("sidebar");
}

/**
 * Re-run the pipeline on everything loaded for this batch with the current
 * filtering setting. Returns how many posts filtering hides now.
 */
async function refilterLoaded() {
  const source = loadedSourcePosts();
  if (!source.length || !state.batchId) {
    if (!filteringEnabled()) state.droppedCount = 0;
    return 0;
  }
  let seenRecords = [];
  try {
    seenRecords = state.store ? await state.store.allSeen() : [];
  } catch {
    seenRecords = [];
  }
  const result = transformTimeline({
    posts: source,
    seenRecords,
    batchId: state.batchId,
    priorSeenIds: state.sessionPriorSeenIds,
    order: displayOrder(),
    now: Date.now(),
    retentionDays: state.settings.retentionDays,
    filtering: filteringEnabled(),
    threading: state.settings.threading !== false,
    combineQuotes: state.settings.combineQuotes !== false,

  });
  state.loadedPosts = result.posts || source;
  state.posts = withoutDropped(state.loadedPosts, result.dropped);
  state.items = result.items;
  state.droppedCount = result.dropped.length;
  return result.dropped.length;
}

function plural(count, word) {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

const ADVANCED_LABELS = {
  filtering: "Filter already-seen posts",
  threading: "Group threads",
  combineQuotes: "Combine quotes / replies",
};

/**
 * Change one Advanced toggle (filtering, threading, combineQuotes).
 * Each is persisted in chrome.storage.local "xfr-settings" like sidebar and
 * sortOrder, and each is independent of the other two. The current batch is
 * rebuilt in place from the posts it loaded, without fetching or changing
 * seen records or the caught-up watermark.
 */
async function setAdvancedOption(key, enabled) {
  if (!(key in ADVANCED_LABELS)) return;
  const next = Boolean(enabled);
  state.settings = normalizeSettings({ ...state.settings, [key]: next });
  await localSet({ "xfr-settings": state.settings });
  state.advancedOpen = true;
  const source = loadedSourcePosts();
  await refilterLoaded();
  const label = ADVANCED_LABELS[key];
  if (key === "filtering" && source.length && state.batchId) {
    if (!next) {
      state.statusText = `${label} off. Showing all ${plural(state.loadedPosts.length, "loaded post")}, including ones already seen.`;
    } else {
      const hidden = state.loadedPosts.length - state.posts.length;
      state.statusText = hidden > 0
        ? `${label} on. Hid ${plural(hidden, "post")} already seen.`
        : `${label} on. Already-seen posts and plain reposts are hidden.`;
    }
  } else {
    state.statusText = `${label} ${next ? "on" : "off"}.`;
  }
  if (state.items.length) state.caughtUp = false;
  render("advanced");
}

async function toggleSort() {
  if (isRankedView(state.view)) {
    state.rankedOrder = nextRankedOrder(state.rankedOrder);
    if (loadedSourcePosts().length && state.batchId) {
      const seenRecords = state.store ? await state.store.allSeen() : [];
      const result = transformTimeline({
        posts: loadedSourcePosts(),
        seenRecords,
        batchId: state.batchId,
        priorSeenIds: state.sessionPriorSeenIds,
        order: state.rankedOrder === "ranked" ? "ranked" : state.rankedOrder,
        now: Date.now(),
        retentionDays: state.settings.retentionDays,
        filtering: filteringEnabled(),
        threading: state.settings.threading !== false,
        combineQuotes: state.settings.combineQuotes !== false,

      });
      state.items = result.items;
    }
    render("sort");
    return;
  }
  state.settings = {
    ...state.settings,
    sortOrder: state.settings.sortOrder === "newest" ? "oldest" : "newest",
  };
  state.items = sortItems(state.items, state.settings.sortOrder);
  await localSet({ "xfr-settings": state.settings });
  render("sort");
}

async function setRetention(days) {
  state.settings = normalizeSettings({ ...state.settings, retentionDays: days });
  await localSet({ "xfr-settings": state.settings });
  if (state.store) {
    try {
      await pruneStore(state.store, Date.now(), state.settings.retentionDays);
    } catch {
      /* ignore */
    }
  }
  if (loadedSourcePosts().length && state.batchId) {
    const seenRecords = await state.store.allSeen();
    const result = transformTimeline({
      posts: loadedSourcePosts(),
      seenRecords,
      batchId: state.batchId,
      priorSeenIds: state.sessionPriorSeenIds,
      order: displayOrder(),
      now: Date.now(),
      retentionDays: state.settings.retentionDays,
      filtering: filteringEnabled(),
      threading: state.settings.threading !== false,
      combineQuotes: state.settings.combineQuotes !== false,

    });
    state.loadedPosts = result.posts || loadedSourcePosts();
    state.posts = withoutDropped(state.loadedPosts, result.dropped);
    state.items = result.items;
    state.droppedCount = result.dropped.length;
  }
  render();
}

async function setInitialWindow(hours) {
  state.settings = normalizeSettings({ ...state.settings, initialWindowHours: hours });
  await localSet({ "xfr-settings": state.settings });
  render();
}

async function resetWatermark() {
  state.watermark = null;
  state.floor = null;
  state.until = null;
  state.posts = [];
  state.loadedPosts = [];
  state.items = [];
  state.batchId = null;
  state.sessionPriorSeenIds = null;
  state.droppedCount = 0;
  await setWatermark(null);
  state.statusText = "Caught-up time cleared. The next pull uses the first-window length.";
  state.errorText = "";
  render();
}

async function clearSignatures() {
  state.signatures = {};
  state.bundleIds = {};
  state.featureOverlay = null;
  refreshCsrf();
  const csrf = state.auth.csrfToken;
  state.auth = { csrfToken: csrf || null };
  await localRemove(["xfr-signatures", "xfr-auth", "xfr-bundle"]);
  state.statusText = "Saved signatures cleared.";
  render();
}

async function scanAndReport() {
  state.errorText = "";
  state.statusText = "Scanning X's scripts…";
  render();
  const { found, scanned } = await scanBundles();
  state.statusText = found.HomeLatestTimeline
    ? `Found the Following query id in X's scripts (${scanned} scanned).`
    : `Scanned ${scanned} scripts and did not find a Following query id. Open the Following tab and scroll once.`;
  render();
}

async function scanBundles() {
  let urls = [];
  try {
    const listed = await callPage("list-scripts", {}, 8000);
    urls = listed.urls || [];
  } catch {
    urls = [];
  }
  if (urls.length === 0) {
    try {
      const html = await fetch(window.location.href, { credentials: "include" }).then((response) => response.text());
      urls = extractScriptUrls(html);
      absorbFeatures(extractFeatureFlags(html));
    } catch {
      /* the page can refuse the reread */
    }
  }
  const found = {};
  let scanned = 0;
  const ordered = [...urls].sort((a, b) => scoreScript(b) - scoreScript(a));
  for (const url of ordered.slice(0, 40)) {
    try {
      const source = await fetch(url).then((response) => response.text());
      const operations = extractOperationsFromBundle(source);
      for (const [name, id] of Object.entries(operations)) {
        if (!found[name]) found[name] = id;
      }
      absorbFeatures(extractFeatureFlags(source));
      scanned += 1;
      if (TRACKED_OPERATIONS.every((name) => found[name])) break;
    } catch {
      /* try the next bundle */
    }
  }
  state.bundleIds = { ...state.bundleIds, ...found };
  await localSet({
    "xfr-bundle": { ids: state.bundleIds, features: state.featureOverlay },
  });
  return { found: state.bundleIds, scanned };
}

function scoreScript(url) {
  return /main|bundle|loader/i.test(url) ? 1 : 0;
}

function absorbFeatures(extracted) {
  const overlay = overlayKnownFeatures(state.featureOverlay || { ...FALLBACK_FEATURES }, extracted);
  if (overlay.changed || !state.featureOverlay) state.featureOverlay = overlay.features;
}

async function rememberSignature(operationName, signature) {
  state.signatures = {
    ...state.signatures,
    [operationName]: {
      queryId: signature.queryId,
      features: signature.features,
      variables: signature.variables,
      fieldToggles: signature.fieldToggles,
      method: signature.method,
      source: signature.source || "live",
      capturedAt: Date.now(),
    },
  };
  await persistSignatures();
}

async function setWatermark(value) {
  state.watermark = Number.isFinite(value) ? value : null;
  await localSet({ "xfr-meta": { watermark: state.watermark } });
}

let persistTimer = 0;
function persistSoon() {
  window.clearTimeout(persistTimer);
  persistTimer = window.setTimeout(() => {
    void persistSignatures();
  }, 300);
}

async function persistSignatures() {
  await localSet({
    "xfr-signatures": state.signatures,
    "xfr-auth": {
      authorization: state.auth.authorization || null,
      authorizationSource: state.auth.authorizationSource || null,
      authType: state.auth.authType || null,
      language: state.auth.language || null,
    },
  });
}

function callPage(type, payload, timeout = 45000) {
  const id = `xfr-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      window.removeEventListener("message", onMessage);
      reject(new Error("x.com did not answer the reader. Reload the tab and try again."));
    }, timeout);
    function onMessage(event) {
      if (event.source !== window) return;
      const data = event.data;
      if (!data || data.source !== "xfr-page" || data.id !== id) return;
      window.clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      if (data.ok === false && data.error && data.status == null) reject(new Error(data.error));
      else resolve(data);
    }
    window.addEventListener("message", onMessage);
    window.postMessage({ source: "xfr-content", type, id, ...payload }, window.location.origin);
  });
}

function localGet(keys) {
  return new Promise((resolve) => {
    if (!globalThis.chrome?.storage?.local) {
      resolve({});
      return;
    }
    chrome.storage.local.get(keys, (items) => resolve(items || {}));
  });
}

function localSet(items) {
  return new Promise((resolve) => {
    if (!globalThis.chrome?.storage?.local) {
      resolve();
      return;
    }
    chrome.storage.local.set(items, () => resolve());
  });
}

function localRemove(keys) {
  return new Promise((resolve) => {
    if (!globalThis.chrome?.storage?.local) {
      resolve();
      return;
    }
    chrome.storage.local.remove(keys, () => resolve());
  });
}
