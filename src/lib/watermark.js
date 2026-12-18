import { hoursToMs } from "./time.js";
import { DEFAULT_INITIAL_WINDOW_HOURS } from "./settings.js";

/**
 * Unread pull window.
 * With a watermark, fetch posts strictly newer than the last caught-up time.
 * On the first run, fetch a bounded lookback instead of the whole history.
 * `since` is exclusive and `until` is inclusive (see `inWindow`).
 */
export function pullWindow({
  now,
  watermark,
  initialWindowHours = DEFAULT_INITIAL_WINDOW_HOURS,
}) {
  if (!Number.isFinite(now)) throw new Error("now must be a timestamp");
  const hours = Number(initialWindowHours);
  const span = hoursToMs(Number.isFinite(hours) && hours > 0 ? hours : DEFAULT_INITIAL_WINDOW_HOURS);
  const since = Number.isFinite(watermark) ? watermark : now - span;
  return { since, until: now };
}

/** Pull advances the caught-up marker to now and never moves it backward. */
export function advanceWatermark({ now, watermark }) {
  if (!Number.isFinite(now)) throw new Error("now must be a timestamp");
  if (!Number.isFinite(watermark)) return now;
  return Math.max(watermark, now);
}

/**
 * Load older steps the visible floor backward by a bounded number of hours.
 * The caught-up watermark is not part of this calculation and must stay put.
 */
export function olderWindow({ floor, extraHours }) {
  const hours = Number(extraHours);
  if (!Number.isFinite(floor)) throw new Error("floor must be a timestamp");
  if (!Number.isFinite(hours) || hours <= 0) throw new Error("extraHours must be positive");
  const since = floor - hoursToMs(hours);
  return { since, until: floor, floor: since };
}

export function inWindow(createdAt, { since, until }) {
  return Number.isFinite(createdAt) && createdAt > since && createdAt <= until;
}

export function sessionAfterPull({ now, watermark, initialWindowHours }) {
  const window = pullWindow({ now, watermark, initialWindowHours });
  return {
    window,
    watermark: advanceWatermark({ now, watermark }),
    floor: window.since,
  };
}

export function sessionAfterOlder({ watermark, floor, extraHours }) {
  const window = olderWindow({ floor, extraHours });
  return { window, watermark, floor: window.floor };
}

/** Local midnight for a `YYYY-MM-DD` calendar value. Invalid calendar days return null. */
export function localMidnight(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value ?? "").trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day, 0, 0, 0, 0);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return date.getTime();
}

/**
 * Validate a Since date against the loaded floor.
 * The target is 00:00:00 in the user's local timezone.
 * The watermark is not involved and must not move.
 */
export function parseSinceDate({ value, now, floor }) {
  if (value == null || String(value).trim() === "") {
    return { ok: false, error: "Pick a date to load back to." };
  }
  const since = localMidnight(value);
  if (since == null) {
    return { ok: false, error: "That date is not valid. Choose a day on the calendar." };
  }
  if (!Number.isFinite(now)) {
    return { ok: false, error: "That date is not valid. Choose a day on the calendar." };
  }
  if (since > now) {
    return { ok: false, error: "That date is in the future. Pick today or an earlier day." };
  }
  if (!Number.isFinite(floor)) {
    return { ok: false, error: "Pull unread before loading older posts." };
  }
  if (since >= floor) {
    return { ok: false, error: "Posts back to that day are already loaded. Pick an earlier date." };
  }
  return { ok: true, since };
}

/** Extend the loaded floor back to a local midnight. The caught-up watermark stays put. */
export function sessionAfterSince({ watermark, floor, since }) {
  if (!Number.isFinite(floor)) throw new Error("floor must be a timestamp");
  if (!Number.isFinite(since)) throw new Error("since must be a timestamp");
  if (since >= floor) throw new Error("since must be older than the current floor");
  return { window: { since, until: floor }, watermark, floor: since };
}
