# Claude Code Agent Guide

This document helps AI agents (like Claude Code) work with this codebase.

## Project Overview

Savr is a React/TypeScript web app for saving articles for later reading. It uses:
- Vite for development/build
- Playwright for e2e testing
- RemoteStorage for cloud sync
- IndexedDB (via Dexie) for local storage

## Running E2E Tests

### Quick Start

The e2e suite must run inside the **flox** environment: the flox manifest
installs `playwright-test` 1.54.1 together with a matching Chromium build, and
its `on-activate` hook exports `PLAYWRIGHT_BROWSERS_PATH` pointing at that
build. An interactive shell activates it via `.envrc`; an agent or script can
do the same non-interactively:

```bash
# Activate flox, then run the suite (ports are chosen per worktree)
flox activate -c "node scripts/run-e2e.js"                 # all specs
flox activate -c "node scripts/run-e2e.js tests/e2e/smoke.spec.ts"
# or, equivalently, inside an activated shell:
npm run test:e2e -- tests/e2e/smoke.spec.ts
```

Do **not** run `npx playwright install` — the flox-provided browsers are already
pinned to the revision `@playwright/test` expects (currently Chromium 1181).
`PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS=true` is set by the flox manifest
because NixOS paths confuse Playwright's host-requirement probe.

If you are *not* using flox, follow the NixOS note in the repo-root `AGENTS.md`
(drive `playwright-core` with the nix-store Chromium via `executablePath`).

### Test Infrastructure

The e2e tests use a global setup (`tests/e2e/global-setup.ts`) that starts:
1. **Vite dev server**
2. **Armadietto RemoteStorage server** for each test user
3. **Content server** (http-server) for test articles

**Ports are dynamic and per-worktree.** `scripts/run-e2e.js` derives a stable,
non-overlapping set of ports for the app, remote-storage, and content servers
from the worktree/checkout path (FNV-1a hash of the project root) and passes
them via `PLAYWRIGHT_WEB_SERVER_PORT`, `STORAGE_PORT`, and `CONTENT_SERVER_PORT`.
This lets several git worktrees run the e2e suite concurrently without
colliding or killing each other's servers.

- When launched through `npm run test:e2e` (i.e. `scripts/run-e2e.js`), the
  ports are picked per worktree automatically.
- When `npx playwright test` is run directly, the historical fixed ports are
  used as a fallback: app on 3002, storage on 8006, content on 8080.

`tests/e2e/utils/remotestorage-helper.ts` exposes `getAppOrigin()`,
`getWorkerStorageAddress()`, and `getContentServerUrl()` so specs read the
actual ports from the environment instead of hardcoding them.

**One storage user per worker.** Global setup creates one Armadietto user per
worker (`testuser0` … `testuser{N-1}`, N = Playwright's worker count, passed to
Armadietto as `MAX_TEST_WORKERS`). `getWorkerStorageAddress()` and
`getWorkerToken(RS_TOKENS)` pick the user from `test.info().parallelIndex`, the
index that is unique among running workers. Don't key storage by `workerIndex`:
a restarted worker gets a new one, and two running workers could then share a
user (#166). Specs that run on the same worker do share its user, so every test
that connects to storage starts with `emptyWorkerStorage(token)`, before any page
connects. It deletes everything under `/savr/` over HTTP and checks nothing is
left, so tests don't clean up after themselves. Don't clear through the app's
sync instead: it can time out under load, leaving documents behind and eating
the test's time budget.

### Writing specs under the Content-Security-Policy

The app enforces a Content-Security-Policy (#149, see README "Content-Security-Policy"),
and every spec runs under it. Two rules follow, both enforced by ESLint in `tests/e2e/`:

- Import `test` (and `expect`) from `tests/e2e/fixtures.ts`, not `@playwright/test`.
  Its auto fixture fails a test whose browser context logs any CSP violation, so a
  feature the policy breaks shows up as a failing spec. A spec that triggers
  violations on purpose opts out with `test.use({ allowCspViolations: true })`.
  Contexts a spec creates itself (`browser.newContext()`, the extension spec's
  persistent context) aren't watched automatically; call `watchCspViolations(context)`
  on them, as `extension-save.spec.ts` does.
- Poll the page with `waitForInPage(page, fn, { arg, timeout })` from the same
  file, not `page.waitForFunction`: Playwright compiles a waitForFunction predicate
  with `eval` inside the page, which the policy refuses. `page.evaluate` isn't
  affected.

### Testing with git worktrees

- Run tests via `npm run test:e2e` (or the docker variant) from **each**
  worktree; the runner picks an isolated port set automatically.
- Don't run `npx playwright test` directly in two worktrees at once — without
  `scripts/run-e2e.js` they fall back to the shared fixed ports and collide.
- Each worktree needs its own dependency install (`npm install`).

### Testing with flox

The `savr` flox environment is FloxHub-managed (`jonocodes/savr`) and its
`.flox/` pointer is committed, so every git worktree gets it automatically —
the committed `.envrc` (`flox activate`) works as-is. Run `direnv allow` once
in each new worktree. Env changes are shared via FloxHub (`flox push`/`pull`).

### Known Issues

#### Browser Crashes in Headless Environments

The React app may crash headless browsers when IndexedDB/RemoteStorage initialization runs. This manifests as:
- `Target crashed` errors
- Empty page title (receiving `""` instead of `"Savr..."`)
- `page.evaluate()` timeouts

**Workaround**: The smoke tests use `waitUntil: "commit"` instead of `waitUntil: "domcontentloaded"` to verify the initial HTML response without waiting for React hydration.

#### Port Conflicts

If tests fail with `EADDRINUSE` errors, clean up stale processes. Check which
ports the run used from the `scripts/run-e2e.js` output line
`Ports (app/storage/content): …`, then:

```bash
# Kill processes on the relevant ports
lsof -i :9080 -i :7606 -i :3002 | grep -v "^COMMAND" | awk '{print $2}' | sort -u | xargs -r kill -9

# Clean up temp files (storage path is keyed off the storage port)
rm -rf /tmp/restore*
rm -f tests/e2e/.test-env.json
```

(`restore*` covers both the fixed fallback `restore8006` and any per-worktree
`restore<storage-port>` directories.)

### Test Categories

| Test File | Description | Notes |
|-----------|-------------|-------|
| `smoke.spec.ts` | Basic page load verification (static HTML shell only) | Most CI-reliable; does not verify React boots |
| `main-page.spec.ts` | Main page UI tests | Requires React hydration |
| `add-article-dialog.spec.ts` | Add-article dialog interactions | Requires React hydration |
| `failure-report.spec.ts` | Failed-capture report dialog: dismiss, prefilled GitHub issue, mobile reachability | Needs `VITE_FAILURE_REPORT_REPO` (set by the Playwright web-server env) |
| `proxy-health.spec.ts` | CORS proxy health banner (#86): visible 429 from the proxy, a target's own 429 passed through a working proxy (no banner, report dialog still offered), capped-edge answer ("Couldn't save" notice, no report dialog, extension hint) without CORS headers (real local server — `route.fulfill` adds CORS headers itself), unreachable, and a failing target behind a working proxy (no banner) | Active |
| `summarization-connection.spec.ts` | #170: summarization presets in Preferences — new user starts on Gemini and gets Flash-Lite, per-URL keys/models survive preset switches and reload, **Other…** trims a full `/chat/completions` URL, and an old Groq setup migrates to **Other…** with key and model | Providers' `/models` are faked with `page.route` |
| `share-article.spec.ts` | Share menu on a list article: system share sheet (Web Share stubbed) and clipboard fallback | Active |
| `ingest-local-article.spec.ts` | Article ingestion via UI, incl. PDF/markdown/image from `test_data/input/` | Active |
| `ingest-failed-image.spec.ts` | A failed image is replaced by a local placeholder in saved HTML (#75) | Active |
| `article-server-persistence.spec.ts` | Persist to RemoteStorage server and restore after local wipe | Active |
| `edit-article-info.spec.ts` | Edit-article drawer: metadata fields, persistence | Active |
| `bookmarklet-click.spec.ts` | Runs the Preferences bookmarklet itself: page HTML on an ordinary page, transcript on a (fixture) YouTube watch page, page HTML when the video has no transcript | Active |
| `bookmarklet-sync.spec.ts` | Bookmarklet `?bookmarklet=` ingestion flow via postMessage | Active |
| `content-security-policy.spec.ts` | #149: the page carries a policy without `'unsafe-inline'`/`'unsafe-eval'` in `script-src`; an injected inline `<script>`, inline event handler, `javascript:` URL and foreign-origin script are all refused | Active (every other spec also fails on CSP violations, see above) |
| `delivery-security.spec.ts` | GHSA-cwwx-38cm-37px / #150: a real cross-origin page can save itself via `?bookmarklet=` or `?rawIngest=1`, only after the user confirms the save prompt (Cancel drops it; the real Preferences bookmarklet still saves, both a page and, on a YouTube watch URL, its transcript, and reports "saved" only after Save), and never under a `javascript:` or another site's URL; "Visit original" never opens a script URL (even one already in the library) and opens web URLs with no `window.opener` | Active |
| `extension-delivery.spec.ts` | App-side extension contract: `savr-ready` announced on the app's own window with no opener, page-side `savr-html` ingested; image bridge with a simulated relay (no app-side image requests, downloader logged) | Active |
| `extension-save.spec.ts` | Loads `browser-extension/` into Chromium and saves a fixture page end to end, incl. images downloaded by the extension | Launches its own persistent context; Firefox packaging checked via `web-ext lint` |
| `multi-browser-sync.spec.ts` | Add/delete propagation across two browser contexts (manual sync trigger) | Active |
| `multi-browser-archive-sync.spec.ts` | Deletion, metadata-edit, and archive-state sync across contexts | Active |
| `natural-sync.spec.ts` | Background-interval sync with no manual trigger | Active |
| `incremental-sync.spec.ts` | Local articles preserved across reload | Active |
| `sync-no-loop.spec.ts` | Regression: reconcile must not re-fire after sync settles | Contains intentional 20s wait |
| `sync-clears-local-on-connect.spec.ts` | Clear-local-on-connect semantics | Skipped (behavior not implemented) |
| `bulk-delete.spec.ts` | Delete All wipes Dexie and RemoteStorage cache | Active |
| `widget-visibility.spec.ts` | RemoteStorage widget shown/hidden per page and sync setting | Active |
| `text-to-speech.spec.ts` | TTS toolbar, drawer controls, speed/voice | Voice availability depends on headless env |

### Playwright Configuration

Key settings in `playwright.config.ts`:
- Headless browser args for stability: `--disable-gpu`, `--disable-dev-shm-usage`, `--no-sandbox`
- `VITE_CORS_PROXY` set to empty string for direct localhost fetches
- Global setup/teardown manages test servers
- Workers: 2 in CI; locally half the cores, from 2 to 6 (one storage user each)
- Video is recorded on failure only in CI; locally pass `--video=on` or use the trace

The sync helpers in `tests/e2e/utils/remotestorage-helper.ts` wait for events,
not time: `waitForRemoteStorageSync` ends when articles are there or the app has
finished its first reconcile (a `progress` event with `isSyncing: false` in
`window.__savrDiag`); `waitForOutgoingSync` returns at once when nothing is
queued to push, else on `sync-done`; `triggerRemoteStorageSync` queues the
`/savr/` folder so RS re-checks the server immediately instead of at the next
10 s tick. Prefer these (or a condition on the page) to `waitForTimeout`.

## Common Development Tasks

The repo-root `Justfile` collects the common commands (`just` lists them).
App recipes delegate to the npm scripts. `just ci` runs the same steps, in the
same order, as the `unit-tests` job in `.github/workflows/test.yml`, which calls
each recipe directly. Any check added to CI should be added as a recipe and to `ci`.

### Fix Linting Issues

```bash
npm run lint
npm run lint:fix  # Auto-fix where possible
```

### Build for Production

```bash
npm run build
```

There are no app version numbers (#68). `vite build` bakes its UTC start time in
as `__BUILD_TIMESTAMP__` and `lib/src/buildInfo.ts` reads it. Preferences shows
it as **Deployed**, and saved articles record it in `ingestPlatform`. Where no
build has run (dev server, Jest, Storybook) it is absent, and saved articles say
`typescript/web (dev)`. `just test-build` runs a real build and checks that the
timestamp made it into the bundle, and that the built `index.html` carries the
Content-Security-Policy meta tag (`scripts/csp-build.test.mjs`), and that the
startup bundle stays within budget (`scripts/bundle-budget.test.mjs`, see
[Performance](#performance)). See `VITE_BUILD_TIMESTAMP` in
[ENVIRONMENT_VARIABLES.md](ENVIRONMENT_VARIABLES.md) to pin it.

### Run Dev Server

```bash
npm run dev
```

## Performance

Two benchmarks run against a production build, under a mid-range-phone
profile (4x CPU slowdown), with no backend. Both take `--dist a,b` to compare
builds, interleaving them run by run so machine load hits each equally:

```bash
just bench-startup --articles 300 --runs 9   # list with N seeded articles: fast network, and cold on ~4G
just bench-ingest --images 12 --runs 5      # Save on a URL with N images behind a simulated proxy, then open it
just bench-sync --articles 60 --runs 3      # New device connecting to an account with N articles: time until all are listed
# e.g. against main: git worktree add /tmp/main main && (cd /tmp/main && npm ci && npx vite build)
#                    node scripts/bench-startup.mjs --dist /tmp/main/dist,dist
```

Run them inside flox, with `LD_LIBRARY_PATH` unset in a paseo worktree (as for
e2e). `PROFILE=save` or `PROFILE=open` makes `bench-ingest` print a CPU profile
of that step (build with `--sourcemap` to map minified names back to source),
and `BENCH_SYNC_TIMELINE=1` (or `=full`) makes `bench-sync` print the app's own
sync event timeline (`window.__savrDiag`). `just test-build` guards the startup bundle in CI
(`scripts/bundle-budget.test.mjs`): the entry chunk must stay under its gzipped
budget, must not contain ingestion (Readability) or remotestoragejs, must still
carry the UI strings, and the service worker must not precache the README
screenshots.

What keeps startup fast, so changes don't quietly undo it:

- **Routes other than the list are lazy** (`lazyRouteComponent` in
  `src/routes/`), as are ingestion (`loadIngestion` in `ArticleListScreen.tsx`)
  and remotestoragejs (imported inside `initRemote`). Importing one of these
  statically from the list's import graph pulls it back into the entry chunk.
- **`package.json` `sideEffects`** lists the modules that must run for their side
  effects (`src/i18n.ts`, CSS). Everything else may be tree-shaken, so a
  side-effect-only import (`import "./x"`) of an unlisted module is silently
  dropped from the build.
- **List rows are cheap**: `ArticleItem` is memoized on the fields it shows
  (`ROW_FIELDS`), mounts its menu on first open, and reads storage (thumbnail,
  content check via the folder listing, never the body) only once it's near the
  viewport. The first 30 rows paint at once; the rest follow in a transition.
  The list screen has one live query; counts and reading-time sums are derived
  from it, because every Dexie write re-runs every live query.
- **Sync progress** re-renders only `SyncProgressBanner`, and the tab title only
  `DocumentTitle`.
- **Google Fonts** are preloaded in `index.html` and applied from `main.tsx`, so
  the app never waits on a third-party stylesheet.
- **Saving** downloads images four at a time (`IMAGE_DOWNLOAD_CONCURRENCY`),
  keeps PNG/GIF images that already fit as downloaded instead of re-encoding
  them, reuses a "no extension" probe answer for 30 s, writes `article.json`
  once, and closes the dialog `SAVE_DONE_LINGER_MS` after the save.
- **First sync on a new device**: `rsPatchSyncPriority.ts` makes
  remotestoragejs collect and start `article.json` tasks before folders and
  bodies (upstream goes in cache-key order, ~100 tasks per round), and remote
  change events are written to Dexie in ~50 ms batches (`changeBatcher.ts`;
  last event per slug wins, batches commit in order, flushed when the page is
  hidden). The patch's unit test pins the
  upstream `doTasks`/`collectDiffTasks` it replaces: re-check the patch when
  upgrading remotestoragejs.
- **Opening an article**: inlined images' base64 is set aside while DOMPurify
  runs (`withInlineImagesSetAside` in `sanitize.ts`), the text-to-speech text
  is extracted from a deferred copy, and a missing storage size is computed
  only when the info drawer opens, from the local cache.
- **Logging** trims the log with one range delete per write (no count).

## Fetch governor

All proxied network requests (article pages, and every article image the browser
extension does not supply) go through
`fetchWithTimeout` in `src/utils/article/tools.ts`, which is wrapped by the fetch
governor in `src/utils/net/fetchGovernor.ts`. The governor:

- coalesces concurrent fetches of the same URL into one request,
- records failures so a URL is not retried until its `nextAttemptAt` passes
  (permanent 4xx wait days; transient 5xx/timeout/429 back off exponentially),
- opens a circuit breaker when the proxy itself is failing, so a capped proxy
  isn't hammered: on a 429, or a network-level failure with no visible status
  (incl. timeouts), it asks `diagnoseProxy` whether the proxy is at fault —
  the worker passes a target's own 429 through, so that only backs off the
  URL. Without `diagnoseProxy` every 429 trips the breaker.

Failure history is persisted in the Dexie `fetchCache` table (db version 6) via
`src/utils/net/fetchGovernorStore.ts`. An explicit **Refetch** in the reader
clears that history (`clearFetchFailures`) so the user can force a retry.
Images that fail during ingest are swapped for a local placeholder
(`applyImagePlaceholder` in `lib/src/ingestion.ts`) so saved articles never
re-request a dead remote URL.

Unit tests: `src/utils/net/fetchGovernor.test.ts`, `src/utils/net/proxyHealth.test.ts`,
`lib/__tests__/ingestion-placeholder.test.ts`.

### Proxy health (#86)

A capped Cloudflare worker (error 1027) is answered by the edge without CORS
headers, so the browser hides its status. `src/utils/net/proxyHealth.ts` (pure,
injected fetch/clock/storage) probes the proxy prefix with an empty target, once
with CORS and once with `no-cors`: CORS 429 → rate-limited; any other CORS
answer → running; only no-cors answers →
"responding but not working"; neither while online → unreachable; offline → no
verdict. Probes are coalesced and throttled (one per minute, i.e. one per
breaker cycle). The monitor instance (`proxyHealth`) and its wiring to the
governor live next to the governor in `src/utils/article/tools.ts`; the UI reads
it via `useProxyHealth` (`ProxyHealthBanner`, Preferences, Diagnostics). A
response that came back through the proxy with CORS headers clears it; changing
the proxy setting resets it (`resetProxyHealth`). It also keeps a per-device
daily count of proxied requests in localStorage (`savr-proxy-requests`).
While a problem is known, `useFailureReport` offers no "report this article"
dialog and the save/refetch snackbars name the proxy instead.

## Image sources and downloader logging

Ingest downloads each image through an ordered list of image sources
(`src/utils/net/imageSources.ts`): sources supplied by the caller first, then
the proxy/direct fetch above. An extension-initiated save passes the browser
extension's source (`src/utils/extension/extensionBridge.ts`), which asks the
extension's relay for the bytes over id-correlated, time-limited window
messages; see `browser-extension/README.md` for the protocol. Every download
(article page and images) records its downloader — `extension <version>`,
`proxy <hostname>` or `direct`, plus the fallback chain — in the article's
`fetch.log` and the Diagnostics log.

Unit tests: `src/utils/net/imageSources.test.ts`,
`src/utils/extension/extensionBridge.test.ts`,
`lib/__tests__/ingestion-image-sources.test.ts`.

## Code Structure

- `src/` - React application source
  - `components/` - React components
  - `utils/` - Utility functions (storage, db, etc.)
  - `config/` - Environment configuration
- `tests/e2e/` - Playwright e2e tests
  - `utils/` - Test helper functions
  - `global-setup.ts` - Test server setup
  - `global-teardown.ts` - Test server cleanup
- `lib/` - Shared library code
- `browser-extension/` - Optional MV3 browser extension for Firefox and Chrome (see its README)
- `infra/cors-worker/` - The CORS proxy: Cloudflare Worker and self-hostable Node shell over one core (see its README)
- `infra/cors-stats/` - Usage dashboard for the proxy, backed by Analytics Engine (see its README)
- `test-server/` - Armadietto server for testing

## Internationalization (i18n)

The UI is translated with [i18next](https://www.i18next.com) + `react-i18next`. English and Spanish are supported; the language comes from the `savr-language` cookie if the user picked one in Preferences, otherwise from `navigator.language` (anything starting with `es` resolves to Spanish).

- `src/i18n.ts` — initializes i18next, merges the locale files, exposes `getAppLanguage()` / `setAppLanguage()` / `SUPPORTED_LOCALES`, keeps `<html lang>` and lib's locale in sync.
- `src/locales/<lang>/<area>.json` — one file per UI area (`prefs`, `list`, `article`, `submit`, `diagnostics`, `tts`, `failure`, `common`), each shaped `{"<area>": { "key": "text" }}` and merged into the default namespace at startup. Keys are addressed as `t("prefs.deleteAllArticles")`.
- `lib/src/messages.ts` — English strings produced inside `lib/` (read-time formatting, ingestion progress). lib stays framework-free: it owns the English text and a tiny `t()` that the app points at i18next at startup; `src/locales/es/lib.json` carries the Spanish side.
- `browser-extension/_locales/{en,es}/messages.json` — standard WebExtension `chrome.i18n` messages (the extension follows the browser's language; there is no in-app switch there).

In components: `const { t } = useTranslation();` then `t("area.key")`. Use `{{param}}` placeholders with `t("area.key", { param })` for interpolation and `key_one` / `key_other` with `t("area.key", { count })` for plurals.

To add a string: add the key to **both** `src/locales/en/<area>.json` and `src/locales/es/<area>.json` (same key sets are enforced by `src/i18n.test.ts`, which also checks that `{{placeholders}}` match between languages). To add a language: extend `SUPPORTED_LOCALES` in `src/i18n.ts`, add a `src/locales/<lang>/` directory with every area file (plus `lib.json`), and register it in the resources.

Strings deliberately left in English: console/debug output, thrown `Error` messages surfaced through snackbars, telemetry event names, the prefilled GitHub issue template (`src/utils/failureReport.ts`), CSV export headers, brand/product names, and LLM prompt instructions (summaries are told to answer in Spanish when the UI is in Spanish). The PWA manifest and the static `<title>` in `index.html` are build-time English too — the tab title itself is set at runtime by `useDocumentTitle`.

## Debugging Tips

1. **Check browser console output**: Add `page.on('console', msg => console.log('[BROWSER]', msg.text()))` to tests
2. **Capture page content**: Use `await page.content()` to see what HTML was actually loaded
3. **Use trace mode**: Run with `--trace on` for detailed debugging info
4. **Check test environment**: Ensure `.test-env.json` was created by global-setup
