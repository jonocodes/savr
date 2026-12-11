# Savr

Savr is an app for saving online content to read later.

**Use Savr here (hosted app): https://savr.link**

Savr is an app for saving online content to read later. It is [file-centric, offline first, future proof](#offline-use), and [favors decentralization](#how-to-use-it). Read about the design and motivation in the [FAQ](#faq).

When reading an article in a browser, share it to Savr. Then open Savr later to read it. Savr is a free, hosted or self hosted, progressive web app that works on-line, off-line, and on your phone.

Savr is:

- [0data](https://0data.app/) since it does not store your data. You do.
- [unhosted](https://unhosted.org/) since it is a static site with no backend.
- [local first](https://lofi.so/) since it works offline.

![screenshot](./public/screenshots/screenshots.png)

# Features

- Save articles for reading later
- Remove distractions like advertisements
- Read content and images without an internet connection
- Keep inline video embeds (YouTube, Vimeo, and other players Readability recognises) in the reader
- No dependency on a service/company to do the scraping or storage
- Authorization and cross device synchronization optional (using your Dropbox or Google Drive)
- Learns your reading speed over time and personalizes estimated reading times
- Mark articles as favorites
- Light, dark, and system themes
- English and Spanish interface — detected from your browser, switchable in Preferences (the browser extension follows the browser's language)
- Toggle between a cleaned reader view and the original page
- Share an article's URL out to other apps via the system share sheet (clipboard fallback elsewhere)
- Save content by pasting HTML, Markdown, or plain text, or by uploading PDFs and images
- Report a failed save by filing a prefilled public GitHub issue, with an editable diagnostic payload (hosted builds; off when self-hosting)
- Publish a read-only public copy of your collection
- Open source, cross platform (mobile and desktop/web)
- Use the free hosted version, or self host it
- Non-proprietary since it integrates with any browser and does not need specific extensions installed (see bookmarklet)
- Optional browser extension (Firefox and Chrome) that saves the page you are already reading, without re-downloading it

# Comparison

| Feature                          | Savr        | Pocket * | Omnivore * | Wallabag | [Shiori](https://github.com/go-shiori/shiori) |
| -------------------------------- | ----------- | -------------- | -------- | -------- | ------ |
| Open Source                      | ✅          | ❌              | ✅       | ✅       | ✅     |
| Requires minimal tech knowledge  | ✅          | ✅               | ❌       | ❌       | ❌     |
| Own/Control Your Data            | ✅          | ❌               | ✅       | ✅       | ✅     |
| Offline content including images | ✅          | sometimes cached  | ❌       | ❌       | ❌     |
| Other Content Types              | md, txt, pdf, images | ❌       | pdf       | pdf, epub   | ❌   |
| Offline mobile                   | ✅          | sometimes         | ✅       | ✅       | ❌     |
| Text To Speach                   | ✅          | ✅                | iOS only | android only | ❌     |
| Summary generation               | ✅          | ❌                 | ❌       | ❌       | ❌     |
| Cross Platform (+mobile/browser) | ✅          | ✅                 | ✅       | ✅       | ✅     |
| Cross Browser Extension          | Optional (Firefox/Chrome) | ❌ (chrome/FF)     | ❌       | ❌       | ❌       |
| Does not require an account      | ✅          | ❌                  | ❌       | ❌       | ❌     |

\* before service shutdown

# Progress

Here are most of the planned features.

- [x] offline content and image sync
- [x] browser bookmarklet
- [x] thumbnail generation
- [x] mobile share action
- [x] mobile share-out action (system share sheet on Android, clipboard fallback elsewhere)
- [x] info edit - so you can fix a missing title
- [x] remember scroll position
- [x] text to speach read aloud
- [x] content summarization
- [x] offline sync using remoteStorage.js
- [x] catalog export
- [ ] catalog import
- [x] optional manual content uploading (via pasting, or file dialog) 
- [x] supports additional document types with auto-type detection (pasted html, markdown, plain text)
- [x] supports binary types (pdf, images)
- [ ] multiline url imports
- [ ] advanced image handling
  - [ ] scrape lazy loaded images
  - [ ] discover uncommon tags (ie - srcset and background images)
  - [ ] allow for deferred image loading at view time
- [ ] media types (audio, video) - You may want to check out our sister project [StashCast](https://github.com/jonocodes/stashcast)

See the [changelog](CHANGELOG.md) for the full history of shipped changes.


# How to "install" it

**Hosted app (recommended): https://savr.link**

Savr is a PWA (progressive web app) which means it primarily runs in a browser, but it can also be "installed" as an app on your phone. There it will work offline like your other mobile apps.

https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Guides/Installing

# How to save articles

## In app

When on the main screen you can always click the '+' button and enter a URL.

## Browser extension (recommended)

The [browser extension](browser-extension/) is the recommended way to save from desktop Firefox and Chrome. It adds a toolbar button: click it to save the current page, or right-click it for **Visit Savr** and the extension settings. A setting switches a click back to opening that menu, which is always what happens on Firefox for Android. Unlike a URL save, it scrapes the page you already have open, so it works behind logins, and no CORS proxy is involved for the page itself. The article's images are downloaded by the extension too, so an extension save needs no proxy at all; any image the extension cannot fetch falls back to your configured proxy (or a placeholder). With the extension installed, URLs you type into **Add Article** (and **Refetch**) are downloaded by the extension too, so they work without any CORS proxy; the Add Article dialog says so when no proxy is set. These are anonymous downloads (no cookies), like a proxy's, and anything the extension can't fetch falls back to the proxy. Bookmarklets still use the proxy as before.

Firefox (142+) installs a signed build from the `.xpi` on the newest **[extension release](https://github.com/jonocodes/savr/releases?q=extension&expanded=true)** and keeps it updated; on Android tapping the `.xpi` only downloads it, which you then install from a hidden settings menu (steps in the extension README). Chrome has no store listing yet, so it installs with **Load unpacked**. See [browser-extension/README.md](browser-extension/README.md) for install, settings, how releases are published, and how the delivery flow works — or use the links in **Preferences** (configurable at build time).

## Bookmarklet

If you can't or don't want to install the extension, the bookmarklet works in any desktop browser. Drag the **savr save** link from **Preferences** (listed below the extension) to your bookmarks bar, then click it on a page you want to save. It sends Savr the page you already have open, so it works behind logins, but the article's images are downloaded through your **CORS proxy** — without one, images that block cross-origin requests fall back to a placeholder. On a YouTube watch page the same bookmarklet saves the video's transcript instead (falling back to a normal page save when there is none).

Savr then asks "Save *page title* from *site*?"; click **Save** to keep it. The question is there because any page can open Savr the way a bookmarklet does, and without it a page could add itself to your library after a single unrelated click. Saves from the browser extension don't ask. When the Savr tab closes, the page you saved from says "Article saved successfully!", but only if you clicked **Save**; a bookmarklet installed before this change says it either way, so reinstall it from **Preferences** to get the accurate message. The bookmarklet and extension links appear in **Preferences** only in a desktop browser — they are hidden in the installed app and on touch-only devices (phones, tablets without a mouse), where neither can be used.

### Custom raw-content bookmarklets

Some pages hold content Savr can't extract on its own — for example a YouTube transcript, which is injected by the page's JavaScript and would be rejected by Readability. For these, a site-specific bookmarklet can do the extraction itself and hand Savr the finished content plus metadata (title, author, url). Savr stores it verbatim — no Readability, no scraping — via the raw-ingest path.

Such a bookmarklet opens Savr at `/?rawIngest=1` and, once Savr replies with a `savr-ready` message, posts:

```js
savrWindow.postMessage({
  action: "savr-raw",
  content,                 // the extracted text/HTML/markdown
  contentType: "text/plain", // or text/html, text/markdown, auto
  title, author,           // metadata stored as-is
  url: location.href,      // must be on the posting page's own origin
}, savrOrigin);
```

Savr only accepts a delivered page (`savr-raw`, or the regular bookmarklet's `savr-html`) whose `url` is an http(s) URL on the same origin as the page that posts it, so a page can save itself but cannot save content under another site's address. Even then, Savr shows the page's title and the posting site and saves only after the user clicks **Save**; **Cancel** drops it, and the tab ignores anything else posted to it. Savr then posts the outcome back to the delivering page's window: `{action: "savr-saved"}` once the article is stored, or `{action: "savr-cancelled"}`. A bookmarklet can listen for these, as the Preferences bookmarklet does to stop sending the page and to report the save. Only the browser extension, whose bridge posts from inside Savr's own tab, is exempt from both checks. Articles only ever store, link and open http(s) URLs (plus the `file://` names of uploads, which are never opened).

A working example lives in [`browser-extension/youtube-transcript.js`](browser-extension/youtube-transcript.js) — the YouTube transcript extractor. It is the single source of truth for that extraction: the browser extension serializes the same function into YouTube tabs, and the app's build wraps it into the Savr bookmarklet shown on the Preferences screen, which runs it on YouTube watch pages (the bookmarklet's `SAVR_ORIGIN` placeholder is substituted with the app's origin at runtime). Edit it there if you need to change the extraction.

## In browser

Append the savr url to the front of the url you want to save. For example:

`savr.link/https://github.com/jonocodes/savr/wiki/Welcome-to-Savr`

If you are having trouble with the above path, there are several others that may work better. For example:

`https://savr.link/?saveUrl=https://github.com/jonocodes/savr/wiki/Welcome-to-Savr`

Note: The full url, including protocol (https://), is currently required for the article you want to save.

## Android

If you have ["installed" the PWA](#how-to-install-it), you can send articles to it. Once you visit an article in a mobile browser you can use the browsers "share" button to send it to your installed Savr app.

## iOS

iOS does not allow bookmarklets or sharing to PWAs. However here is a workaround that gets you most of the way there using an iOS shortcut. Click to install this:
https://www.icloud.com/shortcuts/84aaf265120b4fe69268b57b95bc4d14

Now you should be able to send any URL from an app to your web browser. Note this will specifically send the URL to the browser instance of Savr, not the PWA.

This should not be a problem though. You can log into Savr in the browser and the PWA, and [sync them to a cloud provider](#synchronization). That way when you sent to web, the PWA will get the same article.

If you want to create your own shortcut (particularly if you are hosting Savr yourself), here is how I built it.

<div align="center" width="100%">

![iOS-shortcut](./public/screenshots/ios_shortcut.png)

</div>

# Sharing articles out

To send a saved article to another app, open its ⋮ menu (in the list or on the article page) and choose **Share**. On platforms with the Web Share API (Android, iOS, Windows, macOS) this opens the system share sheet with the article's title and URL. Elsewhere — most desktop Linux browsers — Savr falls back to copying the URL to the clipboard.

# Synchronization

If you want to read and save articles on multiple devices you can authorize your cloud service provider (typically Dropbox or Google), to sync your articles. This is optional, and if you don't want to sync you don't need to create any account to use Savr.

Note that you don't need to sync your articles to a cloud service for them to be available offline. They are automatically saved to your device either way.

# AI Summarization

Savr can automatically generate summaries of your saved articles using an LLM to create concise summaries when you save new articles. Any provider with an OpenAI-compatible chat-completions endpoint works — including cloud services and local model servers.

**Providers:** Savr speaks one protocol: the OpenAI-compatible `POST {base}/chat/completions` (plus `GET {base}/models` for the model list). A provider is therefore just an **endpoint URL**, an **API key** and a **model**. Preferences offers a few presets that only fill in the URL:

| Preset | Endpoint URL | Notes |
|---|---|---|
| **Gemini** (default) | `https://generativelanguage.googleapis.com/v1beta/openai` | Free key, no card, at [aistudio.google.com/apikey](https://aistudio.google.com/apikey); free until you add billing to the Google project. Savr suggests Flash-Lite, whose free tier allows the most requests a day. |
| **OpenRouter** | `https://openrouter.ai/api/v1` | One key for hundreds of models. Models ending in `:free` cost nothing (50 requests a day, or 1,000 once you've bought $10 of credit); Savr picks one if you haven't chosen a model. |
| **OpenAI** | `https://api.openai.com/v1` | Paid per request. |
| **Local server** | `http://localhost:8080/v1` | llama.cpp's `llama-server` default; edit for Ollama (`http://localhost:11434/v1`), LM Studio, vLLM, etc. Key optional. |
| **Other…** | (you type it) | Anything else OpenAI-compatible: Groq (`https://api.groq.com/openai/v1`), the self-hosted [Cloudflare Workers AI worker](./infra/cloudflare-ai), a proxy… |

The URL field accepts either the base URL or a full `…/chat/completions` URL (it's trimmed to the base). Typing a preset's own URL selects that preset; a URL on localhost, a private network address or a tailnet (`*.ts.net`) shows as **Local server**. Keys and the chosen model are stored **per URL** in your browser, so switching presets brings each one back. When a typed URL is corrected on the same host the key carries over; a key is never carried to a different host.

Settings saved before presets existed (a Groq/OpenAI/Gemini/Custom provider choice) are migrated on first load, keys included: a Groq setup becomes **Other…** with the Groq URL, so it keeps working.

**Cloudflare Workers AI (self-hosted):** deploy the included worker in [`infra/cloudflare-ai`](./infra/cloudflare-ai) to use Cloudflare's free Workers AI tier behind an OpenAI-compatible URL, with a server-side model whitelist, then enter its URL under **Other…**.

**Customization Options:**
- **Detail Level** - From brief overviews to comprehensive summaries
- **Format** - Choose between paragraphs or bullet points
- **Tone** - Neutral, formal, casual, or technical
- **Focus** - General summary, key facts, action items, main themes, or arguments
- **Custom Prompt** - Advanced users can define their own summarization prompt

**Long articles:** text up to ~12,000 characters (~2,000 words) is summarized in one request. Longer text — longform articles, hour-long transcripts — is split on paragraph/sentence boundaries into ~9,000-character chunks (with a little overlap), each chunk is summarized, and the part summaries are combined into one final summary in a last request. Your detail/tone/format settings shape that final summary, and the focus setting also guides each part; a custom prompt is applied in the combine step, with `{text}` being the part summaries. While this runs, the progress line shows which step it's on (e.g. "step 2 of 4"). Usage is capped at 8 chunks (~70,000 characters, so at most 9 requests per summary); beyond that only the beginning is summarized. Savr then always tells you: a warning above the summary says what percentage of the article it covers (recorded as `summaryMeta.coverage`, so it persists and shows whenever the summary is viewed), the snackbar after generating says so, and so does the ingestion log for summaries made while saving. The same warning appears if the model hit its output length limit on any request (`finish_reason: "length"`), since the summary may then stop mid-way or be missing content (recorded as `summaryMeta.cutOff`).

To enable summarization, go to Preferences and toggle on "Enable summarization", pick a preset (or type a URL), and add a key if the provider needs one. A status line under the key shows whether the endpoint answered ("Connected · N models"). Summaries made while saving an article run whenever the connection is complete: a URL, a key where the preset needs one, and a model.

To choose a model, either type its id directly or pick from the endpoint's current model list, fetched live from `GET {base}/models`. The list loads automatically once the connection is set (when the key or URL changes, when Preferences opens with a saved key, and when **Test** is pressed); the **refresh** button beside the model field re-fetches it on demand. If no model is chosen yet, or the saved one is no longer listed, Savr picks one: the first of the preset's suggested models that the endpoint actually lists, otherwise a model matching the preset's pattern (OpenRouter's `:free`), otherwise the model with the most summaries/day, otherwise the first chat model. Model lists themselves are never hardcoded, so they never go stale.

**Keeping presets working:** `just check-presets` checks every preset that has a key in the environment (`GEMINI_API_KEY`, `OPENROUTER_API_KEY`, `OPENAI_API_KEY`): the model list loads, a suggested model is still listed, and a one-line chat request is answered. A [weekly GitHub Actions run](.github/workflows/check-presets.yml) does the same with the maintainer's own keys as repository secrets (`PRESET_CHECK_GEMINI_API_KEY`, `PRESET_CHECK_OPENROUTER_API_KEY`, `PRESET_CHECK_OPENAI_API_KEY`) and opens an issue when a preset fails; with none set it is skipped. These keys are only for this check; users' own keys stay in their browsers.

> **Note:** summaries are requested directly from your browser, so the provider must send permissive CORS headers. The major cloud providers and llama.cpp's `llama-server` do this by default. Ollama needs `OLLAMA_ORIGINS=*` (or your app's origin) set in its environment to allow browser requests.

<div align="center" width="100%">

![summarization-preferences](./public/screenshots/summarization_preferences.png)

</div>

# How it works

Savr is designed to work like a desktop app. It runs locally and minimizes the need for backend web services. This means that there is no Savr server that stores your info or content. It functions as a desktop app like your calculator or image editor in that you don't need to log in to use it. All content is on your device.

Savr runs entirely as a frontend app so if you want to self host you can use static hosting like github pages.

OK, I lied. You do need to use a CORS proxy server to help fetch new articles, but that is a generic service that has no knowledge of Savr.

(TODO: add more about architecture and article saving flow diagram)

[See this diagram](https://remotestorage.io/unhosted.html) showing how this type of architecture differs from traditional web apps.

# Current state of the project

Basic features have been implemented, but I would consider this in a beta stage. Features will be stabilizing, along with the API contract and database schema.

The app has no version numbers: it deploys continuously from `main`, and a build is identified by its UTC build time, shown as **Deployed** in Preferences and recorded on every article it saves (`ingestPlatform: "typescript/web (2026-11-13T04:12:09Z)"`). [CHANGELOG.md](CHANGELOG.md) is dated to match. The browser extension is versioned separately, because extension stores require it.

# Development

This is a front end react app. Run like so:

> npm install && npm run dev

Then visit http://localhost:3000

Common commands are also in the [Justfile](Justfile) (run `just` to list them). `just ci` runs exactly what the unit-test CI job runs.

If you want to test PWA/production then do

> npm run build:prod && npm run start

Also note that if you host this on a static server, it should support SPA routing and you should serve this app from the root. This is needed to handle dealing with the single path parameter as a URL.

## Browser support

Savr is meant to work on whatever device you read on, so the minimum browser is a deliberate choice, not whatever the libraries happen to require.

| | Versions | Devices this covers |
|---|---|---|
| **Supported** | Safari / iOS 16.4+, Chrome / Edge 111+, Firefox 114+ | every iPhone that can run iOS 16 (iPhone 8 and newer), and any up-to-date desktop or Android browser |
| **Best effort** | Safari / iOS 15.4 – 16.3 | iPhone 6s, 7 and SE (1st gen), which stop at iOS 15 |

- **Supported** is the target: the code and its libraries should only use browser features these versions have.
- **Best effort** means the code is still compiled to run there (`build.target` in `vite.config.ts`), and saving articles works (`src/utils/net/timeoutSignal.ts` stands in for a fetch timeout these versions lack). Some styling can be off, because the UI library uses newer CSS such as `color-mix()`.
- Anything older than iOS 15.4 is not expected to work.

CI checks this on every pull request: the **Old browsers** workflow (`.github/workflows/old-browsers.yml`) loads the built app in WebKit 16.4 and 15.4 (the engines of those Safari versions) and walks the main screens.

Before raising these numbers (a library upgrade that needs newer browsers, or changing `build.target`), check the analytics for how many people are on the versions being dropped.

## E2E testing

Playwright e2e tests can be run through the repo scripts:

> npm run test:e2e

To quickly verify that Playwright is wired up without running the full suite:

> npm run test:e2e:smoke

To run one spec or forward Playwright filters:

> npm run test:e2e:single -- tests/e2e/smoke.spec.ts
> npm run test:e2e:single -- tests/e2e/main-page.spec.ts -g "should display"

## Performance

`just bench-startup`, `just bench-ingest` and `just bench-sync` measure a production build (time to show the article list, to save and open an article, and for a new device to list a synced library) on a simulated mid-range phone, and can compare two builds. CI keeps the startup bundle within a size budget. See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md#performance) for how they work and what keeps the app fast.

# Security

All content is stored locally on your device. Savr has no server side storage. This makes it so we don't need to host any data, and so it can more simply be hosted by you if you want.

This also make it such that there is no login or account creation to use Savr. If you decide to synchronize your data across devices you will need to bring a cloud service. But that authentication is brokered through your browser and does not go through Savr's servers. In the browser your are authenticating directly to the cloud provider only.

## Content-Security-Policy

Savr keeps your storage token, LLM API keys and proxy token in the browser's localStorage, where any script running on Savr's page could read them. So the app ships an enforced Content-Security-Policy that lets only Savr's own scripts run: no inline `<script>`, no inline event handlers, no `javascript:` URLs, no `eval`, and no scripts from other sites (except the telemetry tracker on builds where telemetry is configured).

The policy is a `<meta http-equiv="Content-Security-Policy">` tag that `vite build` writes into `index.html` (source: [`lib/src/csp.ts`](lib/src/csp.ts)), so **a self-hosted build gets it on any static server with no server configuration**. What it allows, and why:

| Directive | Allows | Why |
| --- | --- | --- |
| `default-src` | `'self'` | Anything not listed below |
| `script-src` | `'self'` (+ the GoatCounter script origin when `VITE_GOATCOUNTER_URL` is set) | The point of the policy |
| `connect-src` | `'self' https: http: data: blob:` | remoteStorage servers, CORS proxies and LLM endpoints are user-configured, so this can't be an allowlist; `http:` covers local model servers |
| `img-src`, `media-src` | `'self' data: blob: https: http:` | Saved images are `data:` URLs; image and PDF articles are `blob:` URLs |
| `style-src` | `'self' 'unsafe-inline' https:` | MUI injects `<style>` elements at runtime; Google Fonts and an article's own stylesheets |
| `font-src` | `'self' data: https:` | Google Fonts and an article's own fonts |
| `frame-src` | `blob: https:` | PDFs open in the browser's viewer; video embeds are whatever the article sanitiser keeps. A frame from another site can't read Savr's storage |
| `worker-src` | `'self'` | The PWA service worker |
| `object-src` | `'none'` | |
| `form-action` | `'self'` | |
| `base-uri` | not set | Pages parsed while saving inherit the policy, and Savr gives each a `<base>` of the article's URL so relative links and images resolve. `script-src` already stops a foreign `<base>` from loading scripts |

Only `script-src` is strict; everything else is deliberately open, because none of it can run script in Savr's origin and allowlists would only break future features. So the policy doesn't stop data leaving (it can't: `connect-src` must reach your own endpoints); it stops injected script from running in the first place. It also doesn't cover a compromised npm dependency, which is bundled into Savr's own scripts. Bookmarklets are unaffected: they run in the page you're saving, not in Savr.

Things that need a change to `lib/src/csp.ts`: any third-party or inline script (including tooling that injects one, such as `@vitejs/plugin-react`'s Fast Refresh preamble), `eval`, WebAssembly (`'wasm-unsafe-eval'`) and workers from `blob:` URLs.

If you change Savr and something is blocked, the browser console says which directive refused it, and the e2e suite fails on any violation (see [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)). The reasoning is recorded in [ADR 0007](docs/adr/0007-enforced-csp-as-meta-tag.md).

# Privacy & telemetry

The hosted app at `savr.link` collects a small amount of **anonymous** usage data — just enough to gauge how many people use Savr and roughly where they are. It only ever records **that** something happened (for example, that an article was saved), never **what** — your article URLs, titles, and content are never sent, and there is no account or identity involved. It's on by default, turned off with one switch in **Preferences → Privacy**, and off entirely for self-hosted builds.

For the full details — including the exact list of every event, how to opt out, and self-hosting options — see [docs/TELEMETRY.md](docs/TELEMETRY.md).

# Offline Use

The Savr apps do not need an internet connection to read content, since it has all been downloaded. Additionally you don't even need the app to read the articles since the HTML archive is self contained.

</div>

Of course you wont be able to modify your collection when the app is not running. Have a look at your data directory. It is simply organized so you can copy out single articles if needed.

# FAQ

## What makes Savr easier than other read-it-later apps?

There is nothing to install and nothing to sign up for. You don't download an app, stand up a server, or create an account — you just [open the site](https://savr.link) and start saving.

Because Savr is a [static web app with no backend](#why-not-use-an-existing-open-source-project), everything runs right in your browser:

- **No account.** Your articles are saved straight to your device. Syncing across devices is optional, and if you want it you use [your own Dropbox or Google Drive](#synchronization) — there's still no Savr account to manage.
- **No install required.** It works in any browser. If you want an app-like experience you can optionally ["install" it as a PWA](#what-is-a-pwa), but you never have to.
- **No extension required.** Save from any browser with the [bookmarklet](#what-is-a-bookmarklet) or by [prepending the Savr URL](#in-browser) — no store-specific extension needed. (An optional [browser extension](#browser-extension-recommended) for Firefox and Chrome exists if you prefer a toolbar button.)
- **Nothing to maintain.** With no server, there's nothing for you (or a company) to keep online, patch, or pay for.

## What makes Savr an app for power users?

Under the simple surface there's a lot of depth for people who want more control:

- **Save more than just web articles.** Beyond scraping a URL, you can [paste HTML, Markdown, or plain text, or upload PDFs and images](#features), with automatic content-type detection.
- **Adaptive reading times.** Savr learns your reading speed over time and personalizes the estimated reading time for each article, instead of assuming a fixed words-per-minute.
- **AI summaries, your way.** Generate summaries with [any OpenAI-compatible provider](#ai-summarization) — cloud or a local model server — and tune the detail level, format, tone, and focus, or supply your own prompt.
- **Text-to-speech.** Have articles read aloud, cross-platform.
- **Own your data as plain files.** Everything is stored in open, [future-proof file formats](#offline-use) you can read, back up, or process with other tools — no proprietary database to escape.
- **Bring your own infrastructure.** Point Savr at [your own CORS proxy](#what-is-cors) for better reliability, speed, and privacy, and self-host the whole thing if you want.
- **Publish a public copy.** Share a read-only public version of your collection.
- **Reader or original.** Toggle between the cleaned, distraction-free reader view and the original page.

## Why another read-it-later app?

I consider myself a self-hosting enthusiast, who does not like to self-host :smile:. I love open source and open formats, but I don't think every single purpose app should require a custom backend for it.

After using Pocket for 10+ years I decided it was time to take control of my own content collection. But why does Pocket need a special backend? Yes, it helps scrape the articles, but for the most part its just an API that handles authorization and storing arbitrary content. Moving the scraping into the client app makes the backend no longer necessary.

Good examples of apps that work well with filesystems and open data formats are [Obsidian](https://obsidian.md/) (for notes) and [Keepass](https://keepass.info/) (for passwords). You can run them on mobile, or desktop. All the functionality is in the app and a server is not required.

Generally, **I would like more apps that exist in this space**. Like:
calendar, contacts, [bookmark manager](https://github.com/sissbruecker/linkding), [inventory](https://inventree.org/), [physical document management](https://docs.paperless-ngx.com/), and yes - another todo app.

## Why not use an existing open source project?

There are some great projects like [Wallabag](https://wallabag.org/) and [Omnivore](https://github.com/omnivore-app/omnivore), but they require centralized hosting. Doing away with the server lets you not have to worry about:

- storage
- certificates
- passwords
- redundancy
- uptime
- firewalls
- DNS
- authorization
- many of the other things that come with system administration

## What is CORS

CORS (Cross-Origin Resource Sharing) is a security feature implemented by web browsers that prevents websites from making requests to different domains. This is a security measure to protect users from malicious websites that might try to access data from other sites.

**Why does Savr need it?**  
When you save an article, Savr needs to fetch the content from the original website. However, due to CORS restrictions, many websites tell thew browser they want content blocked if loaded from a different domain. This often prevents Savr from fetching content and images.

**How does Savr solve this?**  
Savr uses a CORS proxy server that acts as a middleman. Instead of your browser directly requesting content from the original website, it requests it through the proxy server, which then fetches the content and sends it back to Savr.

If you have the [browser extension](#browser-extension-recommended) installed, Savr asks it first: the extension isn't bound by CORS, so it downloads pages and images itself and the proxy is only a fallback. With the extension you can leave the proxy unset entirely.

Savr is also polite about how it uses the proxy: identical requests in flight are de-duplicated, a URL that keeps failing is backed off (a 404 is not retried automatically), and if the proxy itself is rate-limited Savr pauses requests for a cooldown instead of hammering it. If an image can't be downloaded when you save an article, it is replaced with a local placeholder, so reading the saved article never contacts the original site again.

**When the proxy stops working**  
If the proxy itself fails (rather than the site you're saving), Savr shows a banner on the article list and the add screen, and a status line under **Preferences → CORS Proxy**, saying only what it observed:

| Observed | Message |
|---|---|
| The proxy itself answers with HTTP 429 | "Your CORS proxy is rate-limiting requests (HTTP 429)." |
| Something answers, but not the proxy's own code | "Your CORS proxy is responding but not working. It may have hit a usage limit or be misconfigured." |
| Nothing answers while you're online | "Your CORS proxy isn't responding. Check the URL in Preferences." |

The middle case is what a capped Cloudflare worker looks like: past the free plan's 100k requests/day the edge serves its own error page (1027) without CORS headers, so the browser hides the status. Savr tells it apart by probing the proxy prefix (with an empty target) twice, once normally and once with `no-cors`: our worker answers with CORS headers even on errors, while a `no-cors` request succeeds whenever anything answered. A 429 is probed too, because the proxy passes a site's own 429 straight through: only if the probe is also refused with 429 is the proxy blamed; otherwise just that page or image backs off. A probe runs at most once per minute, only after a network-level failure or a 429, and a bad verdict pauses proxied requests for a cooldown. Savr never switches proxies by itself and never guesses a reset time. While the proxy is failing, a failed save says so ("Couldn't save: your CORS proxy isn't working…") instead of offering to report the article, which isn't at fault; on desktop the banner also points out that saving with the browser extension needs no proxy. The banner clears as soon as a request or probe succeeds; **Diagnostics → CORS Proxy Health** shows the raw probe results, and roughly how many proxy requests this device sent today (other devices share the same proxy, so it's only a hint).

**Why bring your own proxy?**  
While Savr provides a default proxy, you can configure your own CORS proxy server for:

- **Better reliability**: Public proxies can be unstable or go down
- **Faster performance**: Your own proxy is typically faster than shared public ones
- **More control**: You can configure it exactly how you need it
- **Privacy**: Your requests aren't going through a third-party service

**Set up your own proxy (one click)**  
The shared default proxy has a free-tier request cap that everyone shares, so it only serves the hosted app (savr.link, its preview deploys, and localhost for development). It still fetches articles from any site; it just refuses other calling sites. If you self-host the Savr app on your own domain, you need your own proxy. You can deploy your own copy in a couple of minutes, locked with a secret token so only your devices can use it:

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/jonocodes/savr/tree/main/infra/cors-worker)

1. Deploy the worker. If you don't set a token yet, don't worry: an unconfigured proxy refuses to proxy anything, so a missed step can never leave it open to strangers.
2. Open the deployed worker URL. It shows a setup page with a freshly generated token, the command to set it, and the exact string to paste into Savr.
3. Paste that string into **Preferences → CORS Proxy**.

**No Cloudflare account?** The same proxy runs on any machine with Docker (or Node 20+): `docker compose up -d --build cors-proxy` from this repo starts it on port 8787, with the same setup page and token lock. Self-hosted, it also refuses hostnames that *resolve* to your private network, so it can't be used to reach your router or other services. See [Self-host without Cloudflare](infra/cors-worker/README.md#self-host-without-cloudflare-node--docker).

The shared default proxy keeps anonymous aggregate usage statistics (country, content type, status, calling site — never URLs or IPs) so its reliability and quota can be watched; your own proxy records nothing. See [docs/TELEMETRY.md](docs/TELEMETRY.md#cors-proxy-statistics-maintainers) and [infra/cors-stats](infra/cors-stats/README.md).

The proxy setting is kept in your browser's localStorage (never in a cookie), and the token is masked in the app's diagnostic log and failure reports. Full details, including token rotation, are in [infra/cors-worker/README.md](infra/cors-worker/README.md).

You can learn more about CORS on [Wikipedia](https://en.wikipedia.org/wiki/Cross-origin_resource_sharing).

## How do I find out why an article failed to save?

Savr keeps an on-device app log of failures — article downloads, image and thumbnail downloads, and summarization errors. Each article and image download also records which downloader delivered it — `extension <version>`, `proxy <hostname>` (never the token), or `direct` — including any fallback chain (e.g. `extension 1.0.0 failed (HTTP 403) -> proxy my-worker.workers.dev ok`); the same line goes into the article's own `fetch.log`. Open **Preferences → Diagnostics** to see the most recent 500 entries, filter them, and copy them as text. The log never leaves your device, and it is handy on a phone where there's no JavaScript console to check.

On the hosted app, a failed article save also offers to file a public GitHub issue: Savr shows the diagnostic payload it would send, lets you edit it, and then opens a prefilled new-issue form under your own GitHub account. Nothing is sent unless you press **File on GitHub**, and self-hosted builds don't show the offer at all (see [docs/TELEMETRY.md](docs/TELEMETRY.md) and [docs/ENVIRONMENT_VARIABLES.md](docs/ENVIRONMENT_VARIABLES.md)).

## What is a PWA

A PWA (Progressive Web App) is a web application that can be installed on your device like a native app. PWAs work offline, can send notifications, and provide an app-like experience while running in your browser. You can "install" them from your browser's menu, and they'll appear in your app launcher alongside other apps.

Learn more about PWAs on [MDN Web Docs](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps).

## What is a bookmarklet

A bookmarklet is a small piece of JavaScript code stored as a bookmark in your browser. When you click on it, it runs the JavaScript code on the current page. In Savr's case, the bookmarklet extracts the current page's URL and opens Savr with that URL ready to be saved.

Bookmarklets work across all browsers and don't require any extensions or special permissions. They're a simple, lightweight way to add functionality to any website.

Learn more about bookmarklets on [Wikipedia](https://en.wikipedia.org/wiki/Bookmarklet).
