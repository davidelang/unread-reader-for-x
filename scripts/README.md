# Release & deploy scripts

`scripts/release.sh` and `scripts/deploy-cws.sh` are generic. They are Node scripts
(run through a small bash wrapper so prompts can read the terminal) and need only `node`, `git`, `zip`, `unzip`
and `curl`. There are no npm dependencies.

## Reusing them in another extension repo (e.g. History Pruner for YouTube)

1. Copy `scripts/release.sh` and `scripts/deploy-cws.sh` unchanged into that repo's `scripts/`.
2. `chmod +x scripts/release.sh scripts/deploy-cws.sh`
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
everything in `distDir` is zipped.

## cws.config.json keys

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

## scripts/release.sh

```
scripts/release.sh [-T <version>] [--deploy] [--draft] [--dry-run] [--no-tag]
                   [--no-test] [--offline] [--force]
```

- With no `-T`, the 3rd version number is bumped on the **highest known version**:
  `X.Y.Z` -> `X.Y.(Z+1)`; `X.Y` -> `X.Y.1`; `X` -> `X.0.1`; `X.Y.Z.W` -> `X.Y.(Z+1)`
  (the 4th number is dropped). The highest known version is the maximum of:
  - the local source version,
  - the highest `v*` git tag, local and on `origin` (`git ls-remote`, 15 s timeout;
    a network failure is a warning),
  - the Chrome Web Store version, when `extensionId` is set:
    - the draft/uploaded version from the Publish API
      (`GET .../items/<id>?projection=DRAFT`, `crxVersion`) when API credentials exist,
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
- `--deploy` then runs `scripts/deploy-cws.sh` on the zip (`--draft` is passed through).
- `--dry-run` prints the plan and changes nothing.

## scripts/deploy-cws.sh

```
scripts/deploy-cws.sh [--zip <path>] [--draft] [--dry-run]
```

Uploads the zip with `PUT https://www.googleapis.com/upload/chromewebstore/v1.1/items/<id>`
and, unless `--draft`, submits it for review with
`POST https://www.googleapis.com/chromewebstore/v1.1/items/<id>/publish`.
It checks `uploadState: "SUCCESS"` and the publish status, and exits non-zero with details on failure.

If credentials are missing, or with `--dry-run`, it uploads nothing. It prints the zip
path, the Developer Console Package page
(`https://chrome.google.com/webstore/devconsole/<publisherId>/<extensionId>/edit/package`),
and how to set up credentials.

### Credentials (never committed)

Put them in the environment (`CWS_CLIENT_ID`, `CWS_CLIENT_SECRET`, `CWS_REFRESH_TOKEN`)
or in `~/.config/cws-deploy/credentials.env` (mode 600):

```
CWS_CLIENT_ID=...
CWS_CLIENT_SECRET=...
CWS_REFRESH_TOKEN=...
```

To get them: in Google Cloud Console enable the "Chrome Web Store API", create an
OAuth client of type "Desktop app", then complete the OAuth consent for scope
`https://www.googleapis.com/auth/chromewebstore` with the developer account to get a
refresh token. The same credentials work for every extension published by that account.

`.gitignore` ignores `credentials.env`, `*.credentials.env`, and `.cws-deploy/`.
