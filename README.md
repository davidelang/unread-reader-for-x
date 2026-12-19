# Unread Reader for X

Unread Reader for X is a Manifest V3 extension for the signed-in home timeline on x.com. It reads the session already in your browser. It does not need a paid X API key.

**Independent project, not affiliated with X Corp.**

Site: [unread-reader-for-x.lang.hm](https://unread-reader-for-x.lang.hm/). Source: [github.com/davidelang/unread-reader-for-x](https://github.com/davidelang/unread-reader-for-x).

On Following (Recent) it pulls an oldest-first unread batch back to your caught-up time, then moves that marker forward. **Grouping multiple quote-replies to the same post** puts every reaction in one card, so you read the quoted post once. Same-author threads and cross-author reply conversations each become one card too. Seen post ids are shared across For you, Following · Recent, and Following · Relevant, so a post you already read in one view is left out of the others. For you and Following · Relevant use **+50** to load the next 50 unseen posts and do not move the Following watermark.

Seen ids, the watermark, and preferences stay in this browser. Privacy: [unread-reader-for-x.lang.hm/privacy](https://unread-reader-for-x.lang.hm/privacy/) and [PRIVACY.md](PRIVACY.md). The GitHub copy is [PRIVACY.md on master](https://github.com/davidelang/unread-reader-for-x/blob/master/PRIVACY.md).

## Optional tips

Tips are voluntary and go to the author, not to Google.

- [PayPal](https://paypal.me/todlang). PayPal keeps $0.51 of a $1 donation, so a larger tip or Zelle goes further.
- Zelle: `david@lang.hm` (no fees).

## Install unpacked

Works in Chrome, Brave, Edge, Vivaldi, and other Chromium browsers.

1. `npm install`
2. `npm test`
3. `npm run build`
4. Open the browser’s extensions page:
   - Chrome: `chrome://extensions`
   - Brave: `brave://extensions`
   - Edge: `edge://extensions`
   - Vivaldi: `vivaldi://extensions`
   - Chromium: `chrome://extensions`
5. Turn on **Developer mode**.
6. Choose **Load unpacked** and select the `dist/` folder.
7. Open [x.com/home](https://x.com/home) while signed in, then click **Reader**.

### Testing button (unpacked builds only)

An unpacked `dist/` built with `npm run build` shows a **Testing** button in the
reader sidebar, next to **About** (an icon in the collapsed sidebar). It is hidden in
the Chrome Web Store build: `./build` builds the release zip with
`npm run build:packed` (`CWS_PACKED=1`, which sets `IS_PACKED_BUILD = true`) and then
rebuilds `dist/` as an unpacked build, and the reader also hides the button whenever
the installed manifest has the `update_url` that the Chrome Web Store adds.

**Testing** runs a read-only live compatibility check (home tab DOM, GraphQL capture
hook, parsed feed and raw timeline schema, IndexedDB/sessionStorage). It never marks
posts seen or changes the saved session. The panel and the report list **only failing
checks**; when everything is fine it just says "All 4 checks passed". A failure
includes the source data needed to reproduce it (raw GraphQL entries, the tab DOM
snippet and pathname, or storage error details), with cookies, authorization, bearer,
and CSRF tokens removed. **Re-run** repeats the checks, **Copy report** copies the JSON,
and **Download report** saves it as a `.json` file. The downloaded report will
probably contain personal information from the live X timeline or page.

`dist/` is build output. Rebuild it after you change the source.

## Use

**Reader** covers the native home timeline. **Native X** puts the original site back. The reader only turns on at `x.com/home`.

Opening it detects the tab you are on: **For you**, **Following · Recent**, or **Following · Relevant**. There is no mode switcher. Only Following · Recent moves the caught-up time.

**Pull unread** on Following · Recent loads posts since that time, oldest first. The first pull, before any marker exists, loads the last 6 hours. **Load older** in the sidebar reaches further back by hours (up to 168) or by a **Since** calendar day, and does not move the marker backward. When Pull unread finds nothing new, that button is muted but still clickable.

**+50** on For you and Following · Relevant pages the ranked timeline until 50 unseen posts, 10 pages, or the end of the cursor. Already-seen posts are skipped.

**Oldest first** is the default. The button switches to newest first on Following · Recent, and cycles Ranked / Oldest / Newest on the ranked feeds. Inside a quote group, comments follow that order and the quoted post stays underneath. Inside a thread or conversation, the parts stay oldest-to-newest.

**Remember seen** keeps post ids for 5 days by default (1–14 days) in the IndexedDB database `unread-reader-for-x`. Preferences stay in `chrome.storage.local`. Plain reposts of a post you already saw are dropped.

**Grouping multiple quote-replies to the same post** shows all of those reactions together, with the quoted post written once underneath. A same-author chain is **Thread · N posts**. A reply to someone else’s post that is also on screen is **Conversation · N posts**. Each part keeps its own author, time, Open, Like, and Reply.

Inline replies can run past 280 characters. Past that, the reader sends `CreateNoteTweet` instead of `CreateTweet`. The draft stays if X rejects it.

**Open** is a normal link to `https://x.com/<user>/status/<id>`.

## Develop

```
npm test
npm run build
```

`npm test` runs the timeline, grouping, paging, and reader tests with Node’s test runner. Timeline behavior lives in `src/lib/`. `src/content/` is the reader UI. `src/page/bridge.js` watches page traffic for GraphQL query ids. `src/storage/` is the IndexedDB seen-post store.

X rotates GraphQL query ids. The extension prefers a request captured from x.com, then a script scan, then a built-in snapshot. **Connection** shows which source is in use.

## Troubleshooting

- **No session cookie.** Sign in on x.com and reload the tab. The reader needs the `ct0` cookie from that session.
- **Empty pull while Following has posts.** Click Following, scroll once, then pull again.
- **Like or reply fails.** Use Like or Reply once on the native site so the reader can capture those mutations, or click **Scan X scripts**.
- **Seen posts disappeared after 5 days.** That is the retention window. Raise **Remember seen** if you want them kept longer. Clearing site data for x.com deletes the local store.
- **The Reader button is missing.** It only appears on `x.com/home`.

## Release & deploy

`./build` bumps the version, builds, tests, zips, commits `Release vX.Y.Z`, and creates the annotated tag `vX.Y.Z`. It never pushes; it prints the `git push origin master --follow-tags` command to run when ready.

```
./build                 # bump the 3rd number past the highest known version (e.g. 1.4.1 -> 1.4.2)
./build -T 1.5.0        # use this version instead
./build --dry-run       # show the plan, change nothing
./build --deploy        # also upload to the Chrome Web Store and submit for review
./deploy [--draft]      # upload the built zip (draft = upload only)
```

The new version is always based on the highest of the local version, git `v*` tags (local and on origin), and the Chrome Web Store version, so releases from different machines don't collide. See below for all options, Chrome Web Store API credentials, and how other extension repos reuse the same scripts with their own `cws.config.json`.

## Release & deploy details

`./build` and `./deploy` are generic. They are Node scripts
(run through a small bash wrapper so prompts can read the terminal) and need only `node`, `git`, `zip`, `unzip`
and `curl`. There are no npm dependencies.

### Reusing them in another extension repo (e.g. History Pruner for YouTube)

1. Copy `./build`, `./deploy` and `./cws-login` unchanged into that repo's top level.
2. `chmod +x ./build ./deploy ./cws-login`
3. Add that repo's own `cws.config.json` at its root.
4. Make sure `.gitignore` ignores `*.zip` and credential files (see below).

Example for a repo whose extension files live at the repo root (no build step):

```json
{
  "extensionId": "<its Chrome Web Store id, once known>",
  "publisherId": "<developer console publisher id>",
  "zipName": "history-pruner-for-youtube.zip",
  "distDir": ".",
  "manifestPaths": ["manifest.json"],
  "zipInclude": ["manifest.json", "PRIVACY.md", "README.md", "background.js",
                 "pruner.html", "pruner.css", "pruner.js", "youtube.js",
                 "storage.js", "icons"]
}
```

`zipInclude` keeps repo sources such as tests and scripts out of the zip. Without it,
everything in `distDir` is zipped, except the release tooling and development files listed below.

### cws.config.json keys

| key | meaning |
| --- | --- |
| `extensionId` | Chrome Web Store item id. Used for the store version check and API upload. |
| `publisherId` | Developer Console publisher id, only used to print the Package page URL. |
| `zipName` | Output zip (default `<repo-dir>.zip`). |
| `distDir` | Folder whose contents go in the zip, `manifest.json` at the zip root (default `dist` if it exists, else `.`). |
| `zipInclude` | Optional list of files/folders inside `distDir` to zip instead of everything. |
| `manifestPaths` | Source file(s) holding the version. The first is the primary version source. JSON files use their `"version"` key. |
| `versionFiles` | Optional. Same as `manifestPaths` but may list non-manifest files, as strings or `{"path": ..., "match": "<regex with one capture group>"}`. Overrides `manifestPaths` for version updates. |
| `syncPackageJson` | Default `true`: also update `package.json` and `package-lock.json` when their version equals the primary version. A `package.json` whose version differs is left alone with a warning. |

Unread Reader for X generates `dist/manifest.json` during `npm run build` from
`src/lib/version.js`, and shows the version in `src/popup/popup.html`. Its
`versionFiles` therefore lists both, with `match` regexes.

### ./build

```
./build [-T <version>] [--deploy] [--draft] [--dry-run] [--no-tag]
                   [--no-test] [--offline] [--force]
```

- With no `-T`, the 3rd version number is bumped on the **highest known version**:
  `X.Y.Z` -> `X.Y.(Z+1)`; `X.Y` -> `X.Y.1`; `X` -> `X.0.1`; `X.Y.Z.W` -> `X.Y.(Z+1)`
  (the 4th number is dropped). The highest known version is the maximum of:
  - the local source version,
  - the highest `v*` git tag, local and on `origin` (`git ls-remote`, 15 s timeout;
    a network failure is a warning),
  - the Chrome Web Store version, when `extensionId` is set:
    - the published and submitted versions from the Chrome Web Store API v2
      (`GET https://chromewebstore.googleapis.com/v2/publishers/<publisherId>/items/<id>:fetchStatus`) when API credentials exist,
    - and the published version on `https://chromewebstore.google.com/detail/<id>`.

  So if another machine already uploaded 1.4.5 while this checkout says 1.4.1, the
  auto bump produces 1.4.6 and says which source was higher.
- `-T <version>` (`1.5.0` or `v1.5.0`) sets that version. It must be 1-4 dot-separated
  integers from 0 to 65535. If it is not newer than the highest known version, the
  script warns and names the higher version and its source. With `--force` (or
  `--force-version`) it warns and continues. On a terminal it asks
  `Continue anyway? [y/N]`. Otherwise it stops with a non-zero exit.
- `--offline` skips the remote tag lookup and the store check.
- `CWS_STORE_VERSION_OVERRIDE=<version>` pretends the store has that version (testing).
- Pre-flight: the working tree must be clean, and tag `v<new>` must not exist.
- Then: update the version files, `npm run build` (if present), `npm test` (if present,
  unless `--no-test`), build the zip and check that its root `manifest.json` has the new
  version, commit `Release v<new>`, and create annotated tag `v<new>` (unless `--no-tag`).
  If build, test, or zip fails, the version files are restored.
- It never pushes. It prints `git push origin <branch> --follow-tags` for you to run.
- `--deploy` then runs `./deploy` on the zip (`--draft` is passed through).
- `--dry-run` prints the plan and changes nothing.

### ./deploy

```
./deploy [--zip <path>] [--draft] [--dry-run]
```

Uses the Chrome Web Store API v2 (v1.1 returns 403 for publishers registered after December 10, 2026).
It uploads the zip with `POST https://chromewebstore.googleapis.com/upload/v2/publishers/<publisherId>/items/<extensionId>:upload`.
If the upload is still `IN_PROGRESS`, it polls `:fetchStatus` until `lastAsyncUploadState` is `SUCCEEDED` or `FAILED`.
Unless `--draft` is set, it then submits for review with `POST https://chromewebstore.googleapis.com/v2/publishers/<publisherId>/items/<extensionId>:publish`
(`publishType: DEFAULT_PUBLISH`, 100% rollout). It requires `publisherId` in `cws.config.json`, and exits non-zero with the API error details on failure.
The OAuth scope is unchanged in v2 (`https://www.googleapis.com/auth/chromewebstore`), so an existing `./cws-login` login keeps working.

With `--dry-run` it uploads nothing. It prints the zip
path, the Developer Console Package page
(`https://chrome.google.com/webstore/devconsole/<publisherId>/<extensionId>/edit/package`),
and how to set up credentials.

#### Signing in: ./cws-login

`./deploy` uploads with your own Google account, the one that owns the Chrome Web Store developer account. `./cws-login` does the Google sign-in and saves the result:

```
./cws-login                                  # sign in (opens the browser)
./cws-login --client-json ~/Downloads/client_secret_....json
./cws-login --no-browser                     # print the sign-in URL instead of opening a browser (SSH)
```

One-time setup, only needed the first time:

1. Enable the Chrome Web Store API: https://console.cloud.google.com/apis/library/chromewebstore.googleapis.com
2. Configure the OAuth consent screen. If it is in Testing mode, add your Google email as a Test user.
3. Create an OAuth client of type "Desktop app" and download its JSON: https://console.cloud.google.com/apis/credentials

`./cws-login` uses the client ID and secret already saved, or `--client-json` to read them from the downloaded JSON. If neither is available, it prints those steps and asks for the JSON path or the client ID and secret. It then starts a local server on `127.0.0.1` on a free port, opens Google's sign-in page, checks the returned state, exchanges the code, and writes `CWS_CLIENT_ID`, `CWS_CLIENT_SECRET` and `CWS_REFRESH_TOKEN` to `~/.config/cws-deploy/credentials.env` (file mode 0600, folder 0700). Signing in again after the login expires reuses the saved client ID and secret, so it is just the browser approval. `CWS_CREDENTIALS_FILE` overrides the credentials path.

If `./deploy` finds you are not logged in, or Google rejects the saved login (`invalid_grant`, which happens for Testing-mode OAuth apps after 7 days), it runs `./cws-login` itself when run from a terminal, reloads the credentials, and continues the upload. When not run from a terminal, it tells you to run `./cws-login` and exits non-zero. `./deploy --dry-run` never starts a login. Environment variables `CWS_CLIENT_ID`, `CWS_CLIENT_SECRET` and `CWS_REFRESH_TOKEN` still override the file.


When the zip is made from the repository root (no `distDir` build output), or from `zipInclude`, `./build` always leaves out `build`, `deploy`, `cws-login`, `cws.config.json`, `package.json`, `package-lock.json`, `.git*`, `node_modules`, `scripts`, `tests`, `preview`, credential files and `*.zip`. Add more patterns with `zipExclude` in `cws.config.json`. After zipping it checks the zip contents and fails if any of those slipped in.
