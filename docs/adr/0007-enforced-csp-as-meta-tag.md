# 0007. The app enforces a script-only CSP, shipped as a meta tag

*Status: Accepted · 2026-11-28*

## Context

Savr keeps the storage token, LLM API keys and the proxy token in localStorage, so any script that runs in Savr's origin can read them (GHSA-cwwx-38cm-37px was one such path). A Content-Security-Policy can stop injected script from running at all (#149).

Savr is a static app hosted on savr.link (Netlify) and self-hosted on arbitrary static servers. It talks to endpoints the user configures: remoteStorage servers, CORS proxies, any OpenAI-compatible LLM URL, including local `http:` model servers. Telemetry loads GoatCounter's script only on builds that configure it.

## Decision

- **Where:** `vite build` writes the policy into `index.html` as a `<meta http-equiv="Content-Security-Policy">` tag, built from the `VITE_*` env by `lib/src/csp.ts`. A meta tag works on every host with no server config.
- **What it protects:** script execution. `script-src` is `'self'` (plus the GoatCounter script origin only when `VITE_GOATCOUNTER_URL` is set): no inline script, inline handlers, `javascript:` URLs or `eval`.
- **Only `script-src` is strict.** Every other source list is open to `https:` (and `data:`/`blob:`/`http:` where needed): images, media, styles, fonts and frames can't run script in Savr's origin (a cross-origin frame can't read its storage), and allowlists there would only break future features such as new embed types. `connect-src` must reach user-configured endpoints anyway, so the policy doesn't try to stop exfiltration.
- **No `frame-ancestors`:** other sites (a dashboard, say) can still frame Savr. Clickjacking is accepted as the cost of keeping that open.
- **No `base-uri`:** documents made with `DOMParser` inherit the page's policy, and ingestion gives each parsed article a `<base>` of its URL so Readability resolves relative links and images. `base-uri 'self'` broke that.
- **Rollout:** enforced directly rather than via a Report-Only period. Instead, every e2e spec fails on any logged CSP violation (`tests/e2e/fixtures.ts`), and the whole suite, including the extension and bookmarklet specs, passed under the enforced policy before it shipped.

## Consequences

- New features that need inline script (including dev tooling such as `@vitejs/plugin-react`'s Fast Refresh preamble), `eval`, WebAssembly, `blob:` workers or a third-party script must change `lib/src/csp.ts` (and its tests) deliberately. The browser console names the refusing directive.
- A compromised npm dependency is bundled into Savr's own scripts and is not stopped by the policy.
- E2E specs take `test` from `tests/e2e/fixtures.ts` and poll with `waitForInPage`, because Playwright's `page.waitForFunction` evaluates its predicate with `eval` inside the page. ESLint enforces both.
- MUI requires `style-src 'unsafe-inline'`; style injection stays possible.
