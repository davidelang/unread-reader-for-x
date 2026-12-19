import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import { writeIcons } from "./icons.js";
import { READER_VERSION } from "../src/lib/version.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(root, "dist");

const manifest = {
  manifest_version: 3,
  name: "Unread Reader for X",
  version: READER_VERSION,
  description:
    "Oldest-first unread Following. Groups quotes, threads, and conversations. Shared seen posts. Ranked +50. Not affiliated with X Corp.",
  permissions: ["storage"],
  host_permissions: ["https://x.com/*", "https://twitter.com/*", "https://abs.twimg.com/*"],
  icons: {
    16: "icons/icon16.png",
    48: "icons/icon48.png",
    128: "icons/icon128.png",
  },
  action: {
    default_title: "Unread Reader for X",
    default_popup: "popup.html",
    default_icon: {
      16: "icons/icon16.png",
      48: "icons/icon48.png",
    },
  },
  content_scripts: [
    {
      matches: ["https://x.com/*", "https://twitter.com/*"],
      js: ["bridge.js"],
      run_at: "document_start",
      world: "MAIN",
    },
    {
      matches: ["https://x.com/*", "https://twitter.com/*"],
      js: ["content.js"],
      css: ["reader.css"],
      run_at: "document_start",
    },
  ],
};

await mkdir(dist, { recursive: true });
await esbuild.build({
  absWorkingDir: root,
  entryPoints: ["src/content/boot.js"],
  bundle: true,
  // CWS_PACKED=1 marks the bundle as a packed release build (Testing button off).
  define: { __IS_PACKED_BUILD__: process.env.CWS_PACKED === "1" ? "true" : "false" },
  format: "iife",
  outfile: "dist/content.js",
  target: ["chrome111"],
  legalComments: "none",
});
await cp(path.join(root, "src/page/bridge.js"), path.join(dist, "bridge.js"));
await cp(path.join(root, "src/content/reader.css"), path.join(dist, "reader.css"));
await cp(path.join(root, "src/popup/popup.html"), path.join(dist, "popup.html"));
await writeIcons(path.join(dist, "icons"));
await writeFile(path.join(dist, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
await writeFile(path.join(dist, "README.md"), await readFile(path.join(root, "README.md"), "utf8"));
await writeFile(path.join(dist, "PRIVACY.md"), await readFile(path.join(root, "PRIVACY.md"), "utf8"));
console.log(`Built ${dist} (${process.env.CWS_PACKED === "1" ? "packed" : "unpacked"} build)`);
