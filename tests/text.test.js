import assert from "node:assert/strict";
import test from "node:test";
import {
  biggerAvatar,
  formatCount,
  isTallMedia,
  linkifyParts,
  safeMediaUrl,
  statusUrl,
} from "../src/lib/text.js";
import { formatRelative } from "../src/lib/time.js";

test("media urls stay on twimg and tall portraits are detected", () => {
  assert.equal(safeMediaUrl("https://pbs.twimg.com/media/a.jpg"), "https://pbs.twimg.com/media/a.jpg");
  assert.equal(safeMediaUrl("https://video.twimg.com/ext_tw_video/a.mp4"), "https://video.twimg.com/ext_tw_video/a.mp4");
  assert.equal(safeMediaUrl("http://pbs.twimg.com/media/a.jpg"), null);
  assert.equal(safeMediaUrl("https://evil.example/a.jpg"), null);
  assert.equal(safeMediaUrl("javascript:alert(1)"), null);
  assert.match(biggerAvatar("https://pbs.twimg.com/profile_images/a_normal.jpg"), /_bigger\.jpg$/);
  assert.equal(isTallMedia({ width: 800, height: 1800 }), true);
  assert.equal(isTallMedia({ width: 1600, height: 900 }), false);
  assert.equal(isTallMedia({}), false);
});

test("linkify turns mentions, hashtags, and urls into safe links", () => {
  const parts = linkifyParts("Hi @Ada, see https://example.com/a. and #Starship.");
  assert.deepEqual(
    parts.map((part) => part.type),
    ["text", "link", "text", "link", "text", "link", "text"],
  );
  assert.equal(parts[1].href, "https://x.com/Ada");
  assert.equal(parts[3].href, "https://example.com/a");
  assert.equal(parts[3].text, "https://example.com/a");
  assert.equal(parts[5].href, "https://x.com/hashtag/Starship");
  assert.equal(linkifyParts("javascript:alert(1)").every((part) => part.type === "text"), true);
  assert.equal(statusUrl("ada", "10"), "https://x.com/ada/status/10");
  assert.equal(statusUrl("not a handle", "10"), "https://x.com/i/status/10");
  assert.equal(formatCount(999), "999");
  assert.equal(formatCount(1200), "1.2K");
  assert.equal(formatCount(15400), "15K");
  assert.equal(formatCount(2_000_000), "2M");
  const now = Date.parse("2026-12-12T12:00:00Z");
  assert.equal(formatRelative(now - 5 * 60 * 1000, now), "5m");
  assert.equal(formatRelative(now - 3 * 3600 * 1000, now), "3h");
});