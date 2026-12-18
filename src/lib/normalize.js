import { parseTwitterDate, snowflakeToMs } from "./time.js";
import { safeMediaUrl } from "./text.js";
import { linksFromResult } from "./links.js";

const MAX_QUOTE_DEPTH = 2;

function emptyUser() {
  return { id: "", screenName: "", name: "", avatar: "" };
}

function looksLikeTweet(value) {
  return Boolean(value && (value.rest_id || value.legacy?.full_text || value.legacy?.text || value.legacy?.id_str));
}

/**
 * Peel visibility wrappers down to the tweet.
 * X sometimes nests the real tweet at `.tweet` and puts a different rest_id
 * on the wrapper, with or without a TweetWithVisibilityResults typename.
 */
export function unwrapTweetResult(result) {
  let current = result;
  const seen = new Set();
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    const inner = current.tweet;
    const namedVisibility = current.__typename === "TweetWithVisibilityResults" && looksLikeTweet(inner);
    const anonymousVisibility =
      looksLikeTweet(inner) &&
      !current.legacy?.full_text &&
      !current.legacy?.text &&
      (inner.rest_id || inner.legacy?.id_str);
    if (namedVisibility || anonymousVisibility) {
      current = inner;
      continue;
    }
    break;
  }
  return current && typeof current === "object" ? current : null;
}

function collectIds(values) {
  const ids = [];
  const seen = new Set();
  for (const value of values) {
    if (value == null || value === "") continue;
    const id = String(value);
    if (seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

export function userFromResult(tweetResult) {
  const user =
    tweetResult?.core?.user_results?.result ||
    tweetResult?.author?.user_results?.result ||
    null;
  if (!user || user.__typename === "UserUnavailable") return emptyUser();
  const legacy = user.legacy || {};
  const core = user.core || {};
  return {
    id: String(user.rest_id || legacy.id_str || ""),
    screenName: legacy.screen_name || core.screen_name || "",
    name: legacy.name || core.name || "",
    avatar: legacy.profile_image_url_https || user.avatar?.image_url || "",
  };
}

export function textFromResult(tweetResult) {
  const note =
    tweetResult?.note_tweet?.note_tweet_results?.result?.text ||
    tweetResult?.note_tweet?.note_tweet_results?.result?.note_tweet?.text ||
    "";
  if (typeof note === "string" && note.length > 0) return note;
  const full = tweetResult?.legacy?.full_text ?? tweetResult?.legacy?.text ?? "";
  return typeof full === "string" ? full : "";
}

function bestVideoUrl(entity) {
  const variants = entity?.video_info?.variants || [];
  const mp4s = variants
    .filter((variant) => variant?.content_type === "video/mp4" && variant.url)
    .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
  if (!mp4s.length) return null;
  return safeMediaUrl(mp4s[0].url);
}

function mediaFromEntity(entity) {
  if (!entity || typeof entity !== "object") return null;
  const type = entity.type || "photo";
  const preview = safeMediaUrl(entity.media_url_https || entity.media_url || "");
  let url = preview;
  if (type === "video" || type === "animated_gif") {
    const playable = bestVideoUrl(entity);
    if (playable) url = playable;
  }
  if (!url && !preview) return null;
  return {
    type,
    url: url || preview,
    previewUrl: preview || url,
    width: entity.original_info?.width || entity.sizes?.large?.w || null,
    height: entity.original_info?.height || entity.sizes?.large?.h || null,
    alt: typeof entity.ext_alt_text === "string" ? entity.ext_alt_text : "",
  };
}

export function mediaFromResult(tweetResult) {
  const entities =
    tweetResult?.legacy?.extended_entities?.media ||
    tweetResult?.legacy?.entities?.media ||
    [];
  if (!Array.isArray(entities)) return [];
  return entities.map(mediaFromEntity).filter(Boolean);
}

function metricsFrom(legacy, tweetResult) {
  return {
    replies: Number(legacy?.reply_count) || 0,
    reposts: Number(legacy?.retweet_count) || 0,
    likes: Number(legacy?.favorite_count) || 0,
    views: Number(tweetResult?.views?.count) || 0,
  };
}

function quotedIdFrom(legacy, quotedResult) {
  if (quotedResult?.rest_id) return String(quotedResult.rest_id);
  if (legacy?.quoted_status_id_str) return String(legacy.quoted_status_id_str);
  if (legacy?.quoted_status_id != null) return String(legacy.quoted_status_id);
  return null;
}

function snapshotQuoted(post) {
  if (!post) return null;
  return {
    id: post.id,
    text: post.text,
    author: post.author,
    media: post.media,
    links: Array.isArray(post.links) ? post.links : [],
    createdAt: post.contentCreatedAt ?? post.createdAt,
    metrics: post.metrics,
    liked: post.liked,
    kind: post.kind,
  };
}

/**
 * Normalize one timeline tweet result into the reader's post shape.
 * Plain reposts keep the underlying post's id (so dedupe can match it)
 * and record who reposted it. Quote tweets keep their own id and an
 * embedded quoted post of one level.
 */
export function normalizeRawTweet(result, depth = 0) {
  const tweet = unwrapTweetResult(result);
  if (!tweet) return null;
  if (tweet.__typename === "TweetTombstone" || tweet.__typename === "TweetUnavailable") {
    return null;
  }

  const legacy = tweet.legacy || {};
  const retweetRaw =
    legacy.retweeted_status_result?.result || tweet.retweeted_status_result?.result || null;
  if (retweetRaw) {
    const inner = normalizeRawTweet(retweetRaw, depth);
    if (!inner) return null;
    const repostTime =
      parseTwitterDate(legacy.created_at) ?? snowflakeToMs(tweet.rest_id) ?? inner.createdAt;
    const sourceId = String(tweet.rest_id || legacy.id_str || inner.id);
    // retweeted_status_id_str is the canonical underlying post. The nested
    // result sometimes carries a visibility-wrapper id instead.
    const canonical = String(legacy.retweeted_status_id_str || inner.id);
    const aliasIds = collectIds([
      inner.id,
      ...(inner.aliasIds || []),
      legacy.retweeted_status_id_str,
      retweetRaw.rest_id,
      retweetRaw.legacy?.id_str,
      retweetRaw.tweet?.rest_id,
    ]).filter((id) => id !== canonical && id !== sourceId);
    return {
      ...inner,
      id: canonical,
      aliasIds,
      sourceId,
      repostedBy: userFromResult(tweet),
      createdAt: repostTime,
      contentCreatedAt: inner.contentCreatedAt ?? inner.createdAt,
    };
  }

  const id = String(tweet.rest_id || legacy.id_str || "");
  if (!id) return null;
  const createdAt = parseTwitterDate(legacy.created_at) ?? snowflakeToMs(id);
  if (!Number.isFinite(createdAt)) return null;

  const quotedRaw = tweet.quoted_status_result?.result || legacy.quoted_status_result?.result || null;
  const quotedUnwrapped = quotedRaw ? unwrapTweetResult(quotedRaw) : null;
  const quotedWrapperId =
    quotedRaw?.rest_id && quotedRaw !== quotedUnwrapped ? String(quotedRaw.rest_id) : null;
  const quotedFromLegacy = legacy.quoted_status_id_str ? String(legacy.quoted_status_id_str) : null;
  let quotedPostId = quotedFromLegacy || quotedIdFrom(legacy, quotedUnwrapped);
  const isQuote = Boolean(legacy.is_quote_status || quotedPostId);
  let quotedPost = null;
  if (isQuote && quotedUnwrapped && depth < MAX_QUOTE_DEPTH) {
    const unavailable =
      quotedUnwrapped.__typename === "TweetTombstone" ||
      quotedUnwrapped.__typename === "TweetUnavailable";
    if (!unavailable) {
      quotedPost = snapshotQuoted(normalizeRawTweet(quotedUnwrapped, depth + 1));
    }
  }
  if (quotedPost && quotedFromLegacy && quotedPost.id !== quotedFromLegacy) {
    quotedPost = {
      ...quotedPost,
      id: quotedFromLegacy,
      aliasIds: collectIds([quotedPost.id, ...(quotedPost.aliasIds || [])]).filter((alias) => alias !== quotedFromLegacy),
    };
  }
  if (quotedPost && quotedWrapperId && quotedWrapperId !== quotedPost.id) {
    quotedPost = {
      ...quotedPost,
      aliasIds: collectIds([...(quotedPost.aliasIds || []), quotedWrapperId]).filter((alias) => alias !== quotedPost.id),
    };
  }
  if (quotedPost?.id) quotedPostId = quotedPost.id;

  const quotedIds = [
    quotedPost?.id,
    quotedPostId,
    quotedFromLegacy,
    quotedWrapperId,
    ...(quotedPost?.aliasIds || []),
  ];
  const linked = linksFromResult(tweet, { text: textFromResult(tweet), quotedIds });

  return {
    id,
    sourceId: id,
    aliasIds: [],
    kind: isQuote && (quotedPostId || quotedPost) ? "quote" : "original",
    createdAt,
    contentCreatedAt: createdAt,
    text: linked.text,
    links: linked.links,
    author: userFromResult(tweet),
    media: mediaFromResult(tweet),
    metrics: metricsFrom(legacy, tweet),
    liked: Boolean(legacy.favorited),
    repostedBy: null,
    quotedPostId: isQuote ? quotedPost?.id || quotedPostId || null : null,
    quotedPost: isQuote ? quotedPost : null,
    replyToStatusId: legacyId(legacy.in_reply_to_status_id_str, legacy.in_reply_to_status_id),
    replyToUserId: legacyId(legacy.in_reply_to_user_id_str, legacy.in_reply_to_user_id),
    replyToScreenName: legacy.in_reply_to_screen_name ? String(legacy.in_reply_to_screen_name) : null,
    conversationId: legacyId(legacy.conversation_id_str, null),
  };
}

function legacyId(primary, fallback) {
  if (primary != null && primary !== "") return String(primary);
  if (fallback != null && fallback !== "") return String(fallback);
  return null;
}
