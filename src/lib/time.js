/** Twitter snowflake epoch (2010-11-04T01:42:54.657Z). */
export const TWITTER_EPOCH_MS = 1288834974657;

const MONTHS = {
  Jan: 0,
  Feb: 1,
  Mar: 2,
  Apr: 3,
  May: 4,
  Jun: 5,
  Jul: 6,
  Aug: 7,
  Sep: 8,
  Oct: 9,
  Nov: 10,
  Dec: 11,
};

/**
 * Twitter's created_at looks like "Wed Oct 10 20:19:24 +0000 2018".
 * Parse that shape directly; Date.parse is not reliable for it.
 */
export function parseTwitterDate(value) {
  if (typeof value !== "string" || value.length === 0) return null;
  const match = value.match(
    /^[A-Za-z]{3} ([A-Za-z]{3}) (\d{1,2}) (\d{2}):(\d{2}):(\d{2}) ([+-]\d{4}) (\d{4})$/,
  );
  if (!match) {
    const fallback = Date.parse(value);
    return Number.isFinite(fallback) ? fallback : null;
  }
  const month = MONTHS[match[1]];
  if (month == null) return null;
  const day = Number(match[2]);
  const hour = Number(match[3]);
  const minute = Number(match[4]);
  const second = Number(match[5]);
  const year = Number(match[7]);
  const tz = match[6];
  const sign = tz.startsWith("-") ? -1 : 1;
  const tzMinutes = sign * (Number(tz.slice(1, 3)) * 60 + Number(tz.slice(3, 5)));
  const utc = Date.UTC(year, month, day, hour, minute, second) - tzMinutes * 60 * 1000;
  return Number.isFinite(utc) ? utc : null;
}

/** Recover a millisecond timestamp from a tweet snowflake id. */
export function snowflakeToMs(id) {
  if (id == null || id === "") return null;
  try {
    const n = BigInt(id);
    if (n < 0n) return null;
    const ms = Number((n >> 22n) + BigInt(TWITTER_EPOCH_MS));
    return Number.isFinite(ms) ? ms : null;
  } catch {
    return null;
  }
}

export function hoursToMs(hours) {
  return hours * 60 * 60 * 1000;
}

export function daysToMs(days) {
  return days * 24 * 60 * 60 * 1000;
}

export function formatRelative(ms, now) {
  if (!Number.isFinite(ms) || !Number.isFinite(now)) return "";
  const delta = now - ms;
  const abs = Math.abs(delta);
  const future = delta < 0;
  const seconds = Math.round(abs / 1000);
  if (seconds < 45) return future ? "in a moment" : "just now";
  const minutes = Math.round(abs / 60000);
  if (minutes < 60) return future ? `in ${minutes}m` : `${minutes}m`;
  const hours = Math.round(abs / 3600000);
  if (hours < 36) return future ? `in ${hours}h` : `${hours}h`;
  const days = Math.round(abs / 86400000);
  if (days < 14) return future ? `in ${days}d` : `${days}d`;
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function formatClock(ms) {
  if (!Number.isFinite(ms)) return "";
  return new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}
