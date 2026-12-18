import assert from "node:assert/strict";
import test from "node:test";
import {
  buildAuthHeaders,
  buildLikeRequest,
  buildReplyRequest,
  buildTimelineRequest,
  formatAttemptFailure,
  interpretGraphqlResponse,
} from "../src/lib/requests.js";
import {
  FALLBACK_QUERY_IDS,
  fallbackSignature,
  describeSignatures,
  extractFeatureFlags,
  extractOperationsFromBundle,
  extractScriptUrls,
  mergeCapture,
  overlayKnownFeatures,
  parseCapturedRequest,
  PUBLIC_BEARER,
  readCookie,
  resolveAuthorization,
  runWithSignatures,
  signatureCandidates,
} from "../src/lib/signatures.js";
import { FALLBACK_FEATURES } from "../src/lib/signatures.js";

test("parseCapturedRequest reads a POST body and a GET query string", () => {
  const posted = parseCapturedRequest({
    url: "https://x.com/i/api/graphql/abc123_DEF/HomeLatestTimeline",
    method: "POST",
    body: JSON.stringify({
      variables: { count: 20, cursor: "old", seenTweetIds: ["1"], enableRanking: true },
      features: { view_counts_everywhere_api_enabled: true },
      fieldToggles: { withPayments: false },
    }),
    headers: {
      Authorization: "Bearer live-token",
      "X-Csrf-Token": "csrf-1",
      "X-Twitter-Auth-Type": "OAuth2Session",
      "X-Client-Transaction-Id": "do-not-keep",
    },
  });
  assert.equal(posted.queryId, "abc123_DEF");
  assert.equal(posted.operationName, "HomeLatestTimeline");
  assert.equal(posted.method, "POST");
  assert.equal(posted.variables.cursor, "old");
  assert.equal(posted.features.view_counts_everywhere_api_enabled, true);
  assert.equal(posted.authorization, "Bearer live-token");
  assert.equal(posted.csrfToken, "csrf-1");
  assert.equal(posted.authType, "OAuth2Session");

  const got = parseCapturedRequest({
    url: "https://x.com/i/api/graphql/qid/FavoriteTweet?variables=%7B%22tweet_id%22%3A%229%22%7D&features=%7B%7D",
    method: "get",
  });
  assert.equal(got.operationName, "FavoriteTweet");
  assert.equal(got.variables.tweet_id, "9");
  assert.equal(parseCapturedRequest({ url: "https://x.com/home" }), null);
});

test("bundle scan finds query ids in either field order and ignores unrelated text", () => {
  const source = `
    {queryId:"IVA5BUbeYPTrpYekQH7jiA",operationName:"HomeLatestTimeline"}
    operationName:"CreateTweet",queryId:"wR5Z_lEibLvkew3tF9w-Sg"
    queryId:"first",operationName:"HomeLatestTimeline"
  `;
  const found = extractOperationsFromBundle(source);
  assert.equal(found.HomeLatestTimeline, "IVA5BUbeYPTrpYekQH7jiA");
  assert.equal(found.CreateTweet, "wR5Z_lEibLvkew3tF9w-Sg");
  assert.deepEqual(extractOperationsFromBundle(""), {});
});

test("script urls and feature flags are extracted without inventing new feature keys", () => {
  const html = `
    <script src="https://abs.twimg.com/responsive-web/client-web/main.js"></script>
    <script src="https://abs.twimg.com/responsive-web/client-web/main.js"></script>
    <script src="https://example.com/nope.js"></script>
    "view_counts_everywhere_api_enabled":{"value":false}
    "some_unknown_flag_from_html":{"value":true}
  `;
  assert.deepEqual(extractScriptUrls(html), [
    "https://abs.twimg.com/responsive-web/client-web/main.js",
  ]);
  const flags = extractFeatureFlags(html);
  assert.equal(flags.view_counts_everywhere_api_enabled, false);
  const overlay = overlayKnownFeatures(FALLBACK_FEATURES, flags);
  assert.equal(overlay.features.view_counts_everywhere_api_enabled, false);
  assert.equal(overlay.changed >= 1, true);
  assert.equal("some_unknown_flag_from_html" in overlay.features, false);
});

test("signature candidates prefer live, then bundle, then fallback, without duplicate ids", () => {
  const fallback = {
    queryId: FALLBACK_QUERY_IDS.HomeLatestTimeline,
    features: { a: true },
    variables: { count: 20 },
    fieldToggles: { withPayments: false },
    method: "POST",
  };
  const candidates = signatureCandidates({
    live: { queryId: "live-id", features: { a: false }, variables: { count: 40 }, method: "POST" },
    bundledQueryId: "bundle-id",
    fallback,
  });
  assert.deepEqual(candidates.map((item) => item.source), ["live", "bundle", "fallback"]);
  assert.equal(candidates[1].features.a, false);
  const collapsed = signatureCandidates({
    live: { queryId: fallback.queryId, features: { a: false } },
    bundledQueryId: fallback.queryId,
    fallback,
  });
  assert.equal(collapsed.length, 1);
  assert.equal(collapsed[0].source, "live");
  assert.equal(collapsed[0].features.a, false);
});

test("runWithSignatures retries a rotated query id and stops on auth failure", async () => {
  const tried = [];
  const rotated = await runWithSignatures(
    [
      { queryId: "stale", source: "fallback" },
      { queryId: "fresh", source: "bundle" },
    ],
    async (candidate) => {
      tried.push(candidate.queryId);
      if (candidate.queryId === "stale") {
        return { ok: false, retryable: true, code: "query-id", status: 404, message: "nope" };
      }
      return { ok: true, status: 200, payload: { data: {} } };
    },
  );
  assert.equal(rotated.ok, true);
  assert.deepEqual(tried, ["stale", "fresh"]);
  assert.equal(rotated.signature.source, "bundle");

  const auth = await runWithSignatures(
    [
      { queryId: "a", source: "live" },
      { queryId: "b", source: "fallback" },
    ],
    async () => ({ ok: false, retryable: false, code: "auth", status: 401, message: "denied" }),
  );
  assert.equal(auth.ok, false);
  assert.equal(auth.attempts.length, 1);
  assert.match(formatAttemptFailure(auth.attempts), /denied/);
  assert.match(formatAttemptFailure(auth.attempts), /live auth/);
});

test("timeline requests clear captured cursors and seen ids", () => {
  const request = buildTimelineRequest(
    {
      queryId: "qid",
      method: "POST",
      variables: { count: 5, cursor: "captured", seenTweetIds: ["9"], enableRanking: true, requestContext: "launch" },
      features: { view_counts_everywhere_api_enabled: true },
      fieldToggles: { withPayments: false },
    },
    { count: 20 },
  );
  assert.equal(request.method, "POST");
  assert.equal(request.body.variables.cursor, undefined);
  assert.deepEqual(request.body.variables.seenTweetIds, []);
  assert.equal(request.body.variables.enableRanking, false);
  assert.equal(request.body.variables.includePromotedContent, false);
  assert.equal(request.body.variables.count, 20);

  const paged = buildTimelineRequest(
    { queryId: "qid", method: "GET", variables: {}, features: {} },
    { cursor: "next", count: 20 },
  );
  assert.equal(paged.method, "GET");
  assert.equal(paged.body, null);
  const url = new URL(paged.url);
  assert.equal(JSON.parse(url.searchParams.get("variables")).cursor, "next");
});

test("like, unlike, and reply requests target the right operations", () => {
  const like = buildLikeRequest({ queryId: "like-id", features: {} }, { tweetId: "55" });
  assert.match(like.url, /\/like-id\/FavoriteTweet$/);
  assert.equal(like.body.variables.tweet_id, "55");
  const unlike = buildLikeRequest({ queryId: "unlike-id" }, { tweetId: "55", unlike: true });
  assert.match(unlike.url, /UnfavoriteTweet$/);
  assert.equal(unlike.body.variables.dark_request, false);
  const reply = buildReplyRequest({ queryId: "create-id", features: { a: true } }, { tweetId: "55", text: "hi" });
  assert.match(reply.url, /CreateTweet$/);
  assert.equal(reply.body.variables.reply.in_reply_to_tweet_id, "55");
  assert.equal(reply.body.variables.tweet_text, "hi");
});

test("graphql responses classify rotated ids, auth, features, and success", () => {
  assert.equal(interpretGraphqlResponse(404, null).code, "query-id");
  assert.equal(interpretGraphqlResponse(404, null).retryable, true);
  assert.equal(interpretGraphqlResponse(401, { errors: [{ message: "denied" }] }).retryable, false);
  assert.equal(interpretGraphqlResponse(429, {}).code, "rate-limit");
  const features = interpretGraphqlResponse(200, {
    errors: [{ message: "The following features cannot be null: view_counts_everywhere_api_enabled" }],
  });
  assert.equal(features.code, "features");
  assert.equal(features.retryable, true);
  assert.equal(interpretGraphqlResponse(200, { data: { home: {} }, errors: [{ message: "partial" }] }).ok, true);
  assert.equal(interpretGraphqlResponse(200, null).code, "bad-json");
});

test("capture merge, auth fallback, cookies, and status labels", () => {
  const merged = mergeCapture({}, {
    operationName: "HomeLatestTimeline",
    queryId: "live",
    features: { a: true },
    variables: { count: 20 },
    method: "POST",
    authorization: "Bearer from-x",
    csrfToken: "ct",
    authType: "OAuth2Session",
  }, 123);
  assert.equal(merged.signatures.HomeLatestTimeline.source, "live");
  assert.equal(merged.auth.authorization, "Bearer from-x");
  assert.equal(describeSignatures(merged.signatures, merged.auth).timeline, "live");
  assert.equal(describeSignatures(merged.signatures, merged.auth).like, "missing");
  assert.equal(describeSignatures({}, {}).auth, "missing");
  assert.equal(resolveAuthorization({}).source, "public-fallback");
  assert.match(resolveAuthorization({}).value, new RegExp(PUBLIC_BEARER));
  assert.equal(resolveAuthorization({ authorization: "raw-token" }).value, "Bearer raw-token");
  assert.equal(readCookie("guest_id=1; ct0=abc%3D123; lang=en", "ct0"), "abc=123");
  const headers = buildAuthHeaders({
    authorization: "Bearer t",
    csrfToken: "abc",
    language: "en",
  });
  assert.equal(headers["x-csrf-token"], "abc");
  assert.equal(headers["x-twitter-active-user"], "yes");
  assert.equal(headers["x-xfr-internal"], "1");
});

test("HomeTimeline fallback is the live GET query id", () => {
  const signature = fallbackSignature("HomeTimeline");
  assert.equal(signature.queryId, "gAjp1FPX2H4BOg7InW6LUA");
  assert.equal(signature.method, "GET");
  assert.equal(signature.variables.withCommunity, true);
  assert.equal(signature.variables.includePromotedContent, true);
  const request = buildTimelineRequest(signature, { operationName: "HomeTimeline", count: 20 });
  assert.equal(request.method, "GET");
  const variables = JSON.parse(new URL(request.url).searchParams.get("variables"));
  assert.equal(variables.withCommunity, true);
  assert.equal("enableRanking" in variables, false);
});
