import assert from "node:assert/strict";
import test from "node:test";
import { normalizeRawTweet } from "../src/lib/normalize.js";
import { parseTimelinePayload } from "../src/lib/parseTimeline.js";
import { snowflakeToMs, TWITTER_EPOCH_MS } from "../src/lib/time.js";
import { rawTweet, timelinePayload, twitterDate } from "./helpers.js";

test("normalizes an original post, including a note-tweet body and legacy metrics", () => {
  const createdAt = Date.parse("2026-12-12T15:00:00Z");
  const post = normalizeRawTweet(
    rawTweet({
      id: "100",
      text: "short",
      noteText: "the long note body",
      createdAt,
      screenName: "ada",
      name: "Ada Lovelace",
      likes: 12,
      favorited: true,
      media: [
        {
          type: "photo",
          media_url_https: "https://pbs.twimg.com/media/pic.jpg",
          original_info: { width: 1200, height: 700 },
          ext_alt_text: "a pad",
        },
      ],
    }),
  );
  assert.equal(post.id, "100");
  assert.equal(post.kind, "original");
  assert.equal(post.text, "the long note body");
  assert.equal(post.createdAt, createdAt);
  assert.equal(post.author.screenName, "ada");
  assert.equal(post.author.name, "Ada Lovelace");
  assert.equal(post.liked, true);
  assert.equal(post.metrics.likes, 12);
  assert.equal(post.metrics.replies, 2);
  assert.equal(post.media[0].url, "https://pbs.twimg.com/media/pic.jpg");
  assert.equal(post.media[0].alt, "a pad");
  assert.equal(post.repostedBy, null);
});

test("reads the newer user core shape and drops non-twimg media", () => {
  const post = normalizeRawTweet(
    rawTweet({
      id: "101",
      userShape: "core",
      screenName: "grace",
      name: "Grace",
      media: [
        { type: "photo", media_url_https: "https://evil.example/a.jpg" },
        { type: "photo", media_url_https: "http://pbs.twimg.com/media/insecure.jpg" },
      ],
    }),
  );
  assert.equal(post.author.screenName, "grace");
  assert.equal(post.author.name, "Grace");
  assert.equal(post.author.avatar.includes("pbs.twimg.com"), true);
  assert.deepEqual(post.media, []);
});

test("picks the highest bitrate mp4 and keeps the poster", () => {
  const post = normalizeRawTweet(
    rawTweet({
      id: "102",
      media: [
        {
          type: "video",
          media_url_https: "https://pbs.twimg.com/media/poster.jpg",
          original_info: { width: 400, height: 900 },
          video_info: {
            variants: [
              { content_type: "application/x-mpegURL", url: "https://video.twimg.com/playlist.m3u8" },
              { content_type: "video/mp4", bitrate: 256000, url: "https://video.twimg.com/low.mp4" },
              { content_type: "video/mp4", bitrate: 832000, url: "https://video.twimg.com/high.mp4" },
            ],
          },
        },
      ],
    }),
  );
  assert.equal(post.media[0].type, "video");
  assert.equal(post.media[0].url, "https://video.twimg.com/high.mp4");
  assert.equal(post.media[0].previewUrl, "https://pbs.twimg.com/media/poster.jpg");
  assert.equal(post.media[0].height, 900);
});

test("unwraps visibility results, skips tombstones, and falls back to the snowflake time", () => {
  const ms = 1_700_000_000_000;
  const id = ((BigInt(ms - TWITTER_EPOCH_MS)) << 22n).toString();
  assert.equal(snowflakeToMs(id), ms);
  const bare = {
    __typename: "Tweet",
    rest_id: id,
    legacy: { full_text: "no date" },
    core: { user_results: { result: { rest_id: "1", legacy: { screen_name: "ada", name: "Ada" } } } },
  };
  const post = normalizeRawTweet({
    __typename: "TweetWithVisibilityResults",
    tweet: bare,
  });
  assert.equal(post.id, id);
  assert.equal(post.createdAt, ms);
  assert.equal(normalizeRawTweet({ __typename: "TweetTombstone", rest_id: "9" }), null);
});

test("plain reposts keep the underlying id and a quote underneath", () => {
  const originalAt = Date.parse("2026-12-12T12:00:00Z");
  const repostAt = Date.parse("2026-12-12T13:00:00Z");
  const quoted = rawTweet({ id: "50", text: "liftoff", createdAt: originalAt - 86_400_000, screenName: "nasa" });
  const quote = rawTweet({
    id: "60",
    text: "look at this",
    createdAt: originalAt,
    screenName: "ada",
    quote: quoted,
  });
  const post = normalizeRawTweet(
    rawTweet({
      id: "70",
      text: "ignored wrapper text",
      createdAt: repostAt,
      screenName: "grace",
      name: "Grace",
      retweetOf: quote,
    }),
  );
  assert.equal(post.id, "60");
  assert.equal(post.sourceId, "70");
  assert.equal(post.kind, "quote");
  assert.equal(post.repostedBy.screenName, "grace");
  assert.equal(post.createdAt, repostAt);
  assert.equal(post.contentCreatedAt, originalAt);
  assert.equal(post.text, "look at this");
  assert.equal(post.quotedPostId, "50");
  assert.equal(post.quotedPost.text, "liftoff");
  assert.equal(post.quotedPost.author.screenName, "nasa");
});

test("parseTimelinePayload reads posts, skips ads, flattens modules, and returns the bottom cursor", () => {
  const keep = rawTweet({ id: "1", text: "keep me" });
  const ad = rawTweet({ id: "2", text: "buy this" });
  const threaded = rawTweet({ id: "3", text: "in a module" });
  const parsed = parseTimelinePayload(
    timelinePayload([keep], { cursor: "cursor-abc", promoted: [ad], moduleItems: [threaded] }),
  );
  assert.deepEqual(parsed.tweets.map((tweet) => tweet.id), ["1", "3"]);
  assert.equal(parsed.bottomCursor, "cursor-abc");
  assert.equal(parsed.tweets[0].text, "keep me");
});

test("parseTwitter dates used by fixtures round-trip", () => {
  const ms = Date.parse("2026-12-12T15:04:05Z");
  const post = normalizeRawTweet(rawTweet({ id: "9", createdAt: ms, text: "t" }));
  assert.equal(post.createdAt, ms);
  assert.match(twitterDate(ms), /^\w{3} \w{3} \d{2} \d{2}:\d{2}:\d{2} \+0000 \d{4}$/);
  const classic = normalizeRawTweet(
    rawTweet({ id: "8", text: "classic", createdAt: "Wed Oct 10 20:19:24 +0000 2018" }),
  );
  assert.equal(classic.createdAt, Date.UTC(2018, 9, 10, 20, 19, 24));
});
