# 0007. The app enforces a script-only CSP, shipped as a meta tag

*Status: Accepted · 2026-11-28*

## Context

Savr keeps the storage token, LLM API keys and the proxy token in localStorage, so any script that runs in Savr's origin can read them (GHSA-cwwx-38cm-37px was one such path). A Content-Security-Policy can stop injected script from running at all (#149).

Savr is a static app hosted on savr.link (Netlify) and self-hosted on arbitrary static servers. It talks to endpoints the user configures: remoteStorage servers, CORS proxies, any OpenAI-compatible LLM URL, including local `http:` model servers. Telemetry loads GoatCounter's script only on builds that configure it.

## Decision

- **Where:** `vite build` writes the policy into `index.html` as a `<meta http-equiv="Content-Security-Policy">` tag, built from the `VITE_*` env by `lib/src/csp.ts`. A meta tag works on every host with no server config. The one directive a meta tag can't carry, `frame-ancestors 'none'`, is sent as a header on savr.link (`public/_headers`).
- **What it protects:** script execution. `script-src` is `'self'` (plus the GoatCounter script origin only when `VITE_GOATCOUNTER_URL` is set): no inline script, inline handlers, `javascript:` URLs or `eval`.
- **What it doesn't:** exfiltration. `connect-src` must allow any `https:`/`http:` endpoint, so `img-src`/`media-src` stay open too; closing them would protect nothing.
- **`frame-src`** lists exactly the video-embed hosts the article sanitiser keeps (`ALLOWED_VIDEO_EMBED_REGEX`), plus `blob:` for PDFs. A unit test keeps the two in step.
- **No `base-uri`:** documents made with `DOMParser` inherit the page's policy, and ingestion gives each parsed article a `<base>` of its URL so Readability resolves relative links and images. `base-uri 'self'` broke that.
- **Rollout:** enforced directly rather than via a Report-Only period. Instead, every e2e spec fails on any logged CSP violation (`tests/e2e/fixtures.ts`), and the whole suite, including the extension and bookmarklet specs, passed under the enforced policy before it shipped.

## Consequences

- New features that need inline script, `eval`, a third-party script, or a new frame host must change `lib/src/csp.ts` (and its tests) deliberately. The browser console names the refusing directive.
- E2E specs take `test` from `tests/e2e/fixtures.ts` and poll with `waitForInPage`, because Playwright's `page.waitForFunction` evaluates its predicate with `eval` inside the page. ESLint enforces both.
- MUI requires `style-src 'unsafe-inline'`; style injection stays possible.
- Self-hosters behind a server that can set headers should add `frame-ancestors 'none'` themselves.
