/** In-memory stand-in for the IndexedDB seen-post store. Used by tests and as a fallback. */
export function createMemoryStore(initial = {}) {
  const seen = new Map((initial.seen || []).map((record) => [record.id, { ...record }]));
  const meta = { ...(initial.meta || {}) };
  return {
    async allSeen() {
      return [...seen.values()].map((record) => ({ ...record }));
    },
    async upsertSeen(records) {
      for (const record of records || []) {
        if (!record || record.id == null) continue;
        seen.set(record.id, { ...record });
      }
    },
    async removeSeen(ids) {
      for (const id of ids || []) seen.delete(id);
    },
    async getMeta(key) {
      return Object.prototype.hasOwnProperty.call(meta, key) ? meta[key] : undefined;
    },
    async setMeta(key, value) {
      meta[key] = value;
    },
  };
}
