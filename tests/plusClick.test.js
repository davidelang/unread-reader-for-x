import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { buildDiagnosticsReport } from "../src/lib/diagnostics.js";
import {
  acceptPageMessage,
  diagnosticEvents,
  paintReaderForTest,
  replaceReaderState,
} from "../src/content/main.js";
import { createMemoryStore } from "../src/storage/memoryStore.js";
import { rawTweet, timelinePayload } from "./helpers.js";

function installDom() {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://x.com/home" });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  document.cookie = "ct0=csrf-secret-value";
  return dom;
}

function captureForYou() {
  const variables = {
    count: 20,
    includePromotedContent: true,
    requestContext: "launch",
    topicIds: ["123", "456"],
    withCommunity: true,
  };
  const features = { view_counts_everywhere_api_enabled: true };
  const url = new URL("https://x.com/i/api/graphql/gAjp1FPX2H4BOg7InW6LUA/HomeTimeline");
  url.searchParams.set("variables", JSON.stringify(variables));
  url.searchParams.set("features", JSON.stringify(features));
  acceptPageMessage({
    source: "xfr-page",
    type: "captured-request",
    url: url.toString(),
    method: "GET",
    headers: {
      authorization: "Bearer live-token",
      "x-csrf-token": "csrf-secret-value",
    },
  });
}

function answerGraphql(payload) {
  const seen = [];
  const real = window.postMessage.bind(window);
  window.postMessage = (data, origin) => {
    if (data?.source === "xfr-content" && data.type === "graphql") {
      seen.push(data);
      const reply = {
        source: "xfr-page",
        id: data.id,
        ok: payload.ok !== false,
        status: payload.status ?? 200,
        body: typeof payload.body === "string" ? payload.body : JSON.stringify(payload.body),
        error: payload.error,
      };
      queueMicrotask(() => {
        window.dispatchEvent(
          new window.MessageEvent("message", {
            data: reply,
            origin: window.location.origin,
            source: window,
          }),
        );
      });
      return;
    }
    real(data, origin);
  };
  return seen;
}

function mount(sidebar) {
  replaceReaderState({
    open: true,
    home: true,
    view: "for-you",
    rankedOrder: "ranked",
    settings: { sortOrder: "oldest", retentionDays: 5, initialWindowHours: 6, sidebar },
    posts: [],
    items: [],
    bottomCursor: null,
    loading: false,
    statusText: "Ready",
    errorText: "",
    watermark: 1_700_000_000_000,
    store: createMemoryStore(),
    batchId: null,
  });
  paintReaderForTest();
}

async function clickPlus(requests) {
  const button = document.querySelector('[data-action="plus"]');
  assert.ok(button);
  const before = requests.length;
  const eventsBefore = diagnosticEvents().length;
  button.click();
  let status = "";
  for (let i = 0; i < 40; i += 1) {
    status = document.querySelector(".xfr-status")?.textContent || "";
    if (requests.length > before && status && !status.startsWith("Loading")) break;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  assert.equal(status.startsWith("Loading"), false, status);
  return diagnosticEvents().slice(eventsBefore);
}

test("+50 in the wide and narrow sidebars loads For you with the captured GET", async () => {
  installDom();
  captureForYou();
  const requests = answerGraphql({
    body: { data: timelinePayload([rawTweet({ id: "42", text: "For you post" })]) },
  });
  mount("wide");
  assert.equal(document.querySelector(".xfr-plus").textContent, "Load +50");
  let events = await clickPlus(requests);
  assert.equal(requests[0].method, "GET");
  const sent = new URL(requests[0].url);
  assert.match(sent.pathname, /\/gAjp1FPX2H4BOg7InW6LUA\/HomeTimeline$/);
  const variables = JSON.parse(sent.searchParams.get("variables"));
  assert.deepEqual(variables.topicIds, ["123", "456"]);
  assert.equal(variables.withCommunity, true);
  assert.equal(variables.includePromotedContent, true);
  assert.equal("enableRanking" in variables, false);
  assert.equal(requests[0].headers["content-type"], undefined);
  assert.ok(document.querySelector('[data-item-id="42"]'));
  assert.match(document.querySelector(".xfr-status").textContent, /Loaded 1 new post/);
  assert.ok(events.some((event) => event.reason === "plus"));
  const report = buildDiagnosticsReport({
    version: "1.2.2",
    sortOrder: "oldest",
    itemCount: 1,
    postCount: 1,
    quoteGroupCount: 0,
    events,
  });
  assert.match(report, /\bplus\b/);

  mount("narrow");
  assert.equal(document.querySelector(".xfr-plus-pill").textContent, "+50");
  events = await clickPlus(requests);
  assert.equal(requests.at(-1).method, "GET");
  assert.ok(document.querySelector('[data-item-id="42"]'));
  assert.ok(events.some((event) => event.reason === "plus"));
});

test("a failed +50 explains itself in the status line", async () => {
  installDom();
  captureForYou();
  const requests = answerGraphql({
    status: 400,
    body: { errors: [{ message: "Bad ranked request" }] },
  });
  mount("wide");
  await clickPlus(requests);
  const status = document.querySelector(".xfr-status").textContent;
  const empty = document.querySelector(".xfr-empty").textContent;
  assert.match(status, /Bad ranked request/);
  assert.match(empty, /Bad ranked request/);
  assert.equal(empty.includes("Nothing on screen yet"), false);
  assert.equal(document.querySelector("[data-item-id]"), null);
});
