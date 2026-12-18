import { safeHttpUrl, safeMediaUrl } from "./text.js";

/**
 * Link summaries from X's own timeline data.
 *
 * X wraps every link in a post as https://t.co/..., and the stored text keeps
 * that short form. X's response also carries, per link, the expanded and
 * display URLs (legacy.entities.urls, plus entity_set.urls for long posts),
 * and often a link card (title, description, domain). Everything here is read
 * from that captured response; nothing is fetched from the linked sites.
 */

const MAX_LINKS = 6;
const MAX_TITLE = 200;
const MAX_DESCRIPTION = 400;
const MAX_URL_LABEL = 90;

const X_HOSTS = new Set([
  "x.com",
  "www.x.com",
  "mobile.x.com",
  "twitter.com",
  "www.twitter.com",
  "mobile.twitter.com",
  "m.twitter.com",
]);

function cleanText(value, max) {
  if (typeof value !== "string") return "";
  const text = value.replace(/\s+/g, " ").trim();
  if (text.length <= max) return text;
  return text.slice(0, max - 1).trimEnd() + "\u2026";
}

function parseUrl(url) {
  const safe = safeHttpUrl(typeof url === "string" ? url.trim() : "");
  if (!safe) return null;
  try {
    return new URL(safe);
  } catch {
    return null;
  }
}

export function isTcoUrl(url) {
  const parsed = parseUrl(url);
  return Boolean(parsed && parsed.hostname.toLowerCase() === "t.co");
}

function isXHost(parsed) {
  return Boolean(parsed && X_HOSTS.has(parsed.hostname.toLowerCase()));
}

/** "/user/status/123" -> "123", "/i/status/123/photo/1" -> "123", else null. */
function statusIdFromUrl(parsed) {
  if (!isXHost(parsed)) return null;
  const match = parsed.pathname.match(/^\/(?:[^/]+\/status|i\/(?:web\/)?status)\/(\d+)/);
  return match ? match[1] : null;
}

function isMediaPermalink(parsed) {
  return isXHost(parsed) && /\/status\/\d+\/(?:photo|video)\/\d+/.test(parsed.pathname);
}

/** Host without www., plus path and query, shortened for compact display. */
export function displayUrlFor(url) {
  const parsed = parseUrl(url);
  if (!parsed) return "";
  const host = parsed.hostname.replace(/^www\./i, "");
  const path = parsed.pathname === "/" ? "" : parsed.pathname;
  const text = host + path + (parsed.search || "");
  if (text.length <= MAX_URL_LABEL) return text;
  return text.slice(0, MAX_URL_LABEL - 1) + "\u2026";
}

export function domainFor(url) {
  const parsed = parseUrl(url);
  return parsed ? parsed.hostname.replace(/^www\./i, "") : "";
}

function bindingMap(card) {
  const map = new Map();
  const values = card?.legacy?.binding_values ?? card?.binding_values;
  if (Array.isArray(values)) {
    for (const item of values) {
      if (item && typeof item.key === "string") map.set(item.key, item.value || {});
    }
  } else if (values && typeof values === "object") {
    for (const [key, value] of Object.entries(values)) map.set(key, value || {});
  }
  return map;
}

function bindingString(map, key) {
  const value = map.get(key);
  return typeof value?.string_value === "string" ? value.string_value : "";
}

function bindingImage(map, keys) {
  for (const key of keys) {
    const safe = safeMediaUrl(map.get(key)?.image_value?.url);
    if (safe) return safe;
  }
  return null;
}

function componentText(value) {
  if (typeof value === "string") return value;
  if (value && typeof value.content === "string") return value.content;
  return "";
}

/** Link data inside X's stringified unified_card JSON. */
function unifiedCardInfo(json) {
  if (typeof json !== "string" || !json) return null;
  let data;
  try {
    data = JSON.parse(json);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object") return null;
  const components = data.component_objects && typeof data.component_objects === "object" ? data.component_objects : {};
  const destinations =
    data.destination_objects && typeof data.destination_objects === "object" ? data.destination_objects : {};
  const info = { title: "", domain: "", url: "", image: null };
  const ordered = Array.isArray(data.components)
    ? data.components.map((key) => components[key]).filter(Boolean)
    : Object.values(components);
  let destinationKey = null;
  for (const component of ordered) {
    const detail = component?.data;
    if (!detail || typeof detail !== "object") continue;
    if (!info.title && componentText(detail.title)) info.title = componentText(detail.title);
    if (!info.domain && componentText(detail.subtitle)) info.domain = componentText(detail.subtitle);
    if (!destinationKey && typeof detail.destination === "string") destinationKey = detail.destination;
  }
  const destination = (destinationKey && destinations[destinationKey]) || Object.values(destinations)[0];
  const urlData = destination?.data?.url_data;
  if (urlData && typeof urlData.url === "string") info.url = urlData.url;
  if (!info.domain && urlData && typeof urlData.vanity === "string") info.domain = urlData.vanity;
  for (const component of Object.values(components)) {
    const mediaId = component?.data?.id;
    const media = mediaId && data.media_entities ? data.media_entities[mediaId] : null;
    const safe = safeMediaUrl(media?.media_url_https);
    if (safe) {
      info.image = safe;
      break;
    }
  }
  if (!info.title && !info.url) return null;
  return info;
}

/** Summary of tweet.card, or null when the post has no card with a title or description. */
export function cardFromResult(tweet) {
  const card = tweet?.card;
  if (!card || typeof card !== "object") return null;
  const map = bindingMap(card);
  const info = {
    name: String(card.legacy?.name || card.name || ""),
    title: bindingString(map, "title"),
    description: bindingString(map, "description"),
    domain: bindingString(map, "domain") || bindingString(map, "vanity_url"),
    cardUrl:
      bindingString(map, "card_url") ||
      (typeof card.legacy?.url === "string" ? card.legacy.url : "") ||
      (typeof card.url === "string" ? card.url : ""),
    image: bindingImage(map, [
      "summary_photo_image_large",
      "photo_image_full_size_large",
      "thumbnail_image_large",
      "summary_photo_image",
      "thumbnail_image",
      "player_image_large",
      "player_image",
    ]),
  };
  const unified = unifiedCardInfo(bindingString(map, "unified_card"));
  if (unified) {
    if (!info.title) info.title = unified.title;
    if (!info.domain) info.domain = unified.domain;
    if (!info.cardUrl && unified.url) info.cardUrl = unified.url;
    if (!info.image) info.image = unified.image;
  }
  if (!info.title && !info.description) return null;
  return info;
}

function articleFromResult(tweet, id) {
  const article = tweet?.article?.article_results?.result;
  if (!article || typeof article !== "object") return null;
  const title = typeof article.title === "string" ? article.title : "";
  const preview = typeof article.preview_text === "string" ? article.preview_text : "";
  if (!title && !preview) return null;
  return {
    url: id ? "https://x.com/i/article/" + id : "",
    title,
    description: preview,
    image: safeMediaUrl(
      article.cover_media?.media_info?.original_img_url || article.cover_media?.media_info?.media_url_https,
    ),
  };
}

function urlEntitiesFromResult(tweet) {
  const legacyUrls = Array.isArray(tweet?.legacy?.entities?.urls) ? tweet.legacy.entities.urls : [];
  const note = tweet?.note_tweet?.note_tweet_results?.result;
  const noteUrls = [note?.entity_set?.urls, note?.note_tweet?.entity_set?.urls].find(Array.isArray) || [];
  const out = [];
  const seen = new Set();
  for (const entity of [...legacyUrls, ...noteUrls]) {
    if (!entity || typeof entity !== "object" || typeof entity.url !== "string") continue;
    if (seen.has(entity.url)) continue;
    seen.add(entity.url);
    out.push(entity);
  }
  return out;
}

function mediaTcoUrls(tweet) {
  const media = [
    ...(Array.isArray(tweet?.legacy?.extended_entities?.media) ? tweet.legacy.extended_entities.media : []),
    ...(Array.isArray(tweet?.legacy?.entities?.media) ? tweet.legacy.entities.media : []),
  ];
  return new Set(media.map((item) => item?.url).filter((url) => typeof url === "string"));
}

function expandedOf(entity) {
  const candidates = [entity?.unwound?.url, entity?.expanded_url, entity?.url];
  for (const candidate of candidates) {
    const safe = safeHttpUrl(candidate);
    if (safe && !isTcoUrl(safe)) return safe;
  }
  for (const candidate of candidates) {
    const safe = safeHttpUrl(candidate);
    if (safe) return safe;
  }
  return null;
}

function newLink(url, display) {
  return {
    url,
    display: display || displayUrlFor(url),
    domain: domainFor(url),
    title: "",
    description: "",
    image: null,
    kind: "link",
  };
}

/**
 * Links for one tweet result plus the text to display, with t.co links
 * replaced by their readable display form and trailing media/quote links
 * removed (as X hides them too).
 */
export function linksFromResult(tweet, { text = "", quotedIds = [] } = {}) {
  const entities = urlEntitiesFromResult(tweet);
  const mediaTco = mediaTcoUrls(tweet);
  const quoteIds = new Set(quotedIds.filter(Boolean).map(String));
  const permalink = tweet?.legacy?.quoted_status_permalink;
  const quoteTco = new Set();
  if (typeof permalink?.url === "string") quoteTco.add(permalink.url);
  if (typeof permalink?.expanded === "string") {
    const id = statusIdFromUrl(parseUrl(permalink.expanded));
    if (id) quoteIds.add(id);
  }

  const byShort = new Map();
  const links = [];
  const hiddenShort = [];
  const replacements = [];

  const isHiddenTarget = (short, expanded) => {
    if (short && (mediaTco.has(short) || quoteTco.has(short))) return true;
    const parsed = parseUrl(expanded);
    if (!parsed) return false;
    const statusId = statusIdFromUrl(parsed);
    if (statusId && quoteIds.has(statusId)) return true;
    return isMediaPermalink(parsed);
  };

  for (const entity of entities) {
    const short = entity.url;
    const expanded = expandedOf(entity);
    const hidden = isHiddenTarget(short, expanded);
    const display =
      typeof entity.display_url === "string" && entity.display_url
        ? entity.display_url
        : displayUrlFor(expanded || short);
    byShort.set(short, { expanded, display, hidden });
    if (hidden) {
      hiddenShort.push(short);
      continue;
    }
    if (!expanded) continue;
    links.push({ ...newLink(expanded, display), short });
    if (display && display !== short) replacements.push({ short, display });
  }

  // Links typed out in full (rare, but possible) still get a summary strip.
  // Bare t.co links without an entity cannot be resolved, so they are left.
  const known = new Set(byShort.keys());
  for (const match of String(text || "").matchAll(/https?:\/\/[^\s]+/g)) {
    const token = match[0].replace(/[),.;!?]+$/g, "");
    if (known.has(token) || isTcoUrl(token)) continue;
    known.add(token);
    const safe = safeHttpUrl(token);
    if (!safe || isHiddenTarget(null, safe)) continue;
    if (links.some((link) => link.url === safe)) continue;
    links.push({ ...newLink(safe), short: token });
  }

  const card = cardFromResult(tweet);
  if (card) {
    const cardInfo = card.cardUrl ? byShort.get(card.cardUrl) : null;
    const resolvedCardUrl = cardInfo?.expanded || (card.cardUrl ? expandedOf({ expanded_url: card.cardUrl }) : null);
    let target = null;
    let skip = false;
    if (card.cardUrl) {
      target = links.find((link) => link.short === card.cardUrl || (resolvedCardUrl && link.url === resolvedCardUrl)) || null;
      if (!target) {
        if (cardInfo?.hidden || isHiddenTarget(card.cardUrl, resolvedCardUrl)) skip = true;
        else if (resolvedCardUrl && !isTcoUrl(resolvedCardUrl)) {
          target = { ...newLink(resolvedCardUrl, cardInfo?.display), short: card.cardUrl };
          links.push(target);
        }
      }
    }
    if (!target && !skip) {
      target =
        links.find((link) => link.kind === "link" && !isXHost(parseUrl(link.url))) ||
        links.find((link) => link.kind === "link") ||
        null;
    }
    if (target) {
      target.title = cleanText(card.title, MAX_TITLE);
      target.description = cleanText(card.description, MAX_DESCRIPTION);
      if (card.domain && !/^https?:/i.test(card.domain)) target.domain = cleanText(card.domain, 80).replace(/^www\./i, "");
      target.image = card.image;
      target.kind = "card";
    }
  }

  // Media and quoted-post permalink t.co links are usually not listed in
  // entities.urls, so hide them from the text directly.
  for (const short of [...mediaTco, ...quoteTco]) {
    if (!hiddenShort.includes(short)) hiddenShort.push(short);
  }

  const article = articleFromResult(tweet, tweet?.rest_id || tweet?.legacy?.id_str);
  if (article && safeHttpUrl(article.url)) {
    let target = links.find((link) => /\/i\/article\//.test(link.url));
    if (!target) {
      target = { ...newLink(article.url, "X Article") };
      links.push(target);
    }
    target.title = cleanText(article.title, MAX_TITLE);
    target.description = cleanText(article.description, MAX_DESCRIPTION);
    target.display = "X Article";
    target.domain = "x.com";
    target.kind = "article";
    if (!target.image) target.image = article.image;
  }

  const cleaned = links.slice(0, MAX_LINKS).map(({ short, ...link }) => link);

  let displayText = typeof text === "string" ? text : "";
  for (const { short, display } of replacements) displayText = displayText.split(short).join(display);
  for (const short of hiddenShort) displayText = displayText.split(short).join("");
  if (hiddenShort.length) {
    displayText = displayText.replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").trimEnd();
  }

  return { links: cleaned, text: displayText };
}

/** Well-formed link summaries only (defensive, e.g. for saved sessions). */
export function sanitizeLinks(links) {
  if (!Array.isArray(links)) return [];
  return links
    .filter((link) => link && typeof link === "object" && safeHttpUrl(link.url))
    .slice(0, MAX_LINKS)
    .map((link) => ({
      url: safeHttpUrl(link.url),
      display: typeof link.display === "string" ? link.display : displayUrlFor(link.url),
      domain: typeof link.domain === "string" ? link.domain : domainFor(link.url),
      title: typeof link.title === "string" ? link.title : "",
      description: typeof link.description === "string" ? link.description : "",
      image: safeMediaUrl(link.image),
      kind: typeof link.kind === "string" ? link.kind : "link",
    }));
}
