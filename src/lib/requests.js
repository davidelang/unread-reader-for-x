import { STANDARD_REPLY_LIMIT, replyLength } from "./actions.js";
import { FALLBACK_FEATURES, FALLBACK_FIELD_TOGGLES } from "./signatures.js";

const NOTE_TWEET_FEATURES = {
  longform_notetweets_creation_enabled: true,
  longform_notetweets_richtext_consumption_enabled: true,
};

function timelineVariables(signature, { cursor, count, ranked, operationName }) {
  const variables = { ...(signature.variables || {}) };
  variables.count = count;
  if (variables.includePromotedContent == null) variables.includePromotedContent = false;
  // For You is already a ranked GET. Adding enableRanking rejects the captured query.
  if (operationName !== "HomeTimeline") {
    if (!ranked) variables.enableRanking = false;
    else if (variables.enableRanking == null) variables.enableRanking = true;
  }
  if (!variables.requestContext) variables.requestContext = "launch";
  if (Array.isArray(variables.seenTweetIds)) variables.seenTweetIds = [];
  if (cursor) variables.cursor = cursor;
  else delete variables.cursor;
  return variables;
}

export function buildTimelineRequest(signature, { cursor = null, count = 20, operationName = "HomeLatestTimeline", ranked = false } = {}) {
  const variables = timelineVariables(signature, { cursor, count, ranked, operationName });
  const features = signature.features || { ...FALLBACK_FEATURES };
  const fieldToggles = signature.fieldToggles || { ...FALLBACK_FIELD_TOGGLES };
  const method = String(signature.method || "POST").toUpperCase();
  const base = `https://x.com/i/api/graphql/${signature.queryId}/${operationName}`;
  if (method === "GET") {
    const url = new URL(base);
    url.searchParams.set("variables", JSON.stringify(variables));
    url.searchParams.set("features", JSON.stringify(features));
    url.searchParams.set("fieldToggles", JSON.stringify(fieldToggles));
    return { method: "GET", url: url.toString(), body: null };
  }
  return {
    method: "POST",
    url: base,
    body: {
      variables,
      features,
      fieldToggles,
      queryId: signature.queryId,
    },
  };
}

export function buildLikeRequest(signature, { tweetId, unlike = false } = {}) {
  const operation = unlike ? "UnfavoriteTweet" : "FavoriteTweet";
  const variables = unlike
    ? { tweet_id: String(tweetId), dark_request: false }
    : { tweet_id: String(tweetId) };
  return {
    method: "POST",
    url: `https://x.com/i/api/graphql/${signature.queryId}/${operation}`,
    body: {
      variables,
      features: signature.features || {},
      queryId: signature.queryId,
    },
  };
}

function replyPayload(signature, { tweetId, text, operation, features }) {
  return {
    method: "POST",
    url: `https://x.com/i/api/graphql/${signature.queryId}/${operation}`,
    body: {
      variables: {
        tweet_text: text,
        reply: {
          in_reply_to_tweet_id: String(tweetId),
          exclude_reply_user_ids: [],
        },
        dark_request: false,
        media: { media_entities: [], possibly_sensitive: false },
        semantic_annotation_ids: [],
        disallowed_reply_options: null,
      },
      features,
      queryId: signature.queryId,
    },
  };
}

/** Replies of 280 characters or fewer use CreateTweet. */
export function buildReplyRequest(signature, { tweetId, text } = {}) {
  return replyPayload(signature, {
    tweetId,
    text,
    operation: "CreateTweet",
    features: signature.features || { ...FALLBACK_FEATURES },
  });
}

/**
 * X's web client sends replies longer than 280 characters as CreateNoteTweet.
 * The reply target is the same shape CreateTweet uses.
 */
export function buildNoteReplyRequest(signature, { tweetId, text } = {}) {
  const features = signature.features
    ? { ...signature.features, ...NOTE_TWEET_FEATURES }
    : { ...FALLBACK_FEATURES, ...NOTE_TWEET_FEATURES };
  return replyPayload(signature, {
    tweetId,
    text,
    operation: "CreateNoteTweet",
    features,
  });
}

export function routeReplyRequest(signature, { tweetId, text } = {}) {
  const build = replyLength(text) > STANDARD_REPLY_LIMIT ? buildNoteReplyRequest : buildReplyRequest;
  return build(signature, { tweetId, text });
}

export function buildAuthHeaders({ authorization, csrfToken, authType, language } = {}) {
  const headers = {
    "content-type": "application/json",
    "x-twitter-active-user": "yes",
    "x-twitter-auth-type": authType || "OAuth2Session",
    "x-twitter-client-language": language || "en",
    "x-xfr-internal": "1",
  };
  if (authorization) headers.authorization = authorization;
  if (csrfToken) headers["x-csrf-token"] = csrfToken;
  return headers;
}

export function interpretGraphqlResponse(status, payload) {
  const errors = Array.isArray(payload?.errors) ? payload.errors : [];
  const errorText = errors
    .map((error) => error?.message)
    .filter(Boolean)
    .join(" ");
  if (status === 404) {
    return {
      ok: false,
      retryable: true,
      code: "query-id",
      message: "X did not recognize this query id. It has likely rotated.",
    };
  }
  if (status === 401 || status === 403) {
    return {
      ok: false,
      retryable: false,
      code: "auth",
      message: "X rejected the session. Reload x.com and confirm you are signed in.",
    };
  }
  if (status === 429) {
    return {
      ok: false,
      retryable: false,
      code: "rate-limit",
      message: "X rate-limited this request. Wait a moment and try again.",
    };
  }
  if (payload == null || typeof payload !== "object") {
    return {
      ok: false,
      retryable: status >= 500,
      code: "bad-json",
      message: "X returned a response that was not JSON.",
    };
  }
  if (errors.length > 0 && payload.data == null) {
    const feature = /feature/i.test(errorText);
    const missingQuery = /query.?id|not found/i.test(errorText);
    return {
      ok: false,
      retryable: feature || missingQuery,
      code: feature ? "features" : missingQuery ? "query-id" : "graphql",
      message: errorText || "X returned an error.",
    };
  }
  if (status >= 200 && status < 300) {
    return { ok: true, retryable: false, code: "ok", message: "" };
  }
  return {
    ok: false,
    retryable: status >= 500,
    code: "http",
    message: `X returned HTTP ${status}.`,
  };
}

export function formatAttemptFailure(attempts) {
  if (!attempts || attempts.length === 0) {
    return "Timeline request failed before a signature could be tried.";
  }
  const last = attempts[attempts.length - 1];
  const tried = attempts
    .map((attempt) => `${attempt.source} ${attempt.code || attempt.status || "error"}`)
    .join(", ");
  const detail = last.message || "Timeline request failed.";
  return `${detail} Tried ${tried}. Open Following and scroll once, or scan X's scripts, then pull again.`;
}
