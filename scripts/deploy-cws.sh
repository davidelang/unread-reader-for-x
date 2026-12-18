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
// scripts/deploy-cws.sh — upload the built zip to the Chrome Web Store and (unless --draft)
// submit it for review, using the Chrome Web Store Publish API.
// Generic: copy unchanged into any extension repo; per-repo settings live in cws.config.json.
// Secrets live only in env vars or ~/.config/cws-deploy/credentials.env, never in the repo.
//
// Usage: scripts/deploy-cws.sh [--zip <path>] [--draft] [--dry-run]
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = process.env.XI7_DIR || path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPT_DIR, "..");

const USAGE = [
  "Usage: scripts/deploy-cws.sh [--zip <path>] [--draft] [--dry-run]",
  "",
  "  --zip <path>   zip to upload (default: <zipName> from cws.config.json, else <repo>.zip)",
  "  --draft        upload only; do not submit for review",
  "  --dry-run      show what would be uploaded and where; contact nothing",
  "",
  "Credentials: CWS_CLIENT_ID, CWS_CLIENT_SECRET, CWS_REFRESH_TOKEN in the environment or in",
  "~/.config/cws-deploy/credentials.env. Without them, prints manual upload instructions.",
].join("\n");

function die(msg) { console.error("deploy-cws.sh: error: " + msg); process.exit(1); }

const opts = { zip: null, draft: false, dryRun: false };
{
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--zip") { if (i + 1 >= argv.length) die("--zip needs a path"); opts.zip = argv[++i]; }
    else if (a.startsWith("--zip=")) opts.zip = a.slice(6);
    else if (a === "--draft") opts.draft = true;
    else if (a === "--dry-run" || a === "-n") opts.dryRun = true;
    else if (a === "-h" || a === "--help") { console.log(USAGE); process.exit(0); }
    else die("unknown argument: " + a + "\n\n" + USAGE);
  }
}

const configPath = path.join(ROOT, "cws.config.json");
let config = {};
if (fs.existsSync(configPath)) {
  try { config = JSON.parse(fs.readFileSync(configPath, "utf8")); }
  catch (e) { die("cannot parse cws.config.json: " + e.message); }
}
const extensionId = process.env.CWS_EXTENSION_ID || config.extensionId || "";
const publisherId = process.env.CWS_PUBLISHER_ID || config.publisherId || "";
const repoName = path.basename(ROOT);
const zipName = (config.zipName || repoName + ".zip").replace(/\.zip$/, "") + ".zip";
const zipPath = path.resolve(ROOT, opts.zip || zipName);

const consoleUrl = publisherId && extensionId
  ? "https://chrome.google.com/webstore/devconsole/" + publisherId + "/" + extensionId + "/edit/package"
  : "https://chrome.google.com/webstore/devconsole/";

function loadCredentials() {
  const creds = { id: process.env.CWS_CLIENT_ID, secret: process.env.CWS_CLIENT_SECRET, refresh: process.env.CWS_REFRESH_TOKEN };
  const file = process.env.CWS_CREDENTIALS_FILE || path.join(process.env.HOME || "", ".config", "cws-deploy", "credentials.env");
  let fromFile = false;
  if ((!creds.id || !creds.secret || !creds.refresh) && fs.existsSync(file)) {
    fromFile = true;
    for (const line of fs.readFileSync(file, "utf8").split("\n")) {
      const m = /^\s*(?:export\s+)?(CWS_CLIENT_ID|CWS_CLIENT_SECRET|CWS_REFRESH_TOKEN)\s*=\s*(.*?)\s*$/.exec(line);
      if (!m) continue;
      let val = m[2];
      if (/^(["']).*\1$/.test(val)) val = val.slice(1, -1);
      const key = { CWS_CLIENT_ID: "id", CWS_CLIENT_SECRET: "secret", CWS_REFRESH_TOKEN: "refresh" }[m[1]];
      if (!creds[key]) creds[key] = val;
    }
  }
  return { creds: creds.id && creds.secret && creds.refresh ? creds : null, file, fromFile };
}

function zipVersion() {
  if (!fs.existsSync(zipPath)) return null;
  const r = spawnSync("unzip", ["-p", zipPath, "manifest.json"], { encoding: "utf8" });
  try { return JSON.parse(r.stdout).version; } catch { return null; }
}

function manualInstructions(reason) {
  console.log("");
  console.log(reason);
  console.log("  Zip ready for upload : " + zipPath + (fs.existsSync(zipPath) ? "" : "  (not built yet; run scripts/release.sh)"));
  const v = zipVersion();
  if (v) console.log("  Zip manifest version : " + v);
  console.log("  Developer Console    : " + consoleUrl);
  console.log("");
  console.log("Manual upload: open the Developer Console link, choose Package > Upload new package,");
  console.log("pick the zip, then click Submit for review.");
  console.log("");
  console.log("For one-command API upload/publish, create ~/.config/cws-deploy/credentials.env");
  console.log("(chmod 600) containing:");
  console.log("  CWS_CLIENT_ID=...");
  console.log("  CWS_CLIENT_SECRET=...");
  console.log("  CWS_REFRESH_TOKEN=...");
  console.log("See scripts/README.md for how to get these OAuth values.");
}

const { creds, file } = loadCredentials();

if (opts.dryRun) {
  console.log("Dry run: would upload " + zipPath + (fs.existsSync(zipPath) ? "" : " (not built yet)"));
  const v = zipVersion();
  if (v) console.log("  zip manifest version: " + v);
  console.log("  extension id        : " + (extensionId || "(not set)"));
  console.log("  action              : " + (opts.draft ? "upload only (draft)" : "upload and submit for review"));
  console.log("  API credentials     : " + (creds ? "configured" : "not configured (" + file + ")"));
  console.log("  Developer Console   : " + consoleUrl);
  process.exit(0);
}

if (!fs.existsSync(zipPath)) die("zip not found: " + zipPath + " (run scripts/release.sh first)");
if (!extensionId) die("no extensionId (set it in cws.config.json or CWS_EXTENSION_ID)");

if (!creds) {
  manualInstructions("Chrome Web Store API credentials are not configured; nothing was uploaded.");
  process.exit(0);
}

function curl(args) {
  const r = spawnSync("curl", ["-sS", "--max-time", "300", "-w", "\n%{http_code}", ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) die("curl failed: " + (r.stderr || "").trim());
  const idx = r.stdout.lastIndexOf("\n");
  const body = r.stdout.slice(0, idx);
  const status = Number(r.stdout.slice(idx + 1));
  let json = null;
  try { json = JSON.parse(body); } catch {}
  return { status, body, json };
}
function describeErrors(res) {
  const j = res.json;
  const parts = ["HTTP " + res.status];
  if (j?.error) parts.push(typeof j.error === "string" ? j.error + (j.error_description ? ": " + j.error_description : "") : JSON.stringify(j.error));
  if (j?.uploadState) parts.push("uploadState=" + j.uploadState);
  if (j?.itemError) parts.push("itemError=" + JSON.stringify(j.itemError));
  if (j?.status) parts.push("status=" + JSON.stringify(j.status));
  if (j?.statusDetail) parts.push("statusDetail=" + JSON.stringify(j.statusDetail));
  if (!j) parts.push(res.body.slice(0, 500));
  return parts.join("; ");
}

const tokenUrl = process.env.CWS_TOKEN_URL || "https://oauth2.googleapis.com/token";
const apiBase = process.env.CWS_API_BASE || "https://www.googleapis.com";

const tokenRes = curl(["-X", "POST", tokenUrl,
  "--data-urlencode", "client_id=" + creds.id,
  "--data-urlencode", "client_secret=" + creds.secret,
  "--data-urlencode", "refresh_token=" + creds.refresh,
  "--data-urlencode", "grant_type=refresh_token"]);
const token = tokenRes.json?.access_token;
if (!token) die("OAuth token exchange failed: " + describeErrors(tokenRes));

console.log("Uploading " + zipPath + " to Chrome Web Store item " + extensionId + " ...");
let up = curl(["-X", "PUT", "-H", "Authorization: Bearer " + token, "-H", "x-goog-api-version: 2",
  "-T", zipPath, apiBase + "/upload/chromewebstore/v1.1/items/" + extensionId]);
let state = up.json?.uploadState;
for (let i = 0; state === "IN_PROGRESS" && i < 30; i++) {
  spawnSync("sleep", ["5"]);
  up = curl(["-H", "Authorization: Bearer " + token, "-H", "x-goog-api-version: 2",
    apiBase + "/chromewebstore/v1.1/items/" + extensionId + "?projection=DRAFT"]);
  state = up.json?.uploadState;
}
if (up.status !== 200 || state !== "SUCCESS") die("upload failed: " + describeErrors(up));
console.log("Upload succeeded (uploadState=SUCCESS)" + (up.json?.crxVersion ? ", draft version " + up.json.crxVersion : "") + ".");

if (opts.draft) {
  console.log("Left as a draft (--draft). Review and submit at: " + consoleUrl);
  process.exit(0);
}

const pub = curl(["-X", "POST", "-H", "Authorization: Bearer " + token, "-H", "x-goog-api-version: 2",
  "-H", "Content-Length: 0", apiBase + "/chromewebstore/v1.1/items/" + extensionId + "/publish"]);
const st = pub.json?.status;
const okStates = ["OK", "ITEM_PENDING_REVIEW"];
if (pub.status !== 200 || !Array.isArray(st) || !st.some((s) => okStates.includes(s))) {
  die("submit for review failed: " + describeErrors(pub));
}
console.log("Submitted for review (status=" + st.join(",") + ").");
console.log("Developer Console: " + consoleUrl);
XI7_NODE_EOF
