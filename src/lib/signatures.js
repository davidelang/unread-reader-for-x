/**
 * X rotates GraphQL query ids. These November 2026 values are only a
 * last resort after live traffic and a script-bundle scan both miss.
 * They come from the public twitter-openapi placeholder snapshot.
 */
export const FALLBACK_QUERY_IDS = {
  HomeLatestTimeline: "IVA5BUbeYPTrpYekQH7jiA",
  HomeTimeline: "gAjp1FPX2H4BOg7InW6LUA",
  FavoriteTweet: "lI07N6Otwv1PhnEgXILM7A",
  UnfavoriteTweet: "ZYKSe-w7KEslx3JhSIk5LA",
  CreateTweet: "wR5Z_lEibLvkew3tF9w-Sg",
  // Same November 2026 twitter-openapi snapshot as CreateTweet.
  CreateNoteTweet: "_eeuQKX1-VyRP_ROM-GN7g",
};

export const TRACKED_OPERATIONS = [
  "HomeLatestTimeline",
  "HomeTimeline",
  "FavoriteTweet",
  "UnfavoriteTweet",
  "CreateTweet",
  "CreateNoteTweet",
];

/** Public web-client bearer shipped in x.com's JavaScript. Not a user token. */
export const PUBLIC_BEARER =
  "AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA";

export const FALLBACK_FEATURES = {
  rweb_video_screen_enabled: false,
  rweb_cashtags_enabled: true,
  profile_label_improvements_pcf_label_in_post_enabled: true,
  responsive_web_profile_redirect_enabled: true,
  rweb_tipjar_consumption_enabled: false,
  verified_phone_label_enabled: false,
  creator_subscriptions_tweet_preview_api_enabled: true,
  responsive_web_graphql_timeline_navigation_enabled: true,
  premium_content_api_read_enabled: false,
  communities_web_enable_tweet_community_results_fetch: true,
  c9s_tweet_anatomy_moderator_badge_enabled: true,
  responsive_web_grok_analyze_button_fetch_trends_enabled: false,
  responsive_web_grok_analyze_post_followups_enabled: true,
  rweb_cashtags_composer_attachment_enabled: true,
  responsive_web_jetfuel_frame: true,
  rweb_sports_post_context_enabled: true,
  x_elections_post_context_enabled: true,
  responsive_web_grok_share_attachment_enabled: true,
  responsive_web_grok_annotations_enabled: true,
  articles_preview_enabled: true,
  responsive_web_edit_tweet_api_enabled: true,
  rweb_conversational_replies_downvote_enabled: false,
  graphql_is_translatable_rweb_tweet_is_translatable_enabled: true,
  view_counts_everywhere_api_enabled: true,
  longform_notetweets_consumption_enabled: true,
  responsive_web_twitter_article_tweet_consumption_enabled: true,
  content_disclosure_indicator_enabled: true,
  content_disclosure_ai_generated_indicator_enabled: true,
  responsive_web_grok_show_grok_translated_post: true,
  responsive_web_grok_analysis_button_from_backend: true,
  post_ctas_fetch_enabled: true,
  freedom_of_speech_not_reach_fetch_enabled: true,
  standardized_nudges_misinfo: true,
  tweet_with_visibility_results_prefer_gql_limited_actions_policy_enabled: true,
  longform_notetweets_rich_text_read_enabled: true,
  longform_notetweets_inline_media_enabled: false,
  responsive_web_nested_quote_preview_enabled: true,
  responsive_web_grok_image_annotation_enabled: true,
  responsive_web_grok_imagine_annotation_enabled: true,
  responsive_web_made_on_x_label_enabled: false,
  responsive_web_grok_community_note_auto_translation_is_enabled: true,
  responsive_web_enhance_cards_enabled: false,
};

export const FALLBACK_TIMELINE_VARIABLES = {
  count: 20,
  includePromotedContent: false,
  requestContext: "launch",
  seenTweetIds: [],
  enableRanking: false,
};

export const FALLBACK_FIELD_TOGGLES = { withPayments: false };

/** Variables observed on x.com's GET HomeTimeline. topicIds stay empty until a live capture fills them. */
export const FALLBACK_FOR_YOU_VARIABLES = {
  count: 20,
  includePromotedContent: true,
  requestContext: "launch",
  withCommunity: true,
};

export function fallbackSignature(operationName) {
  const queryId = FALLBACK_QUERY_IDS[operationName];
  if (!queryId) return null;
  const forYou = operationName === "HomeTimeline";
  return {
    queryId,
    operationName,
    method: forYou ? "GET" : "POST",
    features: { ...FALLBACK_FEATURES },
    variables:
      operationName === "HomeLatestTimeline"
        ? { ...FALLBACK_TIMELINE_VARIABLES }
        : forYou
          ? { ...FALLBACK_FOR_YOU_VARIABLES }
          : null,
    fieldToggles: { ...FALLBACK_FIELD_TOGGLES },
    source: "fallback",
  };
}

export function normalizeHeaders(headers) {
  const out = {};
  if (!headers) return out;
  if (typeof Headers !== "undefined" && headers instanceof Headers) {
    headers.forEach((value, key) => {
      out[String(key).toLowerCase()] = value;
    });
    return out;
  }
  if (Array.isArray(headers)) {
    for (const pair of headers) {
      if (!pair) continue;
      out[String(pair[0]).toLowerCase()] = pair[1];
    }
    return out;
  }
  if (typeof headers === "object") {
    for (const [key, value] of Object.entries(headers)) out[key.toLowerCase()] = value;
  }
  return out;
}

function readJson(value) {
  if (value == null || value === "") return null;
  if (typeof value === "object") return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

/** Pull query id, variables, features, and auth headers out of one observed X request. */
export function parseCapturedRequest({ url, method, body, headers }) {
  const rawUrl = typeof url === "string" ? url : url?.url || "";
  let parsed;
  try {
    parsed = new URL(rawUrl, "https://x.com");
  } catch {
    return null;
  }
  const match = parsed.pathname.match(/\/i\/api\/graphql\/([^/]+)\/([^/]+)/);
  if (!match) return null;
  const queryId = decodeURIComponent(match[1]);
  const operationName = decodeURIComponent(match[2]);
  if (!queryId || !operationName) return null;

  let variables = readJson(parsed.searchParams.get("variables"));
  let features = readJson(parsed.searchParams.get("features"));
  let fieldToggles = readJson(parsed.searchParams.get("fieldToggles"));
  const parsedBody = typeof body === "string" ? readJson(body) : body;
  if (parsedBody && typeof parsedBody === "object") {
    if (parsedBody.variables && typeof parsedBody.variables === "object") {
      variables = parsedBody.variables;
    }
    if (parsedBody.features && typeof parsedBody.features === "object") {
      features = parsedBody.features;
    }
    if (parsedBody.fieldToggles && typeof parsedBody.fieldToggles === "object") {
      fieldToggles = parsedBody.fieldToggles;
    }
  }

  const headerMap = normalizeHeaders(headers);
  return {
    queryId,
    operationName,
    method: String(method || "POST").toUpperCase(),
    variables,
    features,
    fieldToggles,
    authorization: headerMap.authorization || null,
    csrfToken: headerMap["x-csrf-token"] || null,
    authType: headerMap["x-twitter-auth-type"] || null,
    language: headerMap["x-twitter-client-language"] || null,
  };
}

export function extractOperationsFromBundle(source) {
  const found = {};
  if (typeof source !== "string" || source.length === 0) return found;
  const assign = (queryId, operationName) => {
    if (!queryId || !operationName || found[operationName]) return;
    found[operationName] = queryId;
  };
  // Stay inside one object so a query id cannot attach to the next operation.
  const queryFirst =
    /queryId:\s*"([A-Za-z0-9_-]{8,})"[^}]{0,160}?operationName:\s*"([A-Za-z][A-Za-z0-9_]*)"/g;
  const nameFirst =
    /operationName:\s*"([A-Za-z][A-Za-z0-9_]*)"[^}]{0,160}?queryId:\s*"([A-Za-z0-9_-]{8,})"/g;
  for (const match of source.matchAll(queryFirst)) assign(match[1], match[2]);
  for (const match of source.matchAll(nameFirst)) assign(match[2], match[1]);
  return found;
}

export function extractScriptUrls(html) {
  if (typeof html !== "string" || html.length === 0) return [];
  const urls = [];
  const pattern = /(?:src|href)=["'](https:\/\/abs\.twimg\.com\/[^"']+\.js)["']/g;
  for (const match of html.matchAll(pattern)) urls.push(match[1]);
  return [...new Set(urls)];
}

export function extractFeatureFlags(source) {
  const flags = {};
  if (typeof source !== "string") return flags;
  const pattern = /"([a-z][a-z0-9_]{8,})":\s*\{\s*"value"\s*:\s*(true|false)/g;
  for (const match of source.matchAll(pattern)) flags[match[1]] = match[2] === "true";
  return flags;
}

/** Update known feature keys from a live dump. Unknown keys are ignored. */
export function overlayKnownFeatures(base, extracted) {
  const features = { ...base };
  let changed = 0;
  for (const key of Object.keys(features)) {
    if (typeof extracted?.[key] === "boolean" && features[key] !== extracted[key]) {
      features[key] = extracted[key];
      changed += 1;
    }
  }
  return { features, changed };
}

/**
 * Prefer a signature captured from X's own traffic, then a query id found
 * in a bundle, then the built-in fallback. Duplicate query ids collapse
 * to the earliest, richer source.
 */
export function signatureCandidates({ live, bundledQueryId, fallback }) {
  const list = [];
  const push = (entry) => {
    if (!entry?.queryId) return;
    list.push(entry);
  };
  if (live?.queryId) {
    push({
      queryId: live.queryId,
      features: live.features || fallback?.features || {},
      variables: live.variables || fallback?.variables || null,
      fieldToggles: live.fieldToggles || fallback?.fieldToggles || null,
      method: live.method || fallback?.method || "POST",
      source: live.source || "live",
    });
  }
  if (bundledQueryId) {
    push({
      queryId: bundledQueryId,
      features: live?.features || fallback?.features || {},
      variables: live?.variables || fallback?.variables || null,
      fieldToggles: live?.fieldToggles || fallback?.fieldToggles || null,
      method: live?.method || fallback?.method || "POST",
      source: "bundle",
    });
  }
  if (fallback?.queryId) {
    push({
      queryId: fallback.queryId,
      features: fallback.features || {},
      variables: fallback.variables || null,
      fieldToggles: fallback.fieldToggles || null,
      method: fallback.method || "POST",
      source: "fallback",
    });
  }
  const seen = new Set();
  return list.filter((entry) => {
    if (seen.has(entry.queryId)) return false;
    seen.add(entry.queryId);
    return true;
  });
}

export async function runWithSignatures(candidates, perform) {
  const attempts = [];
  for (const candidate of candidates || []) {
    const result = await perform(candidate);
    if (result?.ok) return { ok: true, signature: candidate, result, attempts };
    attempts.push({
      source: candidate.source,
      queryId: candidate.queryId,
      status: result?.status ?? null,
      code: result?.code ?? null,
      message: result?.message ?? "",
    });
    if (!result?.retryable) break;
  }
  return { ok: false, signature: null, result: null, attempts };
}

export function mergeCapture(snapshot, parsed, now) {
  const signatures = { ...(snapshot?.signatures || {}) };
  const auth = { ...(snapshot?.auth || {}) };
  if (parsed?.operationName && parsed.queryId) {
    signatures[parsed.operationName] = {
      queryId: parsed.queryId,
      features: parsed.features || null,
      variables: parsed.variables || null,
      fieldToggles: parsed.fieldToggles || null,
      method: parsed.method || "POST",
      source: "live",
      capturedAt: now,
    };
  }
  if (parsed?.authorization) {
    auth.authorization = parsed.authorization;
    auth.authorizationSource = "captured";
  }
  if (parsed?.authType) auth.authType = parsed.authType;
  if (parsed?.language) auth.language = parsed.language;
  if (parsed?.csrfToken) auth.csrfToken = parsed.csrfToken;
  return { signatures, auth };
}

export function describeSignatures(signatures, auth) {
  const statusFor = (operationName) => {
    const row = signatures?.[operationName];
    if (!row?.queryId) return "missing";
    return row.source || "live";
  };
  let authState = "missing";
  if (auth?.authorization) authState = auth.authorizationSource || "captured";
  return {
    timeline: statusFor("HomeLatestTimeline"),
    forYou: statusFor("HomeTimeline"),
    relevant: "missing",
    like: statusFor("FavoriteTweet"),
    unlike: statusFor("UnfavoriteTweet"),
    reply: statusFor("CreateTweet"),
    note: statusFor("CreateNoteTweet"),
    auth: authState,
    csrf: Boolean(auth?.csrfToken),
  };
}

export function resolveAuthorization(auth) {
  if (auth?.authorization) {
    const value = auth.authorization.startsWith("Bearer ")
      ? auth.authorization
      : `Bearer ${auth.authorization}`;
    return { value, source: "captured" };
  }
  return { value: `Bearer ${PUBLIC_BEARER}`, source: "public-fallback" };
}

export function readCookie(cookieString, name) {
  if (!cookieString || !name) return null;
  for (const part of String(cookieString).split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) {
      try {
        return decodeURIComponent(part.slice(eq + 1).trim());
      } catch {
        return part.slice(eq + 1).trim();
      }
    }
  }
  return null;
}
