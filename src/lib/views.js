export const VIEW_FOR_YOU = "for-you";
export const VIEW_FOLLOWING_RECENT = "following-recent";
export const VIEW_FOLLOWING_RELEVANT = "following-relevant";

export function isRankedView(view) {
  return view === VIEW_FOR_YOU || view === VIEW_FOLLOWING_RELEVANT;
}

export function viewHeading(view) {
  if (view === VIEW_FOR_YOU) return "For you";
  if (view === VIEW_FOLLOWING_RELEVANT) return "Following · Relevant";
  return "Following · Recent";
}

export function nextRankedOrder(order) {
  if (order === "ranked") return "oldest";
  if (order === "oldest") return "newest";
  return "ranked";
}

function textOf(node) {
  return String(node?.textContent || node?.getAttribute?.("aria-label") || "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function isSelected(node) {
  return (
    node?.getAttribute?.("aria-selected") === "true" ||
    node?.getAttribute?.("aria-checked") === "true" ||
    node?.getAttribute?.("aria-pressed") === "true"
  );
}

/** Read the active home tab and, on Following, Recent vs Relevant. */
export function inspectHomeDom(root) {
  if (!root?.querySelectorAll) return { tab: null, sort: null };
  const tabs = [...root.querySelectorAll('[role="tab"]')];
  const selected = tabs.find((tab) => tab.getAttribute("aria-selected") === "true");
  const label = textOf(selected);
  let tab = null;
  if (label.includes("for you")) tab = "for-you";
  else if (label.includes("following")) tab = "following";

  let sort = null;
  const candidates = [
    ...root.querySelectorAll("[aria-checked], [aria-pressed], [role='menuitemradio'], [role='radio'], button"),
  ];
  for (const node of candidates) {
    if (!isSelected(node) && node.getAttribute("role") !== "button") continue;
    const text = textOf(node);
    if (!text || text.length > 40) continue;
    if (/most relevant|relevant/.test(text) && isSelected(node)) sort = "relevant";
    else if (/recent/.test(text) && isSelected(node)) sort = "recent";
  }
  if (!sort && tab === "following") {
    const header = textOf(root.querySelector("[data-testid='primaryColumn']") || root);
    if (/most relevant|following · relevant|relevant/.test(header) && !/recent/.test(header.slice(0, 80))) {
      sort = "relevant";
    }
  }
  return { tab, sort };
}

function rankingOn(variables) {
  const vars = variables || {};
  if (vars.enableRanking === true || vars.enableRanking === "true") return true;
  const mode = String(vars.rankingMode || vars.sort || vars.timelineRanking || vars.requestContext || "");
  return /relevan|rank/i.test(mode);
}

/** Map a captured home GraphQL call to a reader view. Unknown calls return null. */
export function viewFromRequest({ operationName, variables } = {}) {
  const name = String(operationName || "");
  if (!name) return null;
  const ranked = rankingOn(variables);
  if (name === "HomeLatestTimeline") return ranked ? VIEW_FOLLOWING_RELEVANT : VIEW_FOLLOWING_RECENT;
  if (name === "HomeTimeline") return VIEW_FOR_YOU;
  if (/for.?you/i.test(name)) return VIEW_FOR_YOU;
  if (/follow/i.test(name) && /timeline/i.test(name)) {
    return ranked || /relevan|rank/i.test(name) ? VIEW_FOLLOWING_RELEVANT : VIEW_FOLLOWING_RECENT;
  }
  return null;
}

/**
 * DOM wins when it names the tab and, for Following, the sort.
 * A captured request fills in Recent vs Relevant when the menu state is missing.
 */
export function resolveHomeView({ tab, sort, capturedView } = {}) {
  if (tab === "for-you") return VIEW_FOR_YOU;
  if (tab === "following") {
    if (sort === "relevant") return VIEW_FOLLOWING_RELEVANT;
    if (sort === "recent") return VIEW_FOLLOWING_RECENT;
    if (capturedView === VIEW_FOLLOWING_RELEVANT || capturedView === VIEW_FOLLOWING_RECENT) return capturedView;
    return VIEW_FOLLOWING_RECENT;
  }
  if (capturedView === VIEW_FOR_YOU || capturedView === VIEW_FOLLOWING_RELEVANT || capturedView === VIEW_FOLLOWING_RECENT) {
    return capturedView;
  }
  return VIEW_FOLLOWING_RECENT;
}
