import assert from "node:assert/strict";
import test from "node:test";
import { inWindow, localMidnight, parseSinceDate, sessionAfterSince } from "../src/lib/watermark.js";

const floor = new Date(2026, 11, 17, 15, 0, 0, 0).getTime();
const now = new Date(2026, 11, 17, 18, 30, 0, 0).getTime();

test("Since uses local midnight and does not move the watermark", () => {
  const since = localMidnight("2026-12-01");
  assert.equal(since, new Date(2026, 11, 1, 0, 0, 0, 0).getTime());
  const watermark = now;
  const session = sessionAfterSince({ watermark, floor, since });
  assert.equal(session.watermark, watermark);
  assert.equal(session.floor, since);
  assert.equal(session.window.since, since);
  assert.equal(session.window.until, floor);
  assert.equal(inWindow(since, session.window), false);
  assert.equal(inWindow(since + 1, session.window), true);
  assert.equal(inWindow(floor, session.window), true);
});

test("Since rejects invalid, future, and already-covered dates", () => {
  assert.equal(parseSinceDate({ value: "", now, floor }).error, "Pick a date to load back to.");
  assert.match(parseSinceDate({ value: "2026-02-31", now, floor }).error, /not valid/);
  assert.match(parseSinceDate({ value: "nope", now, floor }).error, /not valid/);
  assert.match(parseSinceDate({ value: "2026-12-18", now, floor }).error, /future/);
  const earlyFloor = new Date(2026, 11, 10, 10, 0, 0, 0).getTime();
  assert.match(parseSinceDate({ value: "2026-12-12", now, floor: earlyFloor }).error, /already loaded/);
  assert.equal(parseSinceDate({ value: "2026-12-17", now, floor }).ok, true);
  assert.match(parseSinceDate({ value: "2026-12-01", now, floor: null }).error, /Pull unread/);
  const ok = parseSinceDate({ value: "2026-12-01", now, floor });
  assert.equal(ok.ok, true);
  assert.equal(ok.since, localMidnight("2026-12-01"));
});
