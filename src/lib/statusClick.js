/** Elements that already have their own click or middle-click behavior. */
export const STATUS_INTERACTIVE =
  "a, button, input, textarea, label, summary, video, img, figure, .xfr-media, .xfr-thumbs";

export function isInteractiveStatusTarget(target) {
  if (!target || typeof target.closest !== "function") return false;
  return Boolean(target.closest(STATUS_INTERACTIVE));
}

function selectionText(view) {
  const selection = view?.getSelection?.();
  return selection ? selection.toString() : "";
}

/**
 * URL to open when the user left-clicks or middle-clicks a post surface.
 * Clicks on links, controls, and media return null. A nested quoted post
 * wins over the outer card because the nearest data-status-url is used.
 * A non-empty text selection suppresses left-click only.
 */
export function statusClickUrl(event, surface) {
  const target = event?.target;
  if (!target || !surface || typeof target.closest !== "function") return null;
  if (isInteractiveStatusTarget(target)) return null;
  const owner = target.closest("[data-status-url]");
  if (owner !== surface) return null;
  const href = surface.dataset?.statusUrl || surface.getAttribute?.("data-status-url");
  if (!href) return null;
  if (event.type === "auxclick") {
    if (event.button !== 1) return null;
    return href;
  }
  if (event.type === "click") {
    if (event.button != null && event.button !== 0) return null;
    if (selectionText(event.view)) return null;
    return href;
  }
  return null;
}

/** Middle-click otherwise starts browser autoscroll. Block that only on the post surface. */
export function shouldBlockMiddleAutoscroll(event, surface) {
  if (!event || event.type !== "mousedown" || event.button !== 1) return false;
  return (
    statusClickUrl(
      { type: "auxclick", button: 1, target: event.target, view: event.view },
      surface,
    ) != null
  );
}
