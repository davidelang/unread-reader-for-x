/** First feed item that still intersects the visible area, and how far it sits below the feed top. */
export function captureScrollAnchor(feed) {
  if (!feed || typeof feed.querySelectorAll !== "function") return null;
  const feedTop = feed.getBoundingClientRect().top;
  const nodes = feed.querySelectorAll("[data-item-id]");
  for (const node of nodes) {
    const rect = node.getBoundingClientRect();
    if (rect.bottom > feedTop + 1) {
      return {
        id: node.getAttribute("data-item-id"),
        offset: rect.top - feedTop,
        scrollTop: feed.scrollTop,
      };
    }
  }
  return { id: null, offset: 0, scrollTop: feed.scrollTop || 0 };
}

/** Put the same item back at the same offset inside the feed. */
export function restoreScrollAnchor(feed, anchor) {
  if (!feed) return { scrollTop: 0, id: null };
  if (!anchor) return { scrollTop: feed.scrollTop || 0, id: null };
  if (!anchor.id) {
    feed.scrollTop = anchor.scrollTop || 0;
    return { scrollTop: feed.scrollTop, id: null };
  }
  const node = feed.querySelector(`[data-item-id="${cssEscape(anchor.id)}"]`);
  if (!node) {
    feed.scrollTop = anchor.scrollTop || 0;
    return { scrollTop: feed.scrollTop, id: null };
  }
  const delta = node.getBoundingClientRect().top - feed.getBoundingClientRect().top - anchor.offset;
  feed.scrollTop += delta;
  return { scrollTop: feed.scrollTop, id: anchor.id };
}

function cssEscape(value) {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") return CSS.escape(value);
  return String(value).replace(/["\\]/g, "\\$&");
}
