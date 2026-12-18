const EDITABLE = "textarea, input, select, [contenteditable]";

/** True when the event target or focused node is a field the user is typing in. */
export function isEditableTarget(node) {
  const el = node?.closest?.(EDITABLE);
  if (!el) return false;
  if (el.matches("textarea, input, select")) return true;
  const value = el.getAttribute("contenteditable");
  return value != null && value !== "false";
}

/**
 * Where Home, End, Page, and Arrow should put the feed when focus is not in
 * an editable control. Null means leave the key to the browser.
 */
export function nextFeedScroll({ key, altKey, ctrlKey, metaKey, scrollTop, scrollHeight, clientHeight, editable }) {
  if (editable || altKey || ctrlKey || metaKey) return null;
  const top = Number(scrollTop) || 0;
  const height = Number(scrollHeight) || 0;
  const view = Number(clientHeight) || 0;
  const page = Math.max(view - 40, 40);
  switch (key) {
    case "Home":
      return 0;
    case "End":
      return height;
    case "PageDown":
      return top + page;
    case "PageUp":
      return Math.max(0, top - page);
    case "ArrowDown":
      return top + 48;
    case "ArrowUp":
      return Math.max(0, top - 48);
    default:
      return null;
  }
}
