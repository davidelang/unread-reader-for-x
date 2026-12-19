
import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import fs, { readFileSync } from "node:fs";
import os from "node:os";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { isUnpackedBuild } from "../src/lib/buildChannel.js";
import { renderReader, PERSONAL_INFO_WARNING } from "../src/content/render.js";
import {
  buildSelfTestReport,
  checkFeedSchema,
  checkGraphqlHook,
  checkPageDom,
  checkStorage,
  createRawBuffer,
  formatSelfTestReport,
  redactSource,
  runSelfTest,
} from "../src/lib/selfTest.js";
import { post, rawTweet, timelinePayload } from "./helpers.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const runtime = (manifest) => ({ getManifest: () => manifest });

test("isUnpackedBuild is true for an unpacked build without update_url", () => {
  assert.equal(isUnpackedBuild({ packed: false, runtime: runtime({ version: "1.4.5" }) }), true);
  assert.equal(isUnpackedBuild({ packed: false, runtime: undefined }), true);
});

test("isUnpackedBuild is false when the store manifest has update_url", () => {
  assert.equal(
    isUnpackedBuild({ packed: false, runtime: runtime({ update_url: "https://clients2.google.com/service/update2/crx" }) }),
    false,
  );
});

test("isUnpackedBuild is false when IS_PACKED_BUILD is true, even without update_url", () => {
  assert.equal(isUnpackedBuild({ packed: true, runtime: runtime({}) }), false);
});

function mount(state) {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://x.com/home" });
  const el = dom.window.document.createElement("div");
  dom.window.document.body.append(el);
  renderReader(el, { items: [], sidebar: "wide", sortOrder: "oldest", view: "following-recent", ...state }, {});
  return el;
}

test("Testing button is rendered in unpacked mode (wide and narrow sidebar)", () => {
  const wide = mount({ testingVisible: true });
  assert.ok(wide.querySelector("[data-xfr-testing-button]"));
  const narrow = mount({ testingVisible: true, sidebar: "narrow" });
  assert.ok(narrow.querySelector('.xfr-sidebar [aria-label="Testing"]'));
});

test("Testing button and panel are completely absent from the DOM in packed mode", () => {
  for (const sidebar of ["wide", "narrow"]) {
    const el = mount({ testingVisible: false, sidebar, testingOpen: true });
    assert.equal(el.querySelector("[data-xfr-testing-button]"), null);
    assert.equal(el.querySelector('[aria-label="Testing"]'), null);
    assert.equal(el.querySelector("[data-xfr-testing-panel]"), null);
    assert.equal(/Testing/.test(el.textContent), false);
  }
});

const homeTabs =
  '<div role="tablist"><div role="tab" aria-selected="true">For you</div><div role="tab" aria-selected="false">Following</div></div>';

function docWith(html) {
  return new JSDOM("<!doctype html><html><body>" + html + "</body></html>", { url: "https://x.com/home" }).window.document;
}

function fakeSession(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => void map.set(k, String(v)),
    removeItem: (k) => void map.delete(k),
  };
}

function fakeStore(seen = [{ id: "1" }, { id: "2" }], flag = { at: 1, copied: 5 }) {
  const writes = [];
  return {
    writes,
    allSeen: async () => seen.map((r) => ({ ...r })),
    getMeta: async (key) => (key === "legacySeenMigratedFrom" ? flag : undefined),
    upsertSeen: async () => void writes.push("upsertSeen"),
    setMeta: async () => void writes.push("setMeta"),
    removeSeen: async () => void writes.push("removeSeen"),
  };
}

test("when everything passes the report has 0 failures and no passing-check clutter", async () => {
  const doc = docWith(homeTabs);
  const buffer = createRawBuffer();
  buffer.push("HomeLatestTimeline", timelinePayload([rawTweet({ id: "10", text: "hello" })]));
  const store = fakeStore();
  const session = fakeSession({ "xfr-session": JSON.stringify({ view: "following-recent" }) });
  const report = await runSelfTest({
    version: "1.4.5",
    page: { doc, pathname: "/home", home: true, domView: { tab: "for-you", sort: null }, view: "for-you" },
    hook: { bridgeConnected: true, capturedOperations: ["HomeLatestTimeline"], signatures: {} },
    feed: { posts: [post({ id: "10" })], rawBuffer: buffer.list() },
    storage: { store, sessionStorage: session },
  });
  assert.equal(report.failureCount, 0, JSON.stringify(report, null, 2));
  assert.deepEqual(report.failures, []);
  assert.match(report.summary, /^All 4 checks passed/);
  const json = formatSelfTestReport(report);
  assert.equal(/"status": "pass"/.test(json), false);
  assert.equal(/source/.test(json), false);
  assert.equal(store.writes.length, 0);
});

test("a missing home tab DOM fails with the pathname and DOM snippet", () => {
  const doc = docWith('<div data-testid="primaryColumn"><div><div><h2>Home</h2></div></div></div>');
  const result = checkPageDom({ doc, pathname: "/home", home: true, domView: { tab: null, sort: null }, view: "following-recent" });
  assert.equal(result.status, "fail");
  const report = buildSelfTestReport([result, checkGraphqlHook({ bridgeConnected: true, capturedOperations: ["HomeTimeline"] })]);
  assert.equal(report.failureCount, 1);
  assert.equal(report.failures.length, 1);
  assert.equal(report.failures[0].id, "page-dom");
  assert.equal(report.failures[0].source.pathname, "/home");
  assert.match(report.failures[0].source.headerHtml, /primaryColumn|Home/);
  assert.deepEqual(report.failures[0].source.tabs, []);
});

test("a changed/malformed X entry fails with the raw entry source, with tokens redacted", () => {
  const broken = rawTweet({ id: "77", text: "broken author shape" });
  // Simulate X moving the user out of the shapes the parser knows.
  delete broken.core;
  if (broken.legacy) {
    delete broken.legacy.user_id_str;
  }
  broken.headers = { authorization: "Bearer AAAAAAAAAAAAAAAAAAAAAsecret", cookie: "ct0=secretcsrf", "x-csrf-token": "secretcsrf" };
  const payload = timelinePayload([broken]);
  const result = checkFeedSchema({ posts: [], rawBuffer: [{ operationName: "HomeLatestTimeline", payload }] });
  assert.equal(result.status, "fail", JSON.stringify(result));
  const report = buildSelfTestReport([result]);
  const text = formatSelfTestReport(report);
  assert.match(text, /tweet-77/);
  assert.match(text, /broken author shape/);
  assert.equal(text.includes("secret"), false, text);
  assert.match(text, /\[redacted\]/);
});

test("an unexpected timeline entry type fails and includes that raw entry", () => {
  const payload = timelinePayload([]);
  const entries = payload.data.home.home_timeline_urt.instructions.find((i) => Array.isArray(i.entries)).entries;
  entries.push({ entryId: "brand-new-module-3", content: { entryType: "TimelineTimelineModule", items: [] } });
  const result = checkFeedSchema({ posts: [post()], rawBuffer: [{ operationName: "HomeTimeline", payload }] });
  assert.equal(result.status, "fail");
  assert.match(JSON.stringify(result.source), /brand-new-module-3/);
});

test("storage failure reports error name, message and store names without writing", async () => {
  const store = fakeStore();
  store.allSeen = async () => {
    const error = new Error("InvalidStateError boom");
    error.name = "InvalidStateError";
    throw error;
  };
  const result = await checkStorage({ store, sessionStorage: fakeSession() });
  assert.equal(result.status, "fail");
  assert.equal(result.source.error.name, "InvalidStateError");
  assert.match(result.source.error.message, /boom/);
  assert.deepEqual(result.source.objectStores, ["seen", "meta"]);
  assert.equal(result.source.dbName, "unread-reader-for-x");
});

test("the storage check never writes sessionStorage", async () => {
  const session = fakeSession({ "xfr-session": "{\"a\":1}" });
  let writes = 0;
  const original = session.setItem;
  session.setItem = (...args) => {
    writes += 1;
    return original(...args);
  };
  const result = await checkStorage({ store: fakeStore(), sessionStorage: session });
  assert.equal(result.status, "pass");
  assert.equal(writes, 0);
  assert.equal(session.getItem("xfr-session"), '{"a":1}');
});

test("redactSource removes cookies, auth, bearer and CSRF values only", () => {
  const out = redactSource({ cookie: "a", Authorization: "b", "x-csrf-token": "c", text: "Bearer abc.def", keep: "hello" });
  assert.deepEqual(out, { cookie: "[redacted]", Authorization: "[redacted]", "x-csrf-token": "[redacted]", text: "Bearer [redacted]", keep: "hello" });
});

test("when failures exist the panel renders them with source data, Download report and the personal-information label", () => {
  const report = buildSelfTestReport([
    checkPageDom({ doc: docWith(""), pathname: "/home", home: true, domView: { tab: null }, view: "following-recent" }),
  ]);
  const el = mount({ testingVisible: true, testingOpen: true, testingReport: report });
  const panel = el.querySelector("[data-xfr-testing-panel]");
  assert.ok(panel);
  assert.equal(panel.querySelectorAll("[data-xfr-testing-failure]").length, 1);
  assert.match(panel.querySelector(".xfr-testing-source pre").textContent, /pathname/);
  const download = panel.querySelector("[data-xfr-testing-download]");
  assert.ok(download);
  assert.equal(download.textContent, "Download report");
  const label = panel.querySelector("[data-xfr-testing-privacy]");
  assert.ok(label);
  assert.equal(label.textContent, PERSONAL_INFO_WARNING);
  assert.match(label.textContent, /probably contain personal information/);
  assert.ok(panel.querySelector("[data-xfr-testing-copy]"));
  assert.ok(panel.querySelector("[data-xfr-testing-rerun]"));
  assert.ok(panel.querySelector("[data-xfr-testing-close]"));
});

test("when all checks pass the panel shows only the summary, no failure list", () => {
  const report = buildSelfTestReport([
    { id: "a", status: "pass" },
    { id: "b", status: "pass" },
    { id: "c", status: "pass" },
    { id: "d", status: "pass" },
  ]);
  const el = mount({ testingVisible: true, testingOpen: true, testingReport: report });
  const panel = el.querySelector("[data-xfr-testing-panel]");
  assert.equal(panel.querySelector("[data-xfr-testing-summary]").textContent, "All 4 checks passed");
  assert.equal(panel.querySelector("[data-xfr-testing-failures]"), null);
  assert.equal(panel.querySelector("[data-xfr-testing-download]"), null);
});

test("scripts/build.js builds unpacked by default and packed with CWS_PACKED=1", () => {
  const dist = path.join(root, "dist", "content.js");
  try {
    execFileSync("node", ["scripts/build.js"], { cwd: root, env: { ...process.env, CWS_PACKED: "" } });
    assert.match(readFileSync(dist, "utf8"), /var IS_PACKED_BUILD = true \? false : false;/);
    execFileSync("node", ["scripts/build.js"], { cwd: root, env: { ...process.env, CWS_PACKED: "1" } });
    assert.match(readFileSync(dist, "utf8"), /var IS_PACKED_BUILD = true \? true : false;/);
  } finally {
    execFileSync("node", ["scripts/build.js"], { cwd: root, env: { ...process.env, CWS_PACKED: "" } });
  }
  assert.match(readFileSync(dist, "utf8"), /var IS_PACKED_BUILD = true \? false : false;/);
});


test("./build zips the packed build when package.json has build:packed, then restores the unpacked dist/", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xfr-packed-"));
  const w = (rel, content, mode) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content, mode ? { mode } : undefined);
  };
  w("build", fs.readFileSync(path.join(root, "build"), "utf8"), 0o755);
  w("src/lib/version.js", 'export const READER_VERSION = "1.4.5";\n');
  w("package.json", JSON.stringify({ name: "x", version: "1.4.5", type: "module", scripts: { build: "node scripts/build.js", "build:packed": "node scripts/build.js --packed" } }));
  w("scripts/build.js", [
    'import fs from "node:fs";',
    'const v = /"([^"]+)"/.exec(fs.readFileSync("src/lib/version.js", "utf8"))[1];',
    'fs.mkdirSync("dist", { recursive: true });',
    'fs.writeFileSync("dist/manifest.json", JSON.stringify({ manifest_version: 3, name: "x", version: v }));',
    'fs.writeFileSync("dist/content.js", process.argv.includes("--packed") ? "packed" : "unpacked");',
  ].join("\n"));
  w("cws.config.json", JSON.stringify({ distDir: "dist", zipName: "x.zip", manifestPaths: ["src/lib/version.js"] }));
  const g = (args) => spawnSync("git", args, { cwd: dir, encoding: "utf8" });
  g(["init", "-q", "-b", "master"]);
  g(["config", "user.email", "t@example.com"]);
  g(["config", "user.name", "t"]);
  g(["config", "commit.gpgsign", "false"]);
  g(["config", "tag.gpgsign", "false"]);
  g(["add", "-A"]);
  g(["commit", "-q", "-m", "init"]);
  const r = spawnSync(path.join(dir, "build"), ["--offline", "--no-test"], { cwd: dir, encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const zipped = spawnSync("unzip", ["-p", path.join(dir, "x.zip"), "content.js"], { encoding: "utf8" }).stdout;
  assert.equal(zipped, "packed");
  assert.equal(fs.readFileSync(path.join(dir, "dist", "content.js"), "utf8"), "unpacked");
  fs.rmSync(dir, { recursive: true, force: true });
});
