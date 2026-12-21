import { clampRetentionDays, DEFAULT_RETENTION_DAYS } from "./retention.js";

export const INITIAL_WINDOW_OPTIONS = [2, 4, 6, 12];
export const OLDER_PRESETS_HOURS = [2, 6, 12, 24];
export const MAX_OLDER_HOURS = 168;
export const DEFAULT_INITIAL_WINDOW_HOURS = 6;
export const DEFAULT_SORT = "oldest";

export function normalizeSettings(input = {}) {
  const sortOrder = input.sortOrder === "newest" ? "newest" : DEFAULT_SORT;
  const retentionDays = clampRetentionDays(
    input.retentionDays == null ? DEFAULT_RETENTION_DAYS : input.retentionDays,
  );
  const requested = Number(input.initialWindowHours);
  const initialWindowHours = INITIAL_WINDOW_OPTIONS.includes(requested)
    ? requested
    : DEFAULT_INITIAL_WINDOW_HOURS;
  const sidebar = input.sidebar === "narrow" ? "narrow" : "wide";
  // Advanced toggles, each on unless the user turned it off, and each
  // independent of the others:
  // - filtering: hide already-seen posts and seen plain reposts
  // - threading: group self-threads and cross-author conversations
  // - combineQuotes: combine several quotes of the same post into one group
  const filtering = input.filtering !== false;
  const threading = input.threading !== false;
  const combineQuotes = input.combineQuotes !== false;
  return { sortOrder, retentionDays, initialWindowHours, sidebar, filtering, threading, combineQuotes };
}

export function parseExtraHours(value) {
  const n = typeof value === "number" ? value : Number(String(value ?? "").trim());
  if (!Number.isFinite(n) || n <= 0) {
    return { ok: false, error: "Enter a number of hours greater than 0." };
  }
  if (n > MAX_OLDER_HOURS) {
    return {
      ok: false,
      error: `Load older is limited to ${MAX_OLDER_HOURS} hours at a time.`,
    };
  }
  return { ok: true, hours: n };
}

export function isHomePath(pathname) {
  return pathname === "/home" || pathname === "/home/";
}
