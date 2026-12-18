import { daysToMs } from "./time.js";

export const DEFAULT_RETENTION_DAYS = 5;

/** Retention is selectable from 1 to 14 days. Invalid values fall back to 5. */
export function clampRetentionDays(days) {
  const n = Math.round(Number(days));
  if (!Number.isFinite(n)) return DEFAULT_RETENTION_DAYS;
  return Math.min(14, Math.max(1, n));
}

export function retentionTtlMs(days) {
  return daysToMs(clampRetentionDays(days));
}

/** A record at exactly the TTL is still kept. One millisecond past it is expired. */
export function isExpired(record, now, retentionDays) {
  if (!record || !Number.isFinite(record.seenAt) || !Number.isFinite(now)) return true;
  return now - record.seenAt > retentionTtlMs(retentionDays);
}

export function pruneSeenRecords(records, now, retentionDays) {
  const kept = [];
  const removed = [];
  for (const record of records || []) {
    if (isExpired(record, now, retentionDays)) removed.push(record);
    else kept.push(record);
  }
  return { kept, removed };
}

/**
 * Prior-batch means a different batch id that is still inside the retention window.
 * Records written for the batch currently on screen are not "prior".
 */
export function isPriorBatchSeen(record, currentBatchId, now, retentionDays) {
  if (!record || record.id == null || record.id === "") return false;
  if (currentBatchId != null && record.batchId === currentBatchId) return false;
  return !isExpired(record, now, retentionDays);
}

export function priorSeenIdSet(records, currentBatchId, now, retentionDays) {
  const ids = new Set();
  for (const record of records || []) {
    if (isPriorBatchSeen(record, currentBatchId, now, retentionDays)) ids.add(record.id);
  }
  return ids;
}
