function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? String(Math.round(n)) : "0";
}

const SAFE_NOTE = /^(connection|unchanged|ignored|pinned|hidden|visible)$/;

function oneEvent(event) {
  const at = typeof event?.at === "string" ? event.at : "";
  const reason = typeof event?.reason === "string" ? event.reason : "render";
  const anchor = event?.anchorId ? String(event.anchorId) : "-";
  const note = SAFE_NOTE.test(event?.note) ? ` note=${event.note}` : "";
  return `${at} ${reason} anchor=${anchor} before=${num(event?.before)} after=${num(event?.after)} scrollHeight=${num(event?.scrollHeight)} clientHeight=${num(event?.clientHeight)}${note}`;
}

/**
 * Short clipboard report. Only the fields listed here are read, so tokens,
 * cookies, and post text cannot leak in even if they are sitting on the same object.
 */
export function buildDiagnosticsReport(input = {}) {
  const events = Array.isArray(input.events) ? input.events.slice(-20) : [];
  const lines = [
    `Unread Reader for X ${input.version || ""}`.trim(),
    `Sort: ${input.sortOrder === "newest" ? "newest" : "oldest"}`,
    `Items: ${num(input.itemCount)}`,
    `Posts: ${num(input.postCount)}`,
    `Quote groups: ${num(input.quoteGroupCount)}`,
    "Scroll container: .xfr-feed",
    `scrollTop: ${num(input.scrollTop)}`,
    `scrollHeight: ${num(input.scrollHeight)}`,
    `clientHeight: ${num(input.clientHeight)}`,
    "Recent render/scroll events:",
  ];
  if (events.length === 0) lines.push("(none)");
  else for (const event of events) lines.push(oneEvent(event));
  return lines.join("\n");
}
