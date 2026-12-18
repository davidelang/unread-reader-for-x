export function safeHttpUrl(url) {
  if (typeof url !== "string" || url.length === 0) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/** Timeline images and video must come from Twitter's media hosts. */
export function safeMediaUrl(url) {
  if (typeof url !== "string" || url.length === 0) return null;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  const host = parsed.hostname;
  if (host !== "twimg.com" && !host.endsWith(".twimg.com")) return null;
  return parsed.toString();
}

export function biggerAvatar(url) {
  const safe = safeMediaUrl(url);
  if (!safe) return null;
  return safe.replace("_normal.", "_bigger.");
}

function pushText(parts, text) {
  if (!text) return;
  const last = parts[parts.length - 1];
  if (last?.type === "text") last.text += text;
  else parts.push({ type: "text", text });
}

export function linkifyParts(text) {
  if (!text) return [];
  const parts = [];
  const pattern = /https?:\/\/[^\s]+|@[A-Za-z0-9_]{1,15}|#[A-Za-z0-9_]{1,50}/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > last) pushText(parts, text.slice(last, index));
    const token = match[0];
    if (token.startsWith("@")) {
      parts.push({
        type: "link",
        text: token,
        href: `https://x.com/${token.slice(1)}`,
      });
    } else if (token.startsWith("#")) {
      parts.push({
        type: "link",
        text: token,
        href: `https://x.com/hashtag/${encodeURIComponent(token.slice(1))}`,
      });
    } else {
      const trimmed = token.replace(/[),.;!?]+$/g, "");
      const trailing = token.slice(trimmed.length);
      const href = safeHttpUrl(trimmed);
      if (href) parts.push({ type: "link", text: trimmed, href });
      else pushText(parts, trimmed);
      pushText(parts, trailing);
    }
    last = index + token.length;
  }
  if (last < text.length) pushText(parts, text.slice(last));
  return parts;
}

export function formatCount(n) {
  const value = Number(n) || 0;
  const abs = Math.abs(value);
  const sign = value < 0 ? "-" : "";
  if (abs < 1000) return String(value);
  if (abs < 10000) {
    return `${sign}${(abs / 1000).toFixed(1).replace(/\.0$/, "")}K`;
  }
  if (abs < 1_000_000) return `${sign}${Math.round(abs / 1000)}K`;
  return `${sign}${(abs / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

export function statusUrl(screenName, id) {
  if (!id) return null;
  const handle = typeof screenName === "string" && /^[A-Za-z0-9_]{1,15}$/.test(screenName)
    ? screenName
    : "i";
  return `https://x.com/${handle}/status/${id}`;
}

/** Portrait media (rocket photos and similar) should be height-capped until expanded. */
export function isTallMedia(media) {
  const width = Number(media?.width);
  const height = Number(media?.height);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return false;
  return height / width >= 1.15;
}
