# Common commands. App recipes delegate to package.json scripts (the source of
# truth for how the app builds and tests); the rest are commands that otherwise
# lived only in CI or in READMEs. `just ci` runs what the unit-tests CI job runs.

default:
    @just --list

# Vite dev server (debug on)
dev:
    npm run dev

build:
    npm run build

lint:
    npm run lint

typecheck:
    npx tsc --noEmit

# Jest unit tests
test *args:
    npm test -- {{args}}

# Playwright e2e via scripts/run-e2e.js (per-worktree ports); pass spec paths to narrow
e2e *args:
    npm run test:e2e -- {{args}}

# CORS proxy and stats workers (node --test)
test-workers:
    node --test infra/cors-worker/*.test.mjs infra/cors-stats/*.test.mjs

test-extension:
    node --test scripts/extension-release.test.mjs

# Runs real `vite build`s: the build timestamp is baked in (#68), index.html carries the CSP (#149), and the startup bundle stays within budget
test-build:
    # One at a time: Vite 8 refuses to run two builds of a project at once.
    node --test --test-concurrency=1 scripts/build-stamp.test.mjs scripts/csp-build.test.mjs scripts/bundle-budget.test.mjs

# Startup benchmark of the built app (list with N articles, 4x CPU, cold 4G); compare builds with --dist a,b
bench-startup *args: build
    node scripts/bench-startup.mjs {{args}}

# First-sync benchmark of the built app (new device, account with N articles on an in-process Armadietto); compare builds with --dist a,b
bench-sync *args: build
    node scripts/bench-sync.mjs {{args}}

# Save benchmark of the built app (URL with images behind a simulated proxy, then opening it); compare builds with --dist a,b
bench-ingest *args: build
    node scripts/bench-ingest.mjs {{args}}

# AMO's rules for unlisted (self-hosted) Firefox add-ons
lint-extension:
    npx --yes web-ext@10 lint --self-hosted --source-dir browser-extension

# Check each summarization preset still works (needs GEMINI_API_KEY / OPENROUTER_API_KEY / OPENAI_API_KEY; others skipped). Runs weekly in CI.
check-presets *args:
    npx tsx scripts/check-presets.ts {{args}}

# Everything the unit-tests CI job runs, in the same order
ci: lint typecheck test test-workers test-extension test-build lint-extension

# Deploy your own token-locked CORS proxy worker (Cloudflare auth required)
deploy-proxy:
    cd infra/cors-worker && npx wrangler deploy --env=""

# Deploy the SHARED public proxy instance (maintainers only)
deploy-proxy-public:
    cd infra/cors-worker && npx wrangler deploy --env public

# Self-hosted CORS proxy (Node shell) on :8787; PROXY_TOKENS from .env
proxy-up:
    docker compose up -d --build cors-proxy
