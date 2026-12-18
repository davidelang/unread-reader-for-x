import assert from "node:assert/strict";
import test from "node:test";
import { buildTopicMetadataReport, sanitizeFilterRequest } from "../src/lib/topicMetadata.js";

test("topic metadata summarizes structure and drops secrets and post text", () => {
  const report = buildTopicMetadataReport({
    view: "for-you",
    entries: [
      {
        entryId: "tweet-1",
        content: {
          socialContext: { type: "TimelineTopic", contextType: "Topic", text: "Spaceflight", topicContext: { name: "NASA", id: "t1" } },
          clientEventInfo: {
            component: "suggest_ranked_organic_tweet",
            element: "tweet",
            details: { timelinesDetails: { injectionType: "RankedOrganic" } },
            sourceData: "src",
            controllerData: "ctrl",
          },
          feedbackInfo: {
            feedbackKeys: ["k"],
            feedbackMetadata: "meta",
            responseObjects: { feedbackActions: [{ feedbackType: "NotRelevant" }, { feedbackType: "SeeFewer" }] },
          },
          itemContent: {
            tweet_results: {
              result: {
                community_results: { result: { name: "Launchpad" } },
                card: { legacy: { name: "summary_large_image" } },
                legacy: {
                  full_text: "SECRET POST about a launch https://t.co/abc",
                  lang: "en",
                  is_quote_status: true,
                  in_reply_to_status_id_str: "9",
                  entities: {
                    hashtags: [{ text: "Artemis" }, { text: "Artemis" }],
                    symbols: [{ text: "RKLB" }],
                    urls: [{ expanded_url: "https://www.nasa.gov/artemis" }],
                  },
                  extended_entities: { media: [{ type: "video" }] },
                },
              },
            },
          },
        },
      },
    ],
    requests: [
      {
        url: "https://x.com/i/api/graphql/abc/UpdateForYouTimelinePreference?variables=%7B%7D",
        method: "POST",
        operationName: "UpdateForYouTimelinePreference",
        body: JSON.stringify({
          variables: {
            timeframe: "24h",
            topicIds: ["123", "456"],
            cursor: "SECRET-CURSOR",
            authorization: "Bearer SECRET-TOKEN",
            cookie: "ct0=super-secret",
            tweet_text: "SECRET POST about a launch",
            notes: ["x".repeat(80)],
          },
        }),
      },
      {
        url: "https://pbs.twimg.com/media/photo.jpg",
        method: "GET",
        operationName: "media",
      },
    ],
  });
  assert.match(report, /view=for-you entries=1/);
  assert.match(report, /socialContext.type: TimelineTopic 1/);
  assert.match(report, /socialContext.text: Spaceflight 1/);
  assert.match(report, /topicContext: NASA 1/);
  assert.match(report, /injectionType: RankedOrganic 1/);
  assert.match(report, /feedbackActions: NotRelevant 1, SeeFewer 1/);
  assert.match(report, /hashtags: Artemis 2/);
  assert.match(report, /domains: nasa.gov 1/);
  assert.match(report, /cards: summary_large_image 1/);
  assert.match(report, /media: video 1/);
  assert.match(report, /communities: Launchpad 1/);
  assert.match(report, /UpdateForYouTimelinePreference/);
  assert.match(report, /"timeframe":"24h"/);
  assert.match(report, /"topicIds":\["123","456"\]/);
  assert.match(report, /"notes":"array\(1\)"/);
  assert.equal(report.includes("SECRET"), false);
  assert.equal(report.includes("Bearer"), false);
  assert.equal(report.includes("ct0"), false);
  assert.equal(report.includes("SECRET POST"), false);
  assert.equal(report.includes("photo.jpg"), false);
  assert.equal(sanitizeFilterRequest({ url: "https://x.com/i/api/1.1/mutes/users/create.json", method: "post", body: "{\"user_id\":\"5\"}" }).operation, "create.json");
});
