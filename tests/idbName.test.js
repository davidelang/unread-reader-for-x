import assert from "node:assert/strict";
import test from "node:test";
import { openReaderDb } from "../src/storage/idb.js";

test("seen posts are stored in the unread-reader-for-x database", async () => {
  let opened = null;
  const factory = {
    open(name, version) {
      opened = { name, version };
      const request = {};
      queueMicrotask(() => request.onsuccess?.());
      return request;
    },
  };
  const db = await openReaderDb({ indexedDB: factory });
  assert.equal(opened.name, "unread-reader-for-x");
  assert.equal(opened.version, 1);
  assert.equal(db, undefined);
});
