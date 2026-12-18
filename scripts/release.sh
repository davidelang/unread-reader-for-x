#!/usr/bin/env bash
# The Node code below is extracted to a temporary .mjs file so that stdin stays free for prompts
# and Node 22+ (which refuses to import .sh files) can run it.
XI7_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
XI7_TMP="$(mktemp "${TMPDIR:-/tmp}/cws-script.XXXXXX.mjs")"
trap 'rm -f "$XI7_TMP"' EXIT
awk 'p && /^XI7_NODE_EOF$/ { exit } p { print } /^XI7_NODE_EOF$/ { p = 1 }' "${BASH_SOURCE[0]}" > "$XI7_TMP"
XI7_DIR="$XI7_DIR" node "$XI7_TMP" "$@"
exit $?
XI7_NODE_EOF
// scripts/release.sh — version bump, build, test, zip, commit and tag for a Chromium extension.
// Generic: copy this file and scripts/deploy-cws.sh unchanged into any extension repo and add
// a per-repo cws.config.json. See scripts/README.md.
//
// Usage: scripts/release.sh [-T <version>] [--deploy] [--draft] [--dry-run] [--no-tag]
//                           [--no-test] [--offline] [--force]
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import readline from "node:readline";

const SCRIPT_DIR = process.env.XI7_DIR || path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPT_DIR, "..");

const USAGE = [
  "Usage: scripts/release.sh [options]",
  "",
  "  (no options)        bump the 3rd version number of the highest known version",
  "                      (local source, git v* tags, Chrome Web Store), build, test,",
  "                      zip, commit \"Release vX.Y.Z\" and create annotated tag vX.Y.Z",
  "  -T <version>        use this version instead (1.5.0 or v1.5.0). If it is not newer",
  "                      than the highest known version, warn; asks on a terminal,",
  "                      otherwise refuses unless --force is given",
  "  --force             continue even if -T <version> is not newer (alias --force-version)",
  "  --deploy            after tagging, run scripts/deploy-cws.sh on the built zip",
  "  --draft             with --deploy: upload to the Chrome Web Store but do not submit",
  "  --dry-run           show the plan only; change nothing",
  "  --no-tag            commit the bump but do not create the git tag",
  "  --no-test           skip npm test",
  "  --offline           do not contact git remote or the Chrome Web Store",
  "  -h, --help          show this help",
  "",
  "Never pushes. Prints the git push command to run when you are ready.",
].join("\n");

function die(msg, code = 1) {
  console.error("release.sh: error: " + msg);
  process.exit(code);
}
function warn(msg) {
  console.error("release.sh: warning: " + msg);
}
function info(msg) {
  console.log(msg);
}

// ---------- args ----------
const opts = { version: null, deploy: false, draft: false, dryRun: false, noTag: false, noTest: false, offline: false, force: false };
{
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-T" || a === "--version") {
      if (i + 1 >= argv.length) die(a + " needs a version argument");
      opts.version = argv[++i];
    } else if (a.startsWith("-T") && a.length > 2) opts.version = a.slice(2);
    else if (a.startsWith("--version=")) opts.version = a.slice("--version=".length);
    else if (a === "--deploy") opts.deploy = true;
    else if (a === "--draft") opts.draft = true;
    else if (a === "--dry-run" || a === "-n") opts.dryRun = true;
    else if (a === "--no-tag") opts.noTag = true;
    else if (a === "--no-test") opts.noTest = true;
    else if (a === "--offline") opts.offline = true;
    else if (a === "--force" || a === "--force-version") opts.force = true;
    else if (a === "-h" || a === "--help") { console.log(USAGE); process.exit(0); }
    else die("unknown argument: " + a + "\n\n" + USAGE);
  }
  if (opts.draft && !opts.deploy) warn("--draft only matters with --deploy");
}

// ---------- versions ----------
const VERSION_RE = /^\d+(?:\.\d+){0,3}$/;
function parseVersion(v) {
  const s = String(v).trim().replace(/^v/i, "");
  if (!VERSION_RE.test(s)) return null;
  const parts = s.split(".").map(Number);
  if (parts.some((n) => n > 65535)) return null;
  return { text: s, parts };
}
function cmpVersion(a, b) {
  const pa = parseVersion(a).parts, pb = parseVersion(b).parts;
  for (let i = 0; i < 4; i++) {
    const x = pa[i] ?? 0, y = pb[i] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}
// Bump the 3rd segment. X.Y -> X.Y.1 ; X -> X.0.1 ; X.Y.Z.W -> X.Y.(Z+1) (4th dropped).
function bumpThird(v) {
  const p = parseVersion(v).parts.slice(0, 3);
  while (p.length < 3) p.push(0);
  p[2] += 1;
  if (p[2] > 65535) die("cannot bump " + v + ": third segment would exceed 65535");
  return p.join(".");
}

// ---------- helpers ----------
function run(cmd, args, o = {}) {
  return spawnSync(cmd, args, { cwd: ROOT, encoding: "utf8", ...o });
}
function git(args, o = {}) {
  return run("git", args, o);
}
function gitOut(args) {
  const r = git(args);
  if (r.status !== 0) die("git " + args.join(" ") + " failed: " + (r.stderr || "").trim());
  return r.stdout.trim();
}
function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); }
  catch (e) { die("cannot read " + path.relative(ROOT, file) + ": " + e.message); }
}
function pkgScripts() {
  const p = path.join(ROOT, "package.json");
  if (!fs.existsSync(p)) return {};
  try { return JSON.parse(fs.readFileSync(p, "utf8")).scripts || {}; } catch { return {}; }
}
function escapeRe(s) { return s.replace(/[.*+?^\${}()|[\]\\]/g, "\\$&"); }

// Read the version from a file. JSON files ("version" key), or JS/HTML via "match" regex
// (first capture group), or the first quoted dotted number.
function readVersionFrom(entry) {
  const file = path.join(ROOT, entry.path);
  if (!fs.existsSync(file)) die("version file not found: " + entry.path);
  const text = fs.readFileSync(file, "utf8");
  if (entry.match) {
    const m = new RegExp(entry.match).exec(text);
    if (!m) die("pattern " + entry.match + " not found in " + entry.path);
    return m[1] ?? m[0];
  }
  if (entry.path.endsWith(".json")) {
    let v;
    try { v = JSON.parse(text).version; } catch (e) { die("cannot parse " + entry.path + ": " + e.message); }
    if (typeof v !== "string") die('no "version" string in ' + entry.path);
    return v;
  }
  const m = /["'](\d+(?:\.\d+){1,3})["']/.exec(text);
  if (!m) die("could not find a version in " + entry.path + '; add a "match" regex in cws.config.json');
  return m[1];
}

// Return new text for a version file with oldV replaced by newV.
function updatedText(entry, oldV, newV) {
  const file = path.join(ROOT, entry.path);
  const text = fs.readFileSync(file, "utf8");
  if (entry.match) {
    const re = new RegExp(entry.match, "g");
    let count = 0;
    const out = text.replace(re, (...args) => {
      const full = args[0];
      const groups = args.slice(1, -2);
      const g1 = groups.length ? groups[0] : undefined;
      if (g1 === undefined) {
        if (!full.includes(oldV)) return full;
        count++;
        return full.split(oldV).join(newV);
      }
      if (g1 !== oldV) return full;
      count++;
      return full.replace(g1, newV);
    });
    if (!count) die("pattern " + entry.match + " did not match version " + oldV + " in " + entry.path);
    return out;
  }
  if (entry.path.endsWith(".json")) {
    const obj = JSON.parse(text);
    if (obj.version !== oldV) die(entry.path + " has version " + obj.version + ", expected " + oldV);
    obj.version = newV;
    const base = path.basename(entry.path);
    if ((base === "package.json" || base === "package-lock.json") && obj.packages && obj.packages[""] && obj.packages[""].version === oldV) {
      obj.packages[""].version = newV;
    }
    const indent = /\n(\s+)"/.exec(text)?.[1] ?? "  ";
    return JSON.stringify(obj, null, indent) + (text.endsWith("\n") ? "\n" : "");
  }
  // JS/HTML: replace a quoted occurrence, or "Version X", of the old version.
  const re = new RegExp("([\"']|\\bVersion\\s+)" + escapeRe(oldV) + "(?=[\"'<\\s]|$)", "g");
  let count = 0;
  const out = text.replace(re, (full, pre) => { count++; return pre + newV; });
  if (!count) die("could not find version " + oldV + " in " + entry.path + '; add a "match" regex in cws.config.json');
  return out;
}

// ---------- config ----------
const configPath = path.join(ROOT, "cws.config.json");
const config = fs.existsSync(configPath) ? readJson(configPath) : {};
const repoName = path.basename(ROOT);
const distDir = config.distDir === undefined ? (fs.existsSync(path.join(ROOT, "dist")) ? "dist" : ".") : config.distDir;
const zipName = (config.zipName || repoName + ".zip").replace(/\.zip$/, "") + ".zip";
const zipPath = path.join(ROOT, zipName);

// Version files: versionFiles (strings or {path, match}) else manifestPaths else auto-detect.
let versionFiles = [];
if (Array.isArray(config.versionFiles) && config.versionFiles.length) {
  versionFiles = config.versionFiles.map((e) => (typeof e === "string" ? { path: e } : { ...e }));
} else if (Array.isArray(config.manifestPaths) && config.manifestPaths.length) {
  versionFiles = config.manifestPaths.map((e) => (typeof e === "string" ? { path: e } : { ...e }));
} else {
  for (const c of ["manifest.json", "src/manifest.json", "public/manifest.json"]) {
    if (fs.existsSync(path.join(ROOT, c))) { versionFiles = [{ path: c }]; break; }
  }
  if (!versionFiles.length && fs.existsSync(path.join(ROOT, "package.json"))) versionFiles = [{ path: "package.json" }];
}
if (!versionFiles.length) die("no version source found (set versionFiles or manifestPaths in cws.config.json)");

// Keep package.json / package-lock.json in sync when they carry the same version.
const syncFiles = [];
if (config.syncPackageJson !== false) {
  for (const f of ["package.json", "package-lock.json"]) {
    if (versionFiles.some((e) => e.path === f)) continue;
    const p = path.join(ROOT, f);
    if (!fs.existsSync(p)) continue;
    try { if (typeof JSON.parse(fs.readFileSync(p, "utf8")).version === "string") syncFiles.push({ path: f, sync: true }); } catch {}
  }
}

// ---------- git preflight ----------
if (git(["rev-parse", "--is-inside-work-tree"]).status !== 0) die(ROOT + " is not a git repository");
const top = gitOut(["rev-parse", "--show-toplevel"]);
if (fs.realpathSync(top) !== fs.realpathSync(ROOT)) die("scripts/ must live at the repository root's scripts/ (found root " + top + ")");
const branch = gitOut(["rev-parse", "--abbrev-ref", "HEAD"]);
const dirty = gitOut(["status", "--porcelain"]);
if (dirty) die("working tree has uncommitted changes; commit or stash them first:\n" + dirty);

const localVersionRaw = readVersionFrom(versionFiles[0]);
const localV = parseVersion(localVersionRaw);
if (!localV) die('current version "' + localVersionRaw + '" in ' + versionFiles[0].path + " is not a valid Chrome version");
const localVersion = localV.text;
for (const e of versionFiles.slice(1)) {
  const v = readVersionFrom(e);
  if (parseVersion(v)?.text !== localVersion) warn(e.path + " says " + v + ", but " + versionFiles[0].path + " says " + localVersion + "; it will be set to the new version");
}

// ---------- baseline: local, git tags, store ----------
const candidates = [{ version: localVersion, source: "local " + versionFiles[0].path }];

function tagVersionsFromLines(lines) {
  const out = [];
  for (const line of lines) {
    const name = line.replace(/^.*refs\/tags\//, "").replace(/\^\{\}$/, "").trim();
    const m = /^v?(\d+(?:\.\d+){0,3})$/.exec(name);
    if (m && parseVersion(m[1])) out.push({ tag: name, version: m[1] });
  }
  return out;
}
const allTags = [];
allTags.push(...tagVersionsFromLines(gitOut(["tag", "-l"]).split("\n").filter(Boolean)).map((t) => ({ ...t, where: "local tag" })));
const hasOrigin = git(["remote", "get-url", "origin"]).status === 0;
if (hasOrigin && !opts.offline) {
  const r = git(["ls-remote", "--tags", "origin", "v*"], { timeout: 15000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  if (r.status === 0) allTags.push(...tagVersionsFromLines(r.stdout.split("\n").filter(Boolean)).map((t) => ({ ...t, where: "remote tag" })));
  else warn("could not list tags on origin (" + (r.signal ? "timed out" : (r.stderr || "").trim().split("\n")[0]) + "); using local tags only");
}
if (allTags.length) {
  allTags.sort((a, b) => cmpVersion(a.version, b.version));
  const hi = allTags[allTags.length - 1];
  candidates.push({ version: hi.version, source: hi.where + " " + hi.tag });
}

// Chrome Web Store credentials (same format as deploy-cws.sh).
function loadCredentials() {
  const creds = { id: process.env.CWS_CLIENT_ID, secret: process.env.CWS_CLIENT_SECRET, refresh: process.env.CWS_REFRESH_TOKEN };
  const file = process.env.CWS_CREDENTIALS_FILE || path.join(process.env.HOME || "", ".config", "cws-deploy", "credentials.env");
  if ((!creds.id || !creds.secret || !creds.refresh) && fs.existsSync(file)) {
    for (const line of fs.readFileSync(file, "utf8").split("\n")) {
      const m = /^\s*(?:export\s+)?(CWS_CLIENT_ID|CWS_CLIENT_SECRET|CWS_REFRESH_TOKEN)\s*=\s*(.*?)\s*$/.exec(line);
      if (!m) continue;
      let val = m[2];
      if (/^(["']).*\1$/.test(val)) val = val.slice(1, -1);
      const key = { CWS_CLIENT_ID: "id", CWS_CLIENT_SECRET: "secret", CWS_REFRESH_TOKEN: "refresh" }[m[1]];
      if (!creds[key]) creds[key] = val;
    }
  }
  return creds.id && creds.secret && creds.refresh ? creds : null;
}
function curl(args, timeoutSec = 15) {
  return run("curl", ["-sS", "-L", "--max-time", String(timeoutSec), ...args]);
}
function storeVersionFromApi(extensionId) {
  const creds = loadCredentials();
  if (!creds) return null;
  const tokenUrl = process.env.CWS_TOKEN_URL || "https://oauth2.googleapis.com/token";
  const apiBase = process.env.CWS_API_BASE || "https://www.googleapis.com";
  const body = new URLSearchParams({ client_id: creds.id, client_secret: creds.secret, refresh_token: creds.refresh, grant_type: "refresh_token" }).toString();
  const t = curl(["-X", "POST", "--data", body, tokenUrl]);
  let token;
  try { token = JSON.parse(t.stdout).access_token; } catch {}
  if (!token) { warn("Chrome Web Store API: could not get an access token; using the public store page"); return null; }
  const r = curl(["-H", "Authorization: Bearer " + token, "-H", "x-goog-api-version: 2", apiBase + "/chromewebstore/v1.1/items/" + extensionId + "?projection=DRAFT"]);
  try {
    const j = JSON.parse(r.stdout);
    if (j.crxVersion && parseVersion(j.crxVersion)) return j.crxVersion;
    warn("Chrome Web Store API: no crxVersion in response (" + JSON.stringify(j).slice(0, 200) + "); using the public store page");
  } catch { warn("Chrome Web Store API: unreadable response; using the public store page"); }
  return null;
}
// The public listing's Details section: <div class="QDHp8e">Version</div><div class="nBZElf">1.4.1</div>
function parseStorePageVersion(html) {
  const m = /<div class="QDHp8e">\s*Version\s*<\/div>\s*<div[^>]*>\s*(\d+(?:\.\d+){0,3})\s*<\/div>/.exec(html);
  return m && parseVersion(m[1]) ? m[1] : null;
}
function storeVersionFromPage(extensionId) {
  const base = process.env.CWS_STORE_PAGE_BASE || "https://chromewebstore.google.com/detail/";
  const r = curl(["-A", "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36", base + extensionId], 15);
  if (r.status !== 0) { warn("could not fetch the Chrome Web Store page (" + ((r.stderr || "").trim() || "curl failed") + ")"); return null; }
  const v = parseStorePageVersion(r.stdout);
  if (!v) warn("could not find the published version on the Chrome Web Store page (not published yet, or page layout changed)");
  return v;
}

const extensionId = process.env.CWS_EXTENSION_ID || config.extensionId;
if (opts.offline) {
  info("Store/remote check: skipped (--offline)");
} else if (process.env.CWS_STORE_VERSION_OVERRIDE) {
  const v = process.env.CWS_STORE_VERSION_OVERRIDE;
  if (!parseVersion(v)) die('CWS_STORE_VERSION_OVERRIDE="' + v + '" is not a valid version');
  candidates.push({ version: parseVersion(v).text, source: "Chrome Web Store (CWS_STORE_VERSION_OVERRIDE)" });
} else if (extensionId) {
  const api = storeVersionFromApi(extensionId);
  if (api) candidates.push({ version: parseVersion(api).text, source: "Chrome Web Store draft/upload (API)" });
  const page = storeVersionFromPage(extensionId);
  if (page) candidates.push({ version: page, source: "Chrome Web Store published listing" });
} else {
  info("Store check: skipped (no extensionId in cws.config.json)");
}

candidates.sort((a, b) => cmpVersion(a.version, b.version));
const baseline = candidates[candidates.length - 1];
info("Known versions:");
for (const c of candidates) info("  " + c.version.padEnd(12) + " " + c.source);
if (cmpVersion(baseline.version, localVersion) > 0) {
  warn(baseline.source + " has " + baseline.version + ", newer than local " + localVersion + "; basing the new version on " + baseline.version);
}

// ---------- new version ----------
let newVersion;
let needsConfirm = false;
if (opts.version == null) {
  newVersion = bumpThird(baseline.version);
} else {
  const p = parseVersion(opts.version);
  if (!p) die("-T " + opts.version + " is not a valid Chrome Web Store version (1-4 dot-separated integers, each 0..65535)");
  newVersion = p.text;
  if (cmpVersion(newVersion, baseline.version) <= 0) {
    warn("-T " + newVersion + " is not newer than " + baseline.version + " (" + baseline.source + "). The Chrome Web Store rejects uploads that are not newer than the uploaded version.");
    needsConfirm = true;
  }
}

const tagName = "v" + newVersion;
if (!opts.noTag && git(["rev-parse", "-q", "--verify", "refs/tags/" + tagName]).status === 0) die("git tag " + tagName + " already exists");
if (!opts.noTag && allTags.some((t) => t.tag === tagName || t.tag === newVersion)) die("git tag " + tagName + " already exists on origin");

// ---------- plan ----------
const filesToUpdate = [...versionFiles, ...syncFiles.filter((s) => {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(ROOT, s.path), "utf8")).version;
    if (v !== localVersion) { warn(s.path + " version " + v + " differs from " + localVersion + "; leaving it unchanged"); return false; }
    return true;
  } catch { return false; }
})];
const scripts = pkgScripts();
const zipSourceDesc = Array.isArray(config.zipInclude) && config.zipInclude.length
  ? config.zipInclude.join(", ")
  : distDir === "." ? "repo root" : distDir + "/";

info("");
info("Plan" + (opts.dryRun ? " (dry run)" : "") + ":");
info("  current local version : " + localVersion);
info("  highest known version : " + baseline.version + " (" + baseline.source + ")");
info("  new version           : " + newVersion + (opts.version == null ? " (auto bump of 3rd number)" : " (from -T)"));
info("  files to update       : " + filesToUpdate.map((e) => e.path).join(", "));
info("  build                 : " + (scripts.build ? "npm run build" : "(no build script)"));
info("  test                  : " + (opts.noTest ? "skipped (--no-test)" : scripts.test ? "npm test" : "(no test script)"));
info("  zip                   : " + zipName + " from " + zipSourceDesc + ", manifest.json at zip root");
info("  commit                : Release " + tagName);
info("  tag                   : " + (opts.noTag ? "skipped (--no-tag)" : tagName + " (annotated)"));
info("  deploy                : " + (opts.deploy ? "scripts/deploy-cws.sh" + (opts.draft ? " --draft" : "") : "no (pass --deploy)"));

async function confirmNotNewer() {
  if (!needsConfirm) return;
  if (opts.force) { warn("--force given; continuing anyway"); return; }
  if (opts.dryRun) { warn("dry run: a real run would ask on a terminal, or refuse unless --force is given"); return; }
  if (process.stdin.isTTY) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
    const answer = await new Promise((res) => rl.question("Continue anyway? [y/N] ", res));
    rl.close();
    if (/^y(es)?$/i.test(answer.trim())) return;
    die("aborted");
  }
  die(newVersion + " is not newer than " + baseline.version + "; pass --force to use it anyway");
}
await confirmNotNewer();

if (opts.dryRun) {
  info("\nDry run: nothing was changed.");
  process.exit(0);
}

// ---------- apply ----------
const written = [];
function restore() {
  for (const w of written) fs.writeFileSync(path.join(ROOT, w.path), w.before);
  if (written.length) console.error("release.sh: restored version files");
}
try {
  for (const e of filesToUpdate) {
    const file = path.join(ROOT, e.path);
    const before = fs.readFileSync(file, "utf8");
    const oldV = e.sync ? JSON.parse(before).version : parseVersion(readVersionFrom(e))?.text ?? readVersionFrom(e);
    if (e.sync && oldV !== localVersion) continue;
    const after = updatedText(e, oldV, newVersion);
    written.push({ path: e.path, before });
    fs.writeFileSync(file, after);
    info("updated " + e.path + ": " + oldV + " -> " + newVersion);
  }

  if (scripts.build) {
    info("running npm run build");
    const r = run("npm", ["run", "build"], { stdio: "inherit" });
    if (r.status !== 0) throw new Error("npm run build failed");
  }
  if (!opts.noTest && scripts.test) {
    info("running npm test");
    const r = run("npm", ["test"], { stdio: "inherit" });
    if (r.status !== 0) throw new Error("npm test failed");
  }

  // Zip.
  let srcDir = path.join(ROOT, distDir);
  if (!fs.existsSync(path.join(srcDir, "manifest.json"))) {
    if (distDir !== "." && fs.existsSync(path.join(ROOT, "manifest.json"))) srcDir = ROOT;
    else throw new Error("no manifest.json in " + (path.relative(ROOT, srcDir) || ".") + "; check distDir in cws.config.json");
  }
  fs.rmSync(zipPath, { force: true });
  let zipArgs;
  if (Array.isArray(config.zipInclude) && config.zipInclude.length) {
    for (const f of config.zipInclude) if (!fs.existsSync(path.join(srcDir, f))) throw new Error("zipInclude entry not found: " + f);
    zipArgs = ["-r", "-q", zipPath, ...config.zipInclude];
  } else {
    zipArgs = ["-r", "-q", zipPath, "."];
  }
  const zr = run("zip", zipArgs, { cwd: srcDir });
  if (zr.status !== 0) throw new Error("zip failed: " + (zr.stderr || "").trim());
  const listing = run("unzip", ["-Z1", zipPath]).stdout.split("\n").map((s) => s.replace(/^\.\//, ""));
  if (!listing.includes("manifest.json")) throw new Error(zipName + " does not have manifest.json at its root");
  let ztext = run("unzip", ["-p", zipPath, "manifest.json"]).stdout;
  if (!ztext.trim()) ztext = run("unzip", ["-p", zipPath, "./manifest.json"]).stdout;
  const zmanifest = JSON.parse(ztext);
  if (zmanifest.version !== newVersion) throw new Error(zipName + " manifest.json has version " + zmanifest.version + ", expected " + newVersion);
  info("built " + zipName + " (manifest version " + zmanifest.version + ")");

  // Commit + tag.
  const add = git(["add", "--", ...written.map((w) => w.path)]);
  if (add.status !== 0) throw new Error("git add failed: " + add.stderr);
  const staged = gitOut(["diff", "--cached", "--name-only"]);
  if (staged) {
    const c = git(["commit", "-q", "-m", "Release " + tagName]);
    if (c.status !== 0) throw new Error("git commit failed: " + (c.stderr || c.stdout));
    info("committed: Release " + tagName);
  } else {
    info("no version file changed; nothing to commit");
  }
  if (!opts.noTag) {
    const t = git(["tag", "-a", tagName, "-m", "Release " + tagName]);
    if (t.status !== 0) throw new Error("git tag failed: " + t.stderr);
    info("tagged: " + tagName);
  }
} catch (e) {
  restore();
  die(e.message);
}

info("");
info("To publish the source when ready:  git push origin " + branch + (opts.noTag ? "" : " --follow-tags"));

if (opts.deploy) {
  const args = [path.join(SCRIPT_DIR, "deploy-cws.sh"), "--zip", zipPath];
  if (opts.draft) args.push("--draft");
  const r = run(args[0], args.slice(1), { stdio: "inherit" });
  process.exit(r.status ?? 1);
}
XI7_NODE_EOF
