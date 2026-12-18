const SECRET_KEY = /auth|token|cookie|csrf|bearer|password|secret|cursor|transaction/i;
const MEDIA_URL = /\.(?:jpg|jpeg|png|gif|webp|mp4)(?:$|\?)|twimg\.com|\/media\//i;
const FILTER_HINT = /filter|mute|topic|prefer|feedback|dismiss|grok|home|timeline/i;
const INTEREST_KEY = /topic|interest|category|filter|grok|label|entity|context/i;

function bump(map, key) {
  const label = key == null || key === "" ? "(empty)" : String(key).slice(0, 80);
  map.set(label, (map.get(label) || 0) + 1);
}

function topEntries(map, limit) {
  return [...map.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit);
}

function formatCounts(map, limit) {
  const rows = topEntries(map, limit);
  if (rows.length === 0) return "(none)";
  return rows.map(([key, count]) => `${key} ${count}`).join(", ");
}

function keysOf(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  return Object.keys(value).sort();
}

function shortString(value) {
  if (typeof value !== "string") return null;
  if (value.length > 60 || /bearer\s|ct0=|auth_token/i.test(value)) return null;
  return value;
}

function sample(value) {
  if (value == null || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "string") return shortString(value) ?? `[string ${value.length}]`;
  if (Array.isArray(value)) return `array(${value.length})`;
  const out = {};
  for (const key of Object.keys(value).slice(0, 8)) {
    if (SECRET_KEY.test(key) || /full_text|tweet_text|note_text/i.test(key)) continue;
    const item = value[key];
    if (typeof item === "string") out[key] = shortString(item) ?? `[string ${item.length}]`;
    else if (typeof item === "number" || typeof item === "boolean" || item == null) out[key] = item;
  }
  return out;
}

function walkInterest(node, path, found, seen) {
  if (!node || typeof node !== "object" || found.length >= 30) return;
  if (seen.has(node)) return;
  seen.add(node);
  if (Array.isArray(node)) {
    node.slice(0, 4).forEach((item, index) => walkInterest(item, `${path}[${index}]`, found, seen));
    return;
  }
  for (const [key, value] of Object.entries(node)) {
    if (SECRET_KEY.test(key) || /full_text|tweet_text/i.test(key)) continue;
    const next = path ? `${path}.${key}` : key;
    if (INTEREST_KEY.test(key)) found.push({ path: next, sample: sample(value) });
    if (found.length >= 30) return;
    if (value && typeof value === "object") walkInterest(value, next, found, seen);
  }
}

function domainOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

function entryPieces(entry) {
  const content = entry?.content || {};
  const itemContent = content.itemContent || content.item?.itemContent || {};
  const result = itemContent.tweet_results?.result || itemContent.tweetResult?.result || {};
  const tweet = result.tweet && !result.legacy?.full_text ? result.tweet : result;
  const legacy = tweet.legacy || result.legacy || {};
  return { content, itemContent, result: tweet, legacy };
}

function mediaType(legacy) {
  const media = legacy?.extended_entities?.media || legacy?.entities?.media || [];
  if (!Array.isArray(media) || media.length === 0) return "none";
  return media[0]?.type || "none";
}

function cardName(result, legacy) {
  const name = result?.card?.legacy?.name || result?.card?.name || legacy?.card?.name || "";
  const binding = result?.card?.legacy?.binding_values;
  if (name) return name;
  if (Array.isArray(binding)) {
    const unified = binding.find((item) => /unified_card|card_url/i.test(String(item?.key || "")));
    if (unified) return "unified_card";
  }
  return "";
}

export function pathOnly(url) {
  const raw = String(url || "");
  try {
    const parsed = new URL(raw, "https://x.com");
    return parsed.pathname;
  } catch {
    return raw.split("?")[0];
  }
}

export function isFilterRequest({ url, operationName } = {}) {
  const path = pathOnly(url);
  if (!path || MEDIA_URL.test(String(url || "")) || MEDIA_URL.test(path)) return false;
  return FILTER_HINT.test(operationName || "") || FILTER_HINT.test(path);
}

function readVariables(url, body) {
  let fromBody = null;
  if (body && typeof body === "object") fromBody = body.variables || body;
  if (typeof body === "string" && body) {
    try {
      const parsed = JSON.parse(body);
      fromBody = parsed?.variables || parsed;
    } catch {
      fromBody = null;
    }
  }
  if (!fromBody) {
    try {
      const parsed = new URL(String(url || ""), "https://x.com");
      const raw = parsed.searchParams.get("variables");
      if (raw) fromBody = JSON.parse(raw);
    } catch {
      fromBody = null;
    }
  }
  return fromBody && typeof fromBody === "object" && !Array.isArray(fromBody) ? fromBody : {};
}

function sanitizeArray(value) {
  if (value.length > 20) return `array(${value.length})`;
  const items = [];
  for (const item of value) {
    if (typeof item === "string") {
      if (item.length > 64 || /bearer\s|ct0=|auth_token/i.test(item)) return `array(${value.length})`;
      items.push(item);
    } else if (typeof item === "number" || typeof item === "boolean") {
      items.push(item);
    } else {
      return `array(${value.length})`;
    }
  }
  return items;
}

function sanitizeVariables(variables) {
  const out = {};
  for (const [key, value] of Object.entries(variables || {})) {
    if (SECRET_KEY.test(key) || /full_text|tweet_text|note_text/i.test(key)) continue;
    if (typeof value === "string") {
      const safe = shortString(value);
      if (safe == null) continue;
      out[key] = safe;
    } else if (typeof value === "number" || typeof value === "boolean") {
      out[key] = value;
    } else if (Array.isArray(value)) {
      out[key] = sanitizeArray(value);
    } else if (value && typeof value === "object") {
      out[key] = sanitizeVariables(value);
    }
  }
  return out;
}

/** Sanitized filter/mute/topic request. Returns null when the call is not one of those. */
export function sanitizeFilterRequest({ url, method, body, operationName } = {}) {
  if (!isFilterRequest({ url, operationName })) return null;
  const path = pathOnly(url);
  const operation = operationName || path.split("/").filter(Boolean).pop() || "";
  return {
    operation,
    method: String(method || "GET").toUpperCase(),
    path,
    variables: sanitizeVariables(readVariables(url, body)),
  };
}

function line(label, value) {
  return `${label}: ${value}`;
}

/** Clipboard report of timeline structure. Does not read auth headers or post bodies. */
export function buildTopicMetadataReport({ view, entries, requests } = {}) {
  const list = Array.isArray(entries) ? entries : [];
  const contentKeys = new Set();
  const itemKeys = new Set();
  const resultKeys = new Set();
  const legacyKeys = new Set();
  const socialType = new Map();
  const socialContextType = new Map();
  const socialText = new Map();
  const topicNames = new Map();
  const components = new Map();
  const elements = new Map();
  const injection = new Map();
  const sourceData = { present: 0, absent: 0 };
  const controllerData = { present: 0, absent: 0 };
  const feedbackKeys = { present: 0, absent: 0 };
  const feedbackMeta = { present: 0, absent: 0 };
  const feedbackActions = new Map();
  const communities = new Map();
  const hashtags = new Map();
  const symbols = new Map();
  const domains = new Map();
  const langs = new Map();
  const cards = new Map();
  const media = new Map();
  let quotes = 0;
  let reposts = 0;
  let replies = 0;
  const interest = [];
  const seenNodes = new Set();

  for (const entry of list) {
    const parts = entryPieces(entry);
    for (const key of keysOf(parts.content)) contentKeys.add(key);
    for (const key of keysOf(parts.itemContent)) itemKeys.add(key);
    for (const key of keysOf(parts.result)) resultKeys.add(key);
    for (const key of keysOf(parts.legacy)) legacyKeys.add(key);

    const social = parts.content.socialContext || parts.itemContent.socialContext || parts.result.socialContext;
    if (social && typeof social === "object") {
      bump(socialType, social.type);
      bump(socialContextType, social.contextType);
      if (typeof social.text === "string") bump(socialText, social.text.slice(0, 80));
      const topic = social.topicContext || social.topic;
      if (topic && typeof topic === "object") bump(topicNames, topic.name || topic.topic_name || topic.id);
    }

    const event = parts.content.clientEventInfo || parts.itemContent.clientEventInfo || parts.result.clientEventInfo;
    if (event && typeof event === "object") {
      bump(components, event.component);
      bump(elements, event.element);
      const details = event.details?.timelinesDetails || {};
      bump(injection, details.injectionType);
      if (event.sourceData) sourceData.present += 1;
      else sourceData.absent += 1;
      if (event.controllerData) controllerData.present += 1;
      else controllerData.absent += 1;
    }

    const feedback = parts.content.feedbackInfo || parts.itemContent.feedbackInfo || parts.result.feedbackInfo;
    if (feedback && typeof feedback === "object") {
      if (feedback.feedbackKeys) feedbackKeys.present += 1;
      else feedbackKeys.absent += 1;
      if (feedback.feedbackMetadata) feedbackMeta.present += 1;
      else feedbackMeta.absent += 1;
      const actions = feedback.responseObjects?.feedbackActions || feedback.feedbackActions || [];
      if (Array.isArray(actions)) {
        for (const action of actions) bump(feedbackActions, action?.feedbackType || action?.type || action?.key);
      }
    }

    const community = parts.result.community_results?.result || parts.result.community_results;
    if (community && typeof community === "object") {
      bump(communities, community.name || community.core?.name || community.rest_id);
    }

    const tags = parts.legacy.entities?.hashtags || [];
    if (Array.isArray(tags)) for (const tag of tags) bump(hashtags, tag?.text);
    const cashtags = parts.legacy.entities?.symbols || [];
    if (Array.isArray(cashtags)) for (const tag of cashtags) bump(symbols, tag?.text);
    const urls = parts.legacy.entities?.urls || [];
    if (Array.isArray(urls)) {
      for (const item of urls) {
        const host = domainOf(item?.expanded_url || item?.url || "");
        if (host) bump(domains, host);
      }
    }
    bump(langs, parts.legacy.lang);
    const card = cardName(parts.result, parts.legacy);
    if (card) bump(cards, card);
    bump(media, mediaType(parts.legacy));
    if (parts.legacy.is_quote_status) quotes += 1;
    if (parts.legacy.retweeted_status_result || parts.result.legacy?.retweeted_status_result) reposts += 1;
    if (parts.legacy.in_reply_to_status_id_str) replies += 1;
    walkInterest(entry, "entry", interest, seenNodes);
  }

  const captured = (Array.isArray(requests) ? requests : []).slice(-20).map((request) => {
    const safe = sanitizeFilterRequest(request) || request;
    return `${safe.method || "GET"} ${safe.operation || "-"} ${safe.path || "-"} ${JSON.stringify(safe.variables || {})}`;
  });

  const lines = [
    `Topic metadata view=${view || "unknown"} entries=${list.length}`,
    line("content keys", [...contentKeys].join(", ") || "(none)"),
    line("itemContent keys", [...itemKeys].join(", ") || "(none)"),
    line("result keys", [...resultKeys].join(", ") || "(none)"),
    line("legacy keys", [...legacyKeys].join(", ") || "(none)"),
    line("socialContext.type", formatCounts(socialType, 20)),
    line("socialContext.contextType", formatCounts(socialContextType, 20)),
    line("socialContext.text", formatCounts(socialText, 20)),
    line("topicContext", formatCounts(topicNames, 20)),
    line("clientEventInfo.component", formatCounts(components, 20)),
    line("clientEventInfo.element", formatCounts(elements, 20)),
    line("injectionType", formatCounts(injection, 20)),
    line("sourceData", `present ${sourceData.present}, absent ${sourceData.absent}`),
    line("controllerData", `present ${controllerData.present}, absent ${controllerData.absent}`),
    line("feedbackKeys", `present ${feedbackKeys.present}, absent ${feedbackKeys.absent}`),
    line("feedbackMetadata", `present ${feedbackMeta.present}, absent ${feedbackMeta.absent}`),
    line("feedbackActions", formatCounts(feedbackActions, 20)),
    line("communities", formatCounts(communities, 20)),
    line("hashtags", formatCounts(hashtags, 20)),
    line("symbols", formatCounts(symbols, 10)),
    line("domains", formatCounts(domains, 20)),
    line("lang", formatCounts(langs, 20)),
    line("cards", formatCounts(cards, 20)),
    line("media", formatCounts(media, 10)),
    line("quotes", String(quotes)),
    line("reposts", String(reposts)),
    line("replies", String(replies)),
    "interest keys:",
  ];
  if (interest.length === 0) lines.push("(none)");
  else {
    for (const item of interest.slice(0, 30)) {
      lines.push(`${item.path} ${JSON.stringify(item.sample)}`);
    }
  }
  lines.push("filter requests:");
  if (captured.length === 0) lines.push("(none)");
  else lines.push(...captured);
  return lines.join("\n");
}
