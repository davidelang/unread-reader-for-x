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

`scripts/release.sh` bumps the version, builds, tests, zips, commits `Release vX.Y.Z`, and creates the annotated tag `vX.Y.Z`. It never pushes; it prints the `git push origin master --follow-tags` command to run when ready.

```
scripts/release.sh                 # bump the 3rd number past the highest known version (e.g. 1.4.1 -> 1.4.2)
scripts/release.sh -T 1.5.0        # use this version instead
scripts/release.sh --dry-run       # show the plan, change nothing
scripts/release.sh --deploy        # also upload to the Chrome Web Store and submit for review
scripts/deploy-cws.sh [--draft]    # upload the built zip (draft = upload only)
```

The new version is always based on the highest of the local version, git `v*` tags (local and on origin), and the Chrome Web Store version, so releases from different machines don't collide. See [scripts/README.md](scripts/README.md) for all options, Chrome Web Store API credentials, and how other extension repos reuse the same scripts with their own `cws.config.json`.
