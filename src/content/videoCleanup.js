// Current Video Speed Controller versions use <vsc-controller class="vsc-controller">;
// older versions used <div class="vsc-controller">.
const CONTROLLERS = "vsc-controller, .vsc-controller";
const associations = new WeakMap();

function directMedia(parent) {
  return parent
    ? Array.from(parent.children).filter((node) => node.tagName === "VIDEO" || node.tagName === "AUDIO")
    : [];
}

/** Remove speed controllers inside this reader that no longer belong to its media. */
export function removeOrphanedSpeedControllers(root) {
  if (!root) return;
  const controllers = Array.from(root.querySelectorAll(CONTROLLERS));
  if (controllers.length === 0) return;

  // Record associations before removing anything, so duplicate or stale
  // controllers are not reassigned to a replacement video.
  const claimed = new Map();
  for (const controller of controllers) {
    const media = associations.get(controller);
    if (media) {
      if (!claimed.has(media)) claimed.set(media, controller);
    }
  }

  for (const controller of controllers) {
    const parent = controller.parentElement;
    let media = associations.get(controller);
    if (!media) {
      const candidates = directMedia(parent);
      media = candidates.find((candidate) => !claimed.has(candidate));
      if (media) {
        associations.set(controller, media);
        claimed.set(media, controller);
      }
    }
    if (
      media &&
      root.contains(media) &&
      parent === media.parentElement &&
      (media.isConnected || !root.isConnected)
    ) {
      continue;
    }
    controller.remove();
  }
}

const observers = new WeakMap();

/** Associate controllers as soon as Video Speed Controller inserts them. */
export function watchSpeedControllers(root) {
  const Observer = root?.ownerDocument?.defaultView?.MutationObserver;
  if (!root || !Observer || observers.has(root)) return;
  const observer = new Observer((mutations) => {
    let relevant = false;
    for (const mutation of mutations) {
      for (const node of [...mutation.addedNodes, ...mutation.removedNodes]) {
        if (node.nodeType !== 1) continue;
        if (
          node.matches(CONTROLLERS + ", video, audio") ||
          node.querySelector(CONTROLLERS + ", video, audio")
        ) {
          relevant = true;
          break;
        }
      }
      if (relevant) break;
    }
    if (relevant) removeOrphanedSpeedControllers(root);
  });
  observer.observe(root, { childList: true, subtree: true });
  observers.set(root, observer);
}

/** Release discarded players and their speed controllers. */
export function disposeReaderVideos(root, { close = false } = {}) {
  if (!root) return;
  for (const video of root.querySelectorAll("video")) {
    try {
      video.pause();
    } catch {
      /* Continue releasing the media. */
    }
    video.removeAttribute("src");
    for (const source of video.querySelectorAll("source")) source.remove();
    if (video.srcObject) video.srcObject = null;
    try {
      video.load();
    } catch {
      /* The video will still be detached. */
    }
  }
  for (const controller of root.querySelectorAll(CONTROLLERS)) controller.remove();
  if (close) {
    observers.get(root)?.disconnect();
    observers.delete(root);
  }
}
