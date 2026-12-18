import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RELEASE = fs.readFileSync(path.join(repoRoot, "build"), "utf8");
const DEPLOY = fs.readFileSync(path.join(repoRoot, "deploy"), "utf8");

// Real Chrome Web Store "Details" HTML captured from
// https://chromewebstore.google.com/detail/akpmkoogfhdjgnhbffleofkjeebldnfm on 2026-12-18.
const CWS_SNIPPET = "<section class=\"MHH2Z\" jslog=\"293312\"><div class=\"SmeJW\"><h2 class=\"p9xg1\">Details</h2></div><div class=\"im4wIf\"><div class=\"ptllPe\"><ul class=\"TKAMQe unxPnd\"><li class=\"MqICNe ecmXy\"><div class=\"QDHp8e\">Version</div><div class=\"nBZElf\">1.4.1</div></li><li class=\"MqICNe uBIrad\"><div class=\"QDHp8e\">Updated</div><div>December 18, 2026</div></li><li class=\"MqICNe T7iRm\"><div class=\"QDHp8e\">Offered by</div><div>David Lang</div></li>";

const temps = [];
function tmpdir(prefix) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(d);
  return d;
}
test.after(() => { for (const d of temps) fs.rmSync(d, { recursive: true, force: true }); });

function git(cwd, args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, "git " + args.join(" ") + ": " + r.stderr);
  return r.stdout.trim();
}
function write(root, rel, content) {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
}
function initGit(root) {
  git(root, ["init", "-q", "-b", "master"]);
  git(root, ["config", "user.name", "Release Test"]);
  git(root, ["config", "user.email", "release-test@example.com"]);
  git(root, ["config", "commit.gpgsign", "false"]);
  git(root, ["config", "tag.gpgsign", "false"]);
  git(root, ["add", "-A"]);
  git(root, ["commit", "-q", "-m", "initial"]);
}

// Fake repo shaped like Unread Reader for X: generated manifest from src/lib/version.js.
function makeReaderRepo({ version = "1.4.1", storeHtml = CWS_SNIPPET } = {}) {
  const root = tmpdir("xfr-release-");
  fs.mkdirSync(path.join(root, "scripts"), { recursive: true });
  fs.writeFileSync(path.join(root, "build"), RELEASE, { mode: 0o755 });
  fs.writeFileSync(path.join(root, "deploy"), DEPLOY, { mode: 0o755 });
  write(root, ".gitignore", "node_modules/\ndist/\n*.zip\n");
  write(root, "src/lib/version.js", 'export const READER_VERSION = "' + version + '";\n');
  write(root, "src/popup/popup.html", '<p style="margin-top: 10px">Version ' + version + "</p>\n");
  write(root, "package.json", JSON.stringify({ name: "unread-reader-for-x", version, private: true, type: "module", scripts: { build: "node scripts/build.js", test: "node tests/version.test.js && if [ -f tests/fail.test.js ]; then node tests/fail.test.js; fi" } }, null, 2) + "\n");
  write(root, "package-lock.json", JSON.stringify({ name: "unread-reader-for-x", version, lockfileVersion: 3, packages: { "": { name: "unread-reader-for-x", version } } }, null, 2) + "\n");
  write(root, "scripts/build.js", [
    'import fs from "node:fs";',
    'const v = /"([^"]+)"/.exec(fs.readFileSync("src/lib/version.js", "utf8"))[1];',
    'fs.mkdirSync("dist", { recursive: true });',
    'fs.writeFileSync("dist/manifest.json", JSON.stringify({ manifest_version: 3, name: "Unread Reader for X", version: v }, null, 2));',
    'fs.writeFileSync("dist/content.js", "// built");',
  ].join("\n") + "\n");
  write(root, "tests/version.test.js", [
    'import test from "node:test";',
    'import assert from "node:assert/strict";',
    'import fs from "node:fs";',
    'import { READER_VERSION } from "../src/lib/version.js";',
    'test("versions agree", () => {',
    '  assert.equal(JSON.parse(fs.readFileSync("package.json", "utf8")).version, READER_VERSION);',
    '  assert.ok(fs.readFileSync("src/popup/popup.html", "utf8").includes("Version " + READER_VERSION));',
    "});",
  ].join("\n") + "\n");
  write(root, "cws.config.json", JSON.stringify({
    publisherId: "pub-reader",
    extensionId: "akpmkoogfhdjgnhbffleofkjeebldnfm",
    zipName: "unread-reader-for-x.zip",
    distDir: "dist",
    manifestPaths: ["src/lib/version.js"],
    versionFiles: [
      { path: "src/lib/version.js", match: 'READER_VERSION\\s*=\\s*"([^"]+)"' },
      { path: "src/popup/popup.html", match: "Version\\s+(\\d+(?:\\.\\d+){0,3})" },
    ],
  }, null, 2) + "\n");
  // Store page served from a local file:// "site": <dir>/<extensionId>
  const store = tmpdir("xfr-store-");
  if (storeHtml != null) fs.writeFileSync(path.join(store, "akpmkoogfhdjgnhbffleofkjeebldnfm"), storeHtml);
  initGit(root);
  return { root, store };
}

// Fake repo shaped like History Pruner for YouTube: root manifest, no build, zipInclude.
function makeYoutubeRepo() {
  const root = tmpdir("yt-release-");
  fs.mkdirSync(path.join(root, "scripts"), { recursive: true });
  fs.writeFileSync(path.join(root, "build"), RELEASE, { mode: 0o755 });
  fs.writeFileSync(path.join(root, "deploy"), DEPLOY, { mode: 0o755 });
  write(root, ".gitignore", "*.zip\n");
  write(root, "manifest.json", JSON.stringify({ manifest_version: 3, name: "History Pruner for YouTube", version: "1.0.1" }, null, 2) + "\n");
  write(root, "package.json", JSON.stringify({ name: "history-pruner-for-youtube", version: "1.0.0", private: true, scripts: { test: "node --test tests/*.test.js" } }, null, 2) + "\n");
  write(root, "background.js", "// bg\n");
  write(root, "icons/icon16.png", "png");
  write(root, "tests/ok.test.js", 'import test from "node:test";\ntest("ok", () => {});\n');
  write(root, "cws.config.json", JSON.stringify({
    publisherId: "pub-youtube",
    extensionId: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    zipName: "history-pruner-for-youtube.zip",
    distDir: ".",
    manifestPaths: ["manifest.json"],
    zipInclude: ["manifest.json", "background.js", "icons", "build", "deploy", "cws.config.json"],
  }, null, 2) + "\n");
  initGit(root);
  return root;
}

function release(root, args = [], env = {}) {
  const home = tmpdir("xfr-home-");
  const r = spawnSync(path.join(root, "build"), args, {
    cwd: root,
    encoding: "utf8",
    timeout: 120000,
    env: {
      ...process.env,
      HOME: home,
      GIT_TERMINAL_PROMPT: "0",
      CWS_CLIENT_ID: "", CWS_CLIENT_SECRET: "", CWS_REFRESH_TOKEN: "",
      CWS_STORE_VERSION_OVERRIDE: "",
      ...env,
    },
  });
  return { status: r.status, out: r.stdout, err: r.stderr, all: r.stdout + r.stderr };
}
function readJson(root, rel) { return JSON.parse(fs.readFileSync(path.join(root, rel), "utf8")); }
function zipList(zip) {
  const r = spawnSync("unzip", ["-Z1", zip], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim().split("\n");
}
function zipManifestVersion(zip) {
  return JSON.parse(spawnSync("unzip", ["-p", zip, "manifest.json"], { encoding: "utf8" }).stdout).version;
}
function storeEnv(store) { return { CWS_STORE_PAGE_BASE: "file://" + store + "/" }; }
function snapshot(root) {
  return {
    head: git(root, ["rev-parse", "HEAD"]),
    tags: git(root, ["tag", "-l"]),
    status: git(root, ["status", "--porcelain"]),
    version: fs.readFileSync(path.join(root, "src/lib/version.js"), "utf8"),
  };
}

test("default release bumps 1.4.1 -> 1.4.2, builds, zips with manifest at root, commits and tags v1.4.2", () => {
  const { root } = makeReaderRepo();
  const r = release(root, ["--offline"]);
  assert.equal(r.status, 0, r.all);
  assert.match(fs.readFileSync(path.join(root, "src/lib/version.js"), "utf8"), /READER_VERSION = "1\.4\.2"/);
  assert.match(fs.readFileSync(path.join(root, "src/popup/popup.html"), "utf8"), /Version 1\.4\.2/);
  assert.equal(readJson(root, "package.json").version, "1.4.2");
  const lock = readJson(root, "package-lock.json");
  assert.equal(lock.version, "1.4.2");
  assert.equal(lock.packages[""].version, "1.4.2");
  assert.equal(readJson(root, "dist/manifest.json").version, "1.4.2");
  const zip = path.join(root, "unread-reader-for-x.zip");
  assert.ok(fs.existsSync(zip));
  assert.ok(zipList(zip).includes("manifest.json"), zipList(zip).join(","));
  assert.equal(zipManifestVersion(zip), "1.4.2");
  assert.equal(git(root, ["log", "-1", "--format=%s"]), "Release v1.4.2");
  assert.equal(git(root, ["tag", "-l"]), "v1.4.2");
  assert.equal(git(root, ["cat-file", "-t", "v1.4.2"]), "tag");
  assert.equal(git(root, ["status", "--porcelain"]), "");
  assert.match(r.out, /git push origin master --follow-tags/);
});

test("-T 2.0.0 and -T v2.1.0 set the exact version and tag", () => {
  const a = makeReaderRepo();
  const ra = release(a.root, ["-T", "2.0.0", "--offline"]);
  assert.equal(ra.status, 0, ra.all);
  assert.equal(readJson(a.root, "dist/manifest.json").version, "2.0.0");
  assert.equal(git(a.root, ["tag", "-l"]), "v2.0.0");

  const b = makeReaderRepo();
  const rb = release(b.root, ["-T", "v2.1.0", "--offline"]);
  assert.equal(rb.status, 0, rb.all);
  assert.match(fs.readFileSync(path.join(b.root, "src/lib/version.js"), "utf8"), /"2\.1\.0"/);
  assert.equal(git(b.root, ["tag", "-l"]), "v2.1.0");

  const c = makeReaderRepo();
  const rc = release(c.root, ["-T", "2.1.70000", "--offline"]);
  assert.notEqual(rc.status, 0);
  assert.match(rc.err, /not a valid Chrome Web Store version/);
});

test("--dry-run leaves files and git history untouched", () => {
  const { root } = makeReaderRepo();
  const before = snapshot(root);
  const r = release(root, ["--dry-run", "--offline"]);
  assert.equal(r.status, 0, r.all);
  assert.match(r.out, /new version\s+: 1\.4\.2/);
  assert.match(r.out, /Dry run: nothing was changed/);
  assert.deepEqual(snapshot(root), before);
  assert.ok(!fs.existsSync(path.join(root, "unread-reader-for-x.zip")));
});

test("dirty working tree or duplicate tag fails cleanly", () => {
  const a = makeReaderRepo();
  fs.appendFileSync(path.join(a.root, "src/popup/popup.html"), "<!-- edit -->\n");
  const ra = release(a.root, ["--offline"]);
  assert.notEqual(ra.status, 0);
  assert.match(ra.err, /uncommitted changes/);
  assert.equal(git(a.root, ["tag", "-l"]), "");

  const b = makeReaderRepo();
  git(b.root, ["tag", "-a", "v1.4.2", "-m", "existing"]);
  const before = snapshot(b.root);
  const rb = release(b.root, ["--offline"]);
  assert.equal(rb.status, 0, rb.all);
  assert.equal(git(b.root, ["describe", "--tags", "--exact-match"]), "v1.4.3");
  git(b.root, ["tag", "-d", "v1.4.3"]);
  git(b.root, ["reset", "-q", "--hard", "HEAD~1"]);
  const rb2 = release(b.root, ["-T", "1.4.2", "--offline", "--force"]);
  assert.notEqual(rb2.status, 0);
  assert.match(rb2.err, /tag v1\.4\.2 already exists/);
  assert.deepEqual(snapshot(b.root), before);
});

test("auto bump uses a higher git tag as the baseline", () => {
  const { root } = makeReaderRepo();
  git(root, ["tag", "-a", "v1.4.3", "-m", "from another machine"]);
  const r = release(root, ["--offline"]);
  assert.equal(r.status, 0, r.all);
  assert.match(r.err, /local tag v1\.4\.3 has 1\.4\.3, newer than local 1\.4\.1/);
  assert.equal(readJson(root, "dist/manifest.json").version, "1.4.4");
  assert.equal(git(root, ["tag", "-l"]).split("\n").includes("v1.4.4"), true);
});

test("auto bump uses a higher remote tag on origin as the baseline", () => {
  const { root } = makeReaderRepo();
  const origin = tmpdir("xfr-origin-");
  git(origin, ["init", "-q", "--bare"]);
  git(root, ["remote", "add", "origin", origin]);
  git(root, ["push", "-q", "origin", "master"]);
  const other = tmpdir("xfr-other-");
  git(other, ["clone", "-q", origin, "."]);
  git(other, ["config", "user.name", "Other"]);
  git(other, ["config", "user.email", "other@example.com"]);
  git(other, ["tag", "-a", "v1.5.2", "-m", "other machine"]);
  git(other, ["push", "-q", "origin", "v1.5.2"]);
  const r = release(root, []);
  assert.equal(r.status, 0, r.all);
  assert.match(r.out, /remote tag v1\.5\.2/);
  assert.equal(readJson(root, "dist/manifest.json").version, "1.5.3");
});

test("store version is parsed from real Chrome Web Store HTML and used as the baseline", () => {
  assert.match(CWS_SNIPPET, /<div class="QDHp8e">Version<\/div><div class="nBZElf">1\.4\.1<\/div>/);
  const { root, store } = makeReaderRepo();
  const r = release(root, ["--dry-run"], storeEnv(store));
  assert.equal(r.status, 0, r.all);
  assert.match(r.out, /1\.4\.1\s+Chrome Web Store published listing/);
  assert.match(r.out, /new version\s+: 1\.4\.2/);
});

test("auto bump goes past a higher Chrome Web Store version (override and page)", () => {
  const a = makeReaderRepo();
  const ra = release(a.root, [], { CWS_STORE_VERSION_OVERRIDE: "1.4.5" });
  assert.equal(ra.status, 0, ra.all);
  assert.match(ra.err, /Chrome Web Store \(CWS_STORE_VERSION_OVERRIDE\) has 1\.4\.5, newer than local 1\.4\.1/);
  assert.equal(readJson(a.root, "dist/manifest.json").version, "1.4.6");
  assert.equal(git(a.root, ["tag", "-l"]), "v1.4.6");

  const b = makeReaderRepo({ storeHtml: CWS_SNIPPET.replace(">1.4.1</div>", ">1.4.5</div>") });
  const rb = release(b.root, [], storeEnv(b.store));
  assert.equal(rb.status, 0, rb.all);
  assert.match(rb.err, /Chrome Web Store published listing has 1\.4\.5/);
  assert.equal(zipManifestVersion(path.join(b.root, "unread-reader-for-x.zip")), "1.4.6");
});

test("-T not newer than the store version warns and refuses when non-interactive; --force overrides", () => {
  const a = makeReaderRepo();
  const before = snapshot(a.root);
  const ra = release(a.root, ["-T", "1.4.5"], { CWS_STORE_VERSION_OVERRIDE: "1.4.5" });
  assert.notEqual(ra.status, 0);
  assert.match(ra.err, /-T 1\.4\.5 is not newer than 1\.4\.5 \(Chrome Web Store/);
  assert.match(ra.err, /--force/);
  assert.deepEqual(snapshot(a.root), before);

  const rb = release(a.root, ["-T", "1.4.4", "--force"], { CWS_STORE_VERSION_OVERRIDE: "1.4.5" });
  assert.equal(rb.status, 0, rb.all);
  assert.match(rb.err, /-T 1\.4\.4 is not newer than 1\.4\.5/);
  assert.match(rb.err, /--force given; continuing anyway/);
  assert.equal(readJson(a.root, "dist/manifest.json").version, "1.4.4");
  assert.equal(git(a.root, ["tag", "-l"]), "v1.4.4");
});

test("./deploy --dry-run and missing credentials print the Developer Console URL", () => {
  const { root } = makeReaderRepo();
  const home = tmpdir("xfr-home-");
  const env = { ...process.env, HOME: home, CWS_CLIENT_ID: "", CWS_CLIENT_SECRET: "", CWS_REFRESH_TOKEN: "" };
  const url = "https://chrome.google.com/webstore/devconsole/pub-reader/akpmkoogfhdjgnhbffleofkjeebldnfm/edit/package";
  const dry = spawnSync(path.join(root, "deploy"), ["--dry-run"], { cwd: root, encoding: "utf8", env });
  assert.equal(dry.status, 0, dry.stdout + dry.stderr);
  assert.ok(dry.stdout.includes(url), dry.stdout);
  const missing = spawnSync(path.join(root, "deploy"), [], { cwd: root, encoding: "utf8", env });
  // No zip built yet -> clear error; after building, missing credentials -> instructions, exit 0.
  assert.notEqual(missing.status, 0);
  assert.equal(release(root, ["--offline"]).status, 0);
  const missing2 = spawnSync(path.join(root, "deploy"), [], { cwd: root, encoding: "utf8", env });
  assert.equal(missing2.status, 0, missing2.stdout + missing2.stderr);
  assert.ok(missing2.stdout.includes(url), missing2.stdout);
  assert.match(missing2.stdout, /credentials are not configured/);
  assert.match(missing2.stdout, /credentials\.env/);
});

test("release --deploy --draft --dry-run does not deploy; --deploy without credentials prints manual steps", () => {
  const { root } = makeReaderRepo();
  const r = release(root, ["--deploy", "--draft", "--offline"]);
  assert.equal(r.status, 0, r.all);
  assert.match(r.out, /upload only \(draft\)|Left as a draft|credentials are not configured/);
  assert.match(r.out, /devconsole\/pub-reader\/akpmkoogfhdjgnhbffleofkjeebldnfm\/edit\/package/);
});

test("works generically for a YouTube-pruner-style repo with root manifest and zipInclude", () => {
  const root = makeYoutubeRepo();
  const r = release(root, ["--offline"]);
  assert.equal(r.status, 0, r.all);
  assert.equal(readJson(root, "manifest.json").version, "1.0.2");
  assert.equal(readJson(root, "package.json").version, "1.0.0", "differing package.json version is left alone");
  assert.match(r.err, /package\.json version 1\.0\.0 differs/);
  const zip = path.join(root, "history-pruner-for-youtube.zip");
  const names = zipList(zip);
  assert.ok(names.includes("manifest.json"), names.join(","));
  assert.ok(names.includes("icons/icon16.png"), names.join(","));
  assert.ok(!names.some((n) => n.startsWith("tests/") || n.startsWith("scripts/") || n.startsWith("cws.config") || n === "build" || n === "deploy" || n === "package.json"), names.join(","));

  // Root-zip mode without zipInclude must also leave the release tooling out.
  const root2 = makeYoutubeRepo();
  const cfg = readJson(root2, "cws.config.json");
  delete cfg.zipInclude;
  write(root2, "cws.config.json", JSON.stringify(cfg, null, 2) + "\n");
  git(root2, ["commit", "-q", "-am", "drop zipInclude"]);
  const r2 = release(root2, ["--offline"]);
  assert.equal(r2.status, 0, r2.all);
  const names2 = zipList(path.join(root2, "history-pruner-for-youtube.zip"));
  assert.ok(names2.includes("manifest.json") && names2.includes("background.js"), names2.join(","));
  assert.ok(!names2.some((n) => ["build", "deploy", "cws.config.json", "package.json"].includes(n) || n.startsWith("tests/") || n.startsWith(".git")), names2.join(","));
  assert.equal(zipManifestVersion(zip), "1.0.2");
  assert.equal(git(root, ["tag", "-l"]), "v1.0.2");

  const home = tmpdir("yt-home-");
  const dry = spawnSync(path.join(root, "deploy"), ["--dry-run"], { cwd: root, encoding: "utf8", env: { ...process.env, HOME: home } });
  assert.equal(dry.status, 0);
  assert.ok(dry.stdout.includes("https://chrome.google.com/webstore/devconsole/pub-youtube/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/edit/package"), dry.stdout);
});

test("failed tests restore the version files and create no commit or tag", () => {
  const { root } = makeReaderRepo();
  write(root, "tests/fail.test.js", 'throw new Error("boom");\n');
  git(root, ["add", "-A"]);
  git(root, ["commit", "-q", "-m", "add failing test"]);
  const before = snapshot(root);
  const r = release(root, ["--offline"]);
  assert.notEqual(r.status, 0);
  assert.match(r.err, /npm test failed/);
  assert.deepEqual(snapshot(root), before);
});

test("top-level ./build and ./deploy start with #!/usr/bin/env bash and are executable (100755)", () => {
  for (const name of ["build", "deploy"]) {
    const file = path.join(repoRoot, name);
    assert.ok(fs.readFileSync(file, "utf8").startsWith("#!/usr/bin/env bash\n"), name + " lacks #!/usr/bin/env bash");
    assert.equal(fs.statSync(file).mode & 0o777, 0o755, name + " is not 0755");
    const mode = spawnSync("git", ["ls-files", "-s", name], { cwd: repoRoot, encoding: "utf8" }).stdout.split(" ")[0];
    assert.equal(mode, "100755", name + " git mode " + mode);
  }
  assert.ok(!fs.existsSync(path.join(repoRoot, "scripts/release.sh")));
  assert.ok(!fs.existsSync(path.join(repoRoot, "scripts/deploy-cws.sh")));
  assert.ok(fs.existsSync(path.join(repoRoot, "scripts/build.js")));
});

test("./build --deploy invokes the top-level ./deploy", () => {
  const { root } = makeReaderRepo();
  const r = release(root, ["--deploy", "--draft", "--offline"]);
  assert.equal(r.status, 0, r.all);
  assert.match(r.out, /deploy\s+: \.\/deploy --draft/);
  assert.match(r.out, /credentials are not configured/);
});
