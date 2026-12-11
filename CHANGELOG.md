# Changelog

## 2026-12-10

- The Preferences bookmarklet works again. Since the Vite 8 upgrade, the minifier wrote its origin placeholder as a template literal, Savr no longer filled in its own address, and the bookmarklet opened a blank tab. The substitution now accepts any quote style and refuses to build a bookmarklet without the placeholder
- Savr is faster to open, sync, save into, read and install. Measured with the new `just bench-startup`, `just bench-ingest` and `just bench-sync` on a simulated mid-range phone (4x CPU slowdown), against the previous build:

  | | before | after |
  |---|---|---|
  | List with 300 articles shown | 1,269 ms | 634 ms (−50%) |
  | …on a first visit over 4G | 2,009 ms | 1,067 ms (−47%) |
  | New device: 60 synced articles listed | 9.0 s | 1.7 s (−81%) |
  | New device: 200 synced articles listed | 47.3 s | 4.6 s (−90%) |
  | Save a page with 12 images (slow proxy) | 7.5 s | 3.5 s (−54%) |
  | Save a page with 40 images | 9.4 s | 3.6 s (−62%) |
  | Open that 40-image article | 1,359 ms | 775 ms (−43%) |

  What changed:
  - Only the list ships in the startup bundle (474 → 286 KiB gzipped). The reader, Preferences, Diagnostics, Submit, the ingestion code and remotestoragejs load when first needed. CI now fails a build whose startup bundle is over budget or pulls them back in (`scripts/bundle-budget.test.mjs`)
  - List rows are cheaper: each row renders again only when its own fields change, builds its menu on first open, and checks that the article's content exists from the folder listing instead of reading the whole article (images included) from storage. Rows read their thumbnail and content check only once they're near the screen, and the first 30 rows paint before the rest. The list and Preferences each run one database query instead of five, and sync progress no longer re-renders the whole list
  - A new device lists a synced library before downloading it: remoteStorage now fetches every article's `article.json` before the article bodies (it used to go article by article, so the last one appeared when nearly everything had downloaded), and arriving articles are written to the local database in small batches instead of one by one, each of which re-ran the list's queries
  - Opening a long article no longer runs the HTML sanitizer over every inlined image's bytes, and its storage size (for articles saved before sizes were stored) is worked out only when the info panel is opened, from the local cache, instead of re-reading every file on each open
  - Google Fonts no longer hold up the first paint
  - The offline cache no longer downloads the README screenshots on install (6 MB → 1.8 MB)
  - Saving downloads images four at a time instead of one by one, keeps PNG and GIF images that are already small enough as downloaded instead of re-encoding them (GIFs now keep their animation), writes `article.json` once instead of twice, no longer waits 0.75 s on every save to look for the browser extension, and closes the dialog 0.3 s after the save instead of 1.5 s
  - The Diagnostics screen no longer leaves a sync listener behind on each visit, and the app log is trimmed without counting it on every write
- The e2e suite runs in about half the time (285 s → 138 s locally): the sync helpers now wait for the event they need instead of a timeout or the next 10 s sync tick, local runs use up to 6 workers, video is recorded only in CI, and global setup no longer sleeps before polling its servers

## 2026-12-08

- Savr now has a written browser support policy (README, **Browser support**): Safari/iOS 16.4+, Chrome/Edge 111+ and Firefox 114+ are supported, and iOS 15.4–16.3 (iPhone 6s, 7 and first-generation SE) is best effort. The build target in `vite.config.ts` is pinned to match, so a tooling upgrade can no longer quietly drop devices. A new CI workflow, **Old browsers**, loads every pull request's build in WebKit 16.4 and 15.4 and walks the main screens. It has already caught one regression: a regex lookbehind, which Safari only parses from 16.4, stopped the app loading on older iPhones. Lookbehind is now rejected by lint in `src/`
- Saving articles works on iOS 15 again: page, image and proxy-health fetches used `AbortSignal.timeout`, which Safari only has from 16, and now fall back to a plain timer (`timeoutSignal`)
- An article's storage size (article info) now lists just that article's folder instead of every file in storage, and `minimatch` is gone
- Dependency updates, with no intended change in behaviour: MUI 5 → 9, Vite 6 → 8 (with vite-plugin-pwa 2; builds run on Node 24, pinned in `.nvmrc`), TypeScript 6, ESLint 10, i18next 27, React 19.3, TanStack Router 1.170, dompurify 3.5, Dexie 4.4, dexie-react-hooks 4, mime 4, jsdom 29 and Storybook 10, whose build works again. Tailwind was removed: its directives had been commented out, so it generated no CSS. The production `npm audit` went from 24 issues, one critical, to 1 moderate (`showdown`, which has no fixed release)

## 2026-11-28

- Preferences now has a single **Bookmarklet** instead of two: the same **savr save** link saves the page you're on, and on a YouTube watch page it saves the video's transcript (falling back to a normal page save when there is none, like the extension). It's listed below the browser extension, which is now the recommended way to save on desktop, and its hint says it needs a CORS proxy for images. A transcript save now also says "Article saved successfully!" when you clicked **Save** and close the Savr tab. If you installed the old **savr yt transcript** bookmarklet, it still works, but you can replace both with the new one. The YouTube URL pattern now lives in `browser-extension/youtube-transcript.js` with the extractor, shared by the extension and the bookmarklet
- A page delivered by another site is saved only once you agree (#150), a follow-up to GHSA-cwwx-38cm-37px: a bookmarklet save, or the YouTube transcript bookmarklet's, now asks "Save *page title* from *site*?" with **Save** / **Cancel**. Before, any page you visited could open Savr and save itself after a single click, and the unwanted article then synced to every device. Saves from the browser extension stay one click, and existing bookmarklets keep working without reinstalling. Savr now tells the bookmarklet how the save ended, so a bookmarklet installed from **Preferences** after this change says "Article saved successfully!" only when you clicked **Save** (older ones say it either way, even after **Cancel**) and sends the page once instead of every 100 ms
- Long articles are now summarized in full (#82). Summaries used to be based on only the first 12,000 characters (~2,000 words), and nothing said so. Longer text — longform articles, hour-long transcripts — is now split into ~9,000-character chunks on paragraph/sentence boundaries. Each chunk is summarized, then the parts are combined into one summary that applies your detail/tone/focus/format settings (a custom prompt runs on the combined part summaries). The progress line shows each step ("step 2 of 4"). Usage is capped at 9 requests (~70,000 characters) per summary. When a summary doesn't reflect the whole article, Savr always says so: a warning above the summary gives the percentage covered past that cap, or says the model hit its output length limit (`finish_reason: "length"`). It also says so in the snackbar after generating and in the ingestion log for summaries made while saving. Both facts are stored in `summaryMeta` (`coverage`, `cutOff`), which ingestion now records too. Summaries made before this change can't be flagged; regenerate one to get a full summary
- The app now enforces a Content-Security-Policy (#149), a follow-up to GHSA-cwwx-38cm-37px: only Savr's own scripts run (plus the telemetry tracker on builds that configure it), so an injected inline `<script>`, inline event handler, `javascript:` URL or foreign script is refused instead of reaching the tokens and keys in localStorage. `vite build` writes the policy into `index.html` as a meta tag, so self-hosted builds get it with no server setup. Only scripts are restricted: network, image, media, style, font and frame sources stay open, since none of them can run script in Savr and storage, proxy and LLM endpoints are user-configured. The README documents each directive. The e2e suite now fails any test that logs a CSP violation
- Security fix ([GHSA-cwwx-38cm-37px](https://github.com/jonocodes/savr/security/advisories/GHSA-cwwx-38cm-37px), reported by Doug Eubanks): any web page could open Savr for a bookmarklet save and post an article whose URL was `javascript:…`; choosing **Visit original** on it then ran that script in Savr's origin, where it could read the storage token and API keys in localStorage. Savr now stores, links and opens only http(s) URLs (an already-synced script URL is never opened; **Visit original** is disabled for it), opens the original with `noopener`, and accepts a delivered page only from the browser extension or with a URL on the sender's own origin, so a page can no longer attribute made-up content to another site. The reader header's source link uses the parsed URL, so a `"` can't break out of its `href`. A leftover listener on the Submit screen that showed any page's message in an `alert()` was removed, and a URL typed into the Submit form is normalized like Add Article's (`example.com/a` → `https://example.com/a`)
- The app no longer has a version number (#68). The "Version" row (stuck at 0.6.0) is gone from Preferences; **Deployed**, the build's time, is now the only build identifier. Saved articles now record which build saved them, as `ingestPlatform: "typescript/web (2026-11-13T04:12:09Z)"` instead of `(0.6.0)`, or `(dev)` when saved from a dev server. Articles saved earlier keep their old value. Every build now gets its timestamp from `vite build` itself, so a plain `vite build` no longer shows 1970. The old `v0.2.0` tag is archived as `archive/v0.2.0`. The browser extension keeps its own version numbers

## 2026-11-12

- Browser extension 0.1.5: saves typed into Savr can use the extension instead of a CORS proxy. With it installed, a URL entered in **Add Article** — and an article's **Refetch** — is downloaded by the extension, images included, so it works with no proxy configured; the dialog says so when no proxy is set. The extension now registers a small content script (`app-bridge.js`) on the configured Savr address that answers the app's probe and forwards page and image requests to the background, which fetches them without cookies, only for the Savr app. Anything it can't fetch falls back to the proxy (or a direct fetch), and the downloader chain is logged as for images. Telemetry counts these as `capture-url-extension`. Older extensions don't answer the probe, so nothing changes for them

## 2026-11-02

- Browser extension 0.1.4: a new **When I click the Savr button** setting (desktop only) chooses whether a click saves the page (the default) or opens the menu like before 0.1.3. Right-click shows the menu either way, and the change applies as soon as it is saved. The options page also fills the space it is shown in (up to a readable width, centred in a tab) instead of a fixed 320px column pushed to the left

## 2026-10-30

- Browser extension 0.1.3: clicking the toolbar button now saves the current page straight away; **Visit Savr** and **Extension settings** (and Save) moved to the button's right-click menu (new `contextMenus` permission, which shows no install prompt). The badge shows `…` while a save runs and `!` with the error as the tooltip when it fails. Firefox for Android, which has no right-click menu on extension buttons, keeps the popup

## 2026-10-17

- The CORS proxy can now be self-hosted without Cloudflare (#124): `infra/cors-worker/node.js` serves the same core (token lock, setup page, origin allowlist, health) as a plain Node HTTP server with no dependencies, and `docker compose up cors-proxy` runs it on port 8787 (`PROXY_TOKENS` from `.env`, now gitignored). Because a self-hosted box has a LAN to protect, its upstream requests check the address a hostname *resolves* to at connect time and refuse loopback, private, CGNAT, link-local/metadata and reserved addresses, including IPv6 forms that embed them (mapped, NAT64, 6to4), on every redirect hop. The existing behaviour tests now run against both the Cloudflare and Node shells; Cloudflare behaviour is unchanged

## 2026-10-16

- Preferences now links the Firefox extension to the [extension releases on GitHub](https://github.com/jonocodes/savr/releases?q=extension&expanded=true) (install the `.xpi` from the newest one) instead of the `savr.link/extension/firefox.xpi` redirect, which Firefox was blocking. The Chrome link is hidden by default (`VITE_CHROME_EXTENSION_URL` now defaults to empty) until a Chrome Web Store listing exists

## 2026-10-15

- Savr now tells you when your CORS proxy itself stops working (#86), instead of saves and images just failing. A capped Cloudflare worker (error 1027) answers without CORS headers, so the browser hides the status; after a network-level failure Savr probes the proxy prefix with an empty target, with and without CORS, and reports only what it saw: "rate-limiting (HTTP 429)", "responding but not working" (likely a usage limit or misconfiguration) or "isn't responding". A non-blocking banner on the article list and add screens links to the setting (and, on the shared proxy, to setting up your own); Preferences and Diagnostics show a status line, and Diagnostics the raw probe evidence plus a per-device count of proxy requests today. A visible 429 is probed too, since the proxy passes a site's own 429 through: only a 429 on the probe itself blames the proxy, otherwise just that URL backs off (previously any 429 paused every proxied request). A bad verdict pauses proxied requests with the existing breaker; probes run at most once a minute. While the proxy is failing, a failed save says so instead of offering to report the article, and on desktop the banner notes that extension saves need no proxy. No automatic proxy switching and no guessed reset times

- The shared CORS proxy now only serves allowlisted calling sites — savr.link, Netlify preview/branch deploys (`*--savrlist.netlify.app`) and localhost — via a new optional `ALLOWED_ORIGINS` setting. It still fetches articles from any public site; other websites calling it get a 404, recorded in the stats. Self-hosted Savr frontends on their own domain need their own proxy. Unset (the default for self-hosted proxies) changes nothing (ADR 0006; rate limiting tracked in #117)
- The app is translated: the UI now speaks English and Spanish. The language is detected from the browser (`es*` → Spanish) and can be switched in Preferences → Language, where the choice is remembered. All screens, dialogs, snackbars, tooltips and empty states are covered, as are the article card/read-time strings and the ingestion progress messages produced by `lib/`; `{{placeholders}}` and plurals are interpolated per language. LLM summaries are asked to answer in Spanish when the UI is in Spanish, and the text-to-speech voice preference follows the language. `src/i18n.test.ts` enforces en/es key and placeholder parity, and `tests/e2e/spanish.spec.ts` covers loading, switching and persistence (the e2e browser locale is pinned to `en-US` so the existing English assertions stay deterministic)
- The browser extension is localised too, via the standard `_locales/{en,es}/messages.json` + `chrome.i18n` mechanism (`default_locale: en`); it follows the browser's language. The image relay keeps an English fallback for its error string
- Known English-only leftovers are intentional and documented in `docs/DEVELOPMENT.md`: console/debug output, thrown error messages surfaced in snackbars, telemetry event names, the prefilled GitHub issue template, CSV export headers, brand names, and LLM prompt instructions
- Telemetry now counts browser-extension saves separately: `capture-extension` (page scraped by the extension) and `capture-extension-extracted` (its YouTube transcript extractor), instead of folding them into the bookmarklet events. An extension too old to report its version still counts as a bookmarklet save
- The `capture-raw` event is renamed `capture-bookmarklet-extracted` ("raw" was an internal term); GoatCounter keeps the old history under `capture-raw` and counts restart under the new name

## 2026-10-14

- Extension saves now download the article's images through the extension too (#89): the background fetches them with its host permissions (CORS-exempt), so a Firefox or Chrome user with the extension needs no proxy at all for an extension save. The app asks per image over a small id-correlated, time-limited bridge; any image the extension cannot supply falls back to the configured proxy (or a placeholder), so a broken extension never blocks a save. URL saves, refetches and bookmarklets are unchanged
- The extension now holds the all-sites host permission (needed for CORS-exempt image downloads); it reports its version in the delivery handshake
- Every article and image download now records its downloader — `extension <version>`, `proxy <hostname>` (never the token) or `direct` — with the full fallback chain, in both the article's `fetch.log` and the Diagnostics log, on success and failure
- The shared CORS proxy now keeps anonymous aggregate usage statistics, and a separate stats worker (`infra/cors-stats`) serves a small dashboard: requests over time, countries, caller apps, client classes, statuses, cache hit rate, failing hosts, and a pure "article count" filter
- Each request records only country, content class, status, cache outcome, caller app/class, and on failures the host and fetch-error kind — no URLs, IPs, or raw user agents; retained 90 days
- The portable proxy core emits neutral statistics events through an `onRequest` port; only the public instance carries the Analytics Engine binding, so self-hosted proxies write nothing
- The stats dashboard is unlocked with a POSTed key and a derived session cookie — the key is no longer accepted in the URL, so it cannot land in logs or history
- The dashboard adds a 502 failure-reason breakdown, average origin fetch time, and data served
- A failing statistics write can no longer fail a proxied request; dev/LAN caller origins are recorded only as `local`
- The statistics schema lives in one module shared by the proxy and the stats worker, with tests that every emitted value has a dashboard filter and label
- Unresolvable hosts, which Cloudflare answers with its own 530 page (`error code: 1016`) instead of a fetch error, are now counted as DNS failures in the stats; the 530 still passes through to the app unchanged
- Sharing an article out (⋮ → Share) now opens the system share sheet on Android and other Web Share-capable platforms, sending the title and URL to any app; where the Web Share API is unavailable (most desktop Linux browsers) it still copies the URL to the clipboard
- Dismissing the share sheet is treated as a cancellation rather than a failure, and the clipboard fallback reports itself with a snackbar instead of an alert
- Added an optional browser extension for Firefox and Chrome: the toolbar popup's **Save current page** scrapes the loaded DOM of the active tab — no re-download, so it works behind logins and makes no CORS proxy request for the page — and hands it to Savr through the existing bookmarklet ingest path (#88)
- YouTube watch pages saved through the extension now capture the transcript plus the video thumbnail, delivered as raw content just like the YouTube transcript bookmarklet; a video without a transcript falls back to the normal page scrape, and the behavior can be turned off in Settings (on by default)
- The YouTube extraction now lives in `browser-extension/youtube-transcript.js` as the single source of truth — the extension serializes it into the watch tab and the app's build wraps the same function into the Preferences bookmarklet
- The `?rawIngest=1` listener also announces `savr-ready` on its own window now, so a sender with no opener (the extension) can deliver raw content
- The app now also announces its `savr-ready` bookmarklet signal on its own window, so a sender with no opener (the extension opens the tab through the tabs API) can deliver the page; the announcement stops once a payload arrives (#88)
- The extension keeps a pending save in session storage so a background context unloaded mid-save resumes; `browser-extension/README.md` documents install (temporary add-on), settings, the delivery protocol, and the Chrome-parity notes (#88)
- Preferences now links to the browser extension next to the bookmarklets; the install targets are build-configurable (`VITE_FIREFOX_EXTENSION_URL` / `VITE_CHROME_EXTENSION_URL`) and default to the extension's install instructions

## 2026-10-13

- The CORS proxy can now be token-locked: deploy your own copy in one click with the Deploy to Cloudflare button, and only devices holding the secret can use it (#84)
- A locked proxy accepts the token as a path segment (`/<token>/?url=…`) or a `token=` query parameter, checks it before the edge cache, compares in constant time, and answers wrong or missing tokens with 404 so it looks dead to scanners; `PROXY_TOKENS` is a comma-separated list so tokens can be rotated (#84)
- An unconfigured proxy (no `PROXY_TOKENS`, not public) serves a setup page with a generated token and refuses to proxy, so a missed deploy step can never leave an open proxy; `GET /<token>/health` reports `{ name, version, authRequired }` (#84)
- The proxy worker now has a portable `handleRequest` core with a thin Cloudflare entry, ready for a Deno Deploy target (#84)
- The CORS proxy setting moved from a cookie to localStorage (existing cookie values are migrated and deleted), so a self-hosted token is no longer sent to Savr's own host on every request (#84)
- Proxy tokens are masked in the app log, failure reports, and the Diagnostics dump, and a saved article (or its public export) never persists a proxied URL (#84)

## 2026-10-03

- Saved articles now show their inline video embeds (YouTube, Vimeo, Twitch, Dailymotion, archive.org): Readability kept the `<iframe>` but the reader sanitiser stripped every iframe, so the player vanished silently. Iframes are now allowed only for the embed hosts Readability itself preserves, so arbitrary iframes stay blocked
- The sanitiser policy lives in `src/utils/article/sanitize.ts` with unit tests covering allowed and rejected embeds
- Fixed articles jumping under you a second or two after you stopped scrolling on mobile. The debounced reading-progress save re-rendered the article screen, and because React 19 diffs `dangerouslySetInnerHTML` by object identity rather than by the HTML string, that re-render re-assigned `innerHTML` and rebuilt the entire article. Text was recreated at the same size so the rebuild was invisible, but every image had to decode again — collapsing the page and shifting your reading position. Only articles with images were affected. With inline video embeds now shown, the rebuild also reloaded every embedded player on each save; that is fixed too.
- The same rebuild also discarded in-flight image downloads and restarted them from zero on every reading pause, so images that are still fetched over the network could never finish on a slow connection. That affects articles saved before failed images were replaced with local placeholders, which still point at the original remote URL. They now download once.
- Saved articles now record each image's dimensions, so the browser reserves the right space before the image decodes instead of laying it out as a zero-height box and reflowing the text when it arrives. Applies to newly saved articles; re-save an existing one to pick it up.
- Removed leftover scroll-progress debug logging from the article screen, which was writing to the console on every save in production builds.
- Added `tests/e2e/scroll-stability.spec.ts`, which pins the reading position across progress saves, remote sync writes from another device, and late-loading images, and asserts images are not re-downloaded on every reading pause.

## 2026-09-20

- Failed article loads now offer a "Report this failed article?" dialog: review (and edit) the diagnostic JSON, then open a prefilled public GitHub issue under your own account (#71)
- Savr makes no network request for reports — the GitHub link is the only submission path; the dialog is gated by build-time `VITE_FAILURE_REPORT_REPO`, so self-hosted builds are unchanged
- Reports are trimmed to stay within URL limits (error detail and user agent are shortened first, then dropped)
- Hand-typed URLs without a scheme (e.g. `example.com/article`) are now normalized to `https://…`, matching how people type addresses and keeping failure-report payloads valid (#71)
- Failure reports use a `[failed-url]` title prefix and request the `failed-url` label on the filed issue (the label applies when the reporter has permission on the target repo)
- Failure reports now record the running instance (`app.origin`), alongside the existing deploy timestamp (`app.buildTimestamp`) and PWA-vs-browser mode
- The diagnostic payload is pretty-printed in the filed issue body instead of one long line (the URL builder still trims it to fit within URL limits)

## 2026-09-19

- Added an app-level event log (IndexedDB, last 500 entries) that records failed article downloads, image/thumbnail download failures, and summarization failures
- The log is viewable, filterable, and copyable from the Diagnostics screen — useful on mobile where the browser console isn't available
- Failed downloads now capture the resolved request URL (proxy included) and the HTTP status when the browser exposes it (a CORS-filtered response hides the status by design)

## 2026-09-09

- Site-specific bookmarklets: a bookmarklet can now extract content itself and hand it to Savr as raw content (`savr-raw` postMessage), bypassing Readability — for dynamic pages that a static fetch can't see (#63)
- Added a YouTube transcript bookmarklet to Preferences: drag it to your bookmarks toolbar, run it on a YouTube video and it opens the transcript panel, scrapes it (timestamps stripped), and saves it as plain text with title, author, and video URL (#63)
- Works with both YouTube's new transcript DOM (`transcript-segment-view-model`) and the legacy one (`ytd-transcript-segment-renderer`); the transcript auto-opens if not already visible (#63)
- The transcript bookmarklet ships from a single source: the app imports `bookmarklet/savr-youtube-transcript.unminified.js` and minifies it at build time, so the file on disk is the only place to edit (#63)

## 2026-09-08

- Added a non-intrusive search to the article list: a toolbar search icon swaps the Saves/Archive toggle for a slim search box, closed with ✕ or `Esc` (#65)
- Search is a client-side filter over title, author, publication, and summary, and chains onto the current Saves/Archive view (#65)

## 2026-08-25

- Fixed the bookmarklet URL param persisting after save, which re-triggered ingestion on page reload

## 2026-07-06

- AI summarization now works with any OpenAI-compatible chat-completions endpoint via a single config-driven call path
- Added Gemini as a built-in summarization provider (via its OpenAI-compatible endpoint)
- Added a "Local / Custom" provider so summaries can run against a local server (llama.cpp, Ollama, LM Studio, vLLM) or any compatible service by entering a base URL and model name; API key optional
- Updated the default Groq model to Qwen3 32B (Groq is deprecating the Llama 3.3 70B model)
- Fixed summaries getting cut off (notably with "thinking" models like Gemini 2.5, which spend part of the token budget on reasoning): summary length is now steered by an explicit word-count ceiling in the prompt rather than a low `max_tokens` value; the API's output-token limit is now a single generous safety net (4096) rather than the thing shaping length
- Summary failure toasts now include the underlying provider error instead of a generic message
- Strip inline `<think>...</think>` chain-of-thought from summaries produced by reasoning models (e.g. Qwen3 on Groq, DeepSeek-R1), which was leaking into the summary text
- Save summary provenance (model, provider, timestamp, detail level) alongside the summary, and show "Generated by …" in the summary drawer
- Added a "refresh models" button in Preferences that fetches the provider's live model list from its `/v1/models` endpoint; removed the hardcoded model lists entirely, so the model field is now free-text until a live list is fetched

## 2026-06-20

- Added "Reading styles" bottom drawer consolidating font size and theme controls into a single button (#55)
- Added font family selector to reading styles drawer (#55)
- Implemented adaptive reading speed estimation that learns your WPM from scroll behavior using exponential moving average (#54)
- Reading speed syncs across devices via article metadata to bootstrap estimates on new devices (#54)
- Added reading time and word count display in the article info drawer (#54)
- Migrated DB schema to store raw word count instead of derived read time, enabling flexible per-user estimates (#54)

## 2026-06-17

- Security: HTML content now sanitized with DOMPurify; XSS hardening in article templates; `javascript:` URLs blocked (#53)
- Security: postMessage handlers now validate origin; bookmarklet handler gains try/catch (#53)
- Security: LLM API keys moved from cookies to localStorage; redacted in diagnostics dump (#53)
- Fixed slug collisions — hash suffix only appended on actual conflict, not always (#53)
- Fixed race condition in metadata writes using patch-over-latest-record instead of whole-object replace (#53)
- Removed ~5,900 lines of dead code, unused packages, and stale documentation (#53)
- Reorganized `src/utils/` into domain subdirectories (`sync/`, `article/`, `ai/`, `ui/`, `net/`) (#53)
- Added lint, typecheck, and e2e smoke job to CI (#53)

## 2026-06-12

- Fixed debug mode inadvertently enabled in production builds due to truthy string check (#52)
- Stabilized RemoteStorageProvider context with `useMemo` to prevent article reloading mid-read during background syncs (#52)

## 2026-06-11

- Added comprehensive dark mode support for article content: code blocks, blockquotes, tables, links, and form inputs (#51)
- Replaced hardcoded colors with semantic MUI theme tokens and rgba values (#51)

## 2026-05-18

- Sync redesign: parallel reconcile, per-worker test isolation, improved diagnostics (#50)
- Fixed race conditions in bookmarklet and article-persistence sync (#50)
- Fixed spinner stuck-on bug after sync completes (#50)
- Fixed cross-browser article deletion when delete guard fires (#50)

## 2026-05-12

- Promoted dev → main: storage metrics persistence, summary UI improvements, Docker config (#49)

## 2026-02-18

- Removed Clicky analytics tracking scripts (#45)

## 2026-02-13

- Persist asset count and file size during ingestion so storage display requires no on-demand calculation (#44)
- Switched storage size display to use browser-native `navigator.storage.estimate()` for accuracy (#42)
- Show article count and total file count separately in catalog size view (#42)

## 2026-02-07

- Standardized read time format to compact notation: `22m`, `2h 30m`, `2d 2h` (#39)
- Article list in diagnostics screen now scrolls independently with sticky headers (#39)

## 2026-01-30

- Injected "View Summary" link next to reading time in article content (#38)
- Summary drawer now respects light/dark theme with proper MUI color tokens (#38)

## 2026-01-29

- Added AI summarization via cloud APIs (Groq/OpenAI) with configurable detail level, format, tone, and focus (#29)
- API keys stored in cookies; provider and model selectable in Preferences (#29)
- Added text-to-speech with chunked playback, mobile/iOS compatibility, and audio unlocking (#23, #30)
- Added Markdown and plain text import support with auto-detection on the Submit page (#32)
- Added PDF ingestion and viewing via iframe (#35)
- Added file upload for PDFs and text documents on the Submit page (#36)
- Added ingestion log viewer inside the article info drawer (#34)

## 2026-01-28

- Added "Refetch" option to re-ingest an article from its original URL while preserving reading progress (#27)

## 2026-01-27

- Re-enabled "Edit Info" menu item in article view (#25)
- Fixed after-save action preference not being passed through to save functions (#28)

## 2026-01-24

- Fixed sync behavior that was incorrectly clearing local articles on connect (#20)

## 2026-01-21

- Force sync completes before bookmarklet window closes, preventing dangling remote storage directories (#18)

## 2026-01-20

- Fixed dangling remote storage directories caused by missing article.json write in bookmarklet ingestion (#16)

## 2026-01-17

- Page title now shows unread article count as `Savr (x)` (#14)
- Added article count and total reading time summary at top of article list (#14)

## 2026-01-15

- Faster article sync with improved e2e test coverage (#12, #13)

## 2026-01-12

- Added WiFi-only sync preference to avoid syncing on cellular (#8)
- Fixed WiFi sync indicator for mobile browsers (#8)

## 2026-01-09

- Show network connection info (type, bandwidth, latency, data saver) in diagnostics using Network Information API (#7)

## 2025-11-14

- Added cross-origin bookmarklet support (#6)

## 2025-08-08

- Migrated from Expo to TanStack Router (#3)

## 2025-04-19

- Added RemoteStorage support and converted to a PWA; removed Android/Kotlin codebase (#2)

## 2025-04-08

- Adopted Expo as the primary framework; archived old Kotlin codebase to a separate branch (#1)

---

## Prompt for generating new entries

Use this prompt after merging a PR. Paste it into Claude along with the PR description.

---

I just merged a PR into my project "savr" (a read-it-later app). Below is the PR description. Please generate a CHANGELOG.md entry for it in the same style as the existing entries in my CHANGELOG.md:

- Date heading as `## YYYY-MM-DD`
- 3–6 bullet points max, distilled from the PR description
- Each bullet is one clear sentence describing what changed from a user or developer perspective
- Include the PR number in parentheses at the end of each bullet, e.g. `(#99)`
- Skip internal/test-only changes unless they're significant
- No sub-headings, no bold, no nested bullets

PR description:
[paste PR body here]
