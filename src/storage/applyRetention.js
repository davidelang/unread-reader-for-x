import { pruneSeenRecords } from "../lib/retention.js";

/** Drop expired seen-post rows from any store that speaks the reader store interface. */
export async function pruneStore(store, now, retentionDays) {
  const all = await store.allSeen();
  const { kept, removed } = pruneSeenRecords(all, now, retentionDays);
  if (removed.length > 0) await store.removeSeen(removed.map((record) => record.id));
  return { kept, removed };
}
