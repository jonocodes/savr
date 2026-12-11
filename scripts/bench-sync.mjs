#!/usr/bin/env node
// First-sync benchmark: a new device connects to a remoteStorage account that
// already holds N articles. How long until they are in the list?
//
//   npm run build && node scripts/bench-sync.mjs [--articles 60] [--body-kb 300] [--runs 3] [--cpu 4] [--dist dist[,other-dist]]
//
// Starts an in-process Armadietto server (as the e2e suite does), fills one
// user's /savr/ with N articles shaped like real saves (article.json, an
// index.html with inlined image bytes, raw.html, an image resource and a
// thumbnail), then opens each built app in a fresh browser context that is
// already connected (remoteStorage's saved connection is put in localStorage
// before the app loads, as on a returning device) and times the first row and
// all N rows appearing. Builds given as a comma-separated --dist are
// interleaved run by run. Reports medians in ms.
//
// Run inside flox (Playwright's Chromium); in a paseo worktree unset
// LD_LIBRARY_PATH first (see docs/DEVELOPMENT.md).
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { chromium } from "playwright";

const require = createRequire(import.meta.url);
const Armadietto = require("armadietto");

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => {
    if (a.startsWith("--")) acc.push([a.slice(2), all[i + 1]]);
    return acc;
  }, [])
);
const ARTICLES = Number(args.articles ?? 60);
const BODY_KB = Number(args["body-kb"] ?? 300);
const RUNS = Number(args.runs ?? 3);
const CPU_SLOWDOWN = Number(args.cpu ?? 4);
const DISTS = (args.dist ?? "dist").split(",").map((d) => path.resolve(d));
const USER = "benchuser";

const TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".png": "image/png",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

function serveDist(dir) {
  const server = http.createServer((req, res) => {
    let file = path.join(dir, decodeURIComponent(new URL(req.url, "http://x").pathname));
    if (!file.startsWith(dir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      file = path.join(dir, "index.html");
    }
    res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

const freePort = () =>
  new Promise((resolve) => {
    const s = http.createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

/** Base64 filler standing in for inlined image bytes. */
const filler = (kb) => Buffer.alloc(Math.round(kb * 768), 7).toString("base64");

function articleFiles(i) {
  const slug = `bench-sync-article-${i}`;
  const article = {
    slug,
    title: `Synced benchmark article ${i}`,
    url: `https://example.com/sync/${i}`,
    state: "unread",
    publication: null,
    author: "A. Writer",
    publishedDate: new Date(Date.UTC(2025, 0, 1 + (i % 300))).toISOString(),
    ingestDate: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
    ingestPlatform: "typescript/web (bench)",
    ingestSource: "url",
    mimeType: "text/html",
    wordCount: 1500,
    progress: 0,
  };
  const body = `<p>${"Some article text. ".repeat(400)}</p><img src="data:image/png;base64,${filler(BODY_KB)}">`;
  return [
    [`saves/${slug}/article.json`, "application/json", JSON.stringify(article)],
    [`saves/${slug}/index.html`, "text/html", `<html><body>${body}</body></html>`],
    [`saves/${slug}/raw.html`, "text/html", `<html><body>${filler(BODY_KB / 2)}</body></html>`],
    [`saves/${slug}/fetch.log`, "text/plain", "bench"],
    [`saves/${slug}/resources/image-0.png`, "image/png", `data:image/png;base64,${filler(BODY_KB / 3)}`],
    [`saves/${slug}/resources/thumbnail.webp.data`, "image/webp", `data:image/webp;base64,${filler(8)}`],
  ];
}

async function startStorage() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "savr-bench-sync-"));
  const port = await freePort();
  const store = new Armadietto.FileTree({ path: dir });
  await store.createUser({ username: USER, password: "benchpass", email: "bench@example.com" });
  const token = await store.authorize("http://127.0.0.1", USER, { "/": ["r", "w"] });
  const server = new Armadietto({
    store,
    http: { host: "127.0.0.1", port },
    allow: { signup: false },
    https: false,
    // A file transport, so it doesn't fall back to logging every request to stdout.
    logging: { log_dir: dir, stdout: [], log_files: ["error"] },
  });
  await server.boot();
  const href = `http://127.0.0.1:${port}/storage/${USER}`;
  // Fill the account over HTTP, a few requests at a time.
  const puts = [];
  for (let i = 0; i < ARTICLES; i++) puts.push(...articleFiles(i));
  let next = 0;
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      while (next < puts.length) {
        const [file, type, body] = puts[next++];
        const res = await fetch(`${href}/savr/${file}`, {
          method: "PUT",
          headers: { authorization: `Bearer ${token}`, "content-type": type },
          body,
        });
        if (!res.ok) throw new Error(`PUT ${file}: ${res.status}`);
      }
    })
  );
  return { dir, port, href, token, server };
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

async function measure(browser, origin, storage) {
  const context = await browser.newContext({ serviceWorkers: "block", locale: "en-US" });
  await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
  const settings = {
    userAddress: `${USER}@127.0.0.1:${storage.port}`,
    href: storage.href,
    storageApi: "draft-dejong-remotestorage-22",
    token: storage.token,
    properties: {
      "http://remotestorage.io/spec/version": "draft-dejong-remotestorage-22",
      "http://tools.ietf.org/html/rfc6749#section-4.2": `http://127.0.0.1:${storage.port}/oauth/${USER}`,
    },
  };
  await context.addInitScript((s) => {
    if (sessionStorage.getItem("bench-seeded")) return;
    sessionStorage.setItem("bench-seeded", "1");
    localStorage.setItem("remotestorage:wireclient", JSON.stringify(s));
    localStorage.setItem("remotestorage:backend", "remotestorage");
  }, settings);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU_SLOWDOWN });
  await page.goto(origin + "/", { waitUntil: "commit" });
  // Polled from inside the page: the app's CSP refuses waitForFunction's eval.
  const times = await page.evaluate(
    (n) =>
      new Promise((resolve) => {
        let first = null;
        const check = () => {
          const rows = document.querySelectorAll('[data-testid="article-menu-button"]').length;
          if (rows > 0 && first === null) first = performance.now();
          if (rows >= n) resolve({ first, all: performance.now() });
          else setTimeout(check, 25);
        };
        check();
      }),
    ARTICLES
  );
  if (process.env.BENCH_SYNC_TIMELINE) {
    // The app's own sync diagnostics (window.__savrDiag), relative to navigation.
    const timeline = await page.evaluate(async () => {
      await new Promise((r) => setTimeout(r, 4000));
      const t0 = performance.timeOrigin;
      return (window.__savrDiag ?? []).map((e) => ({
        t: Math.round(e.ts - t0),
        category: e.category,
        name: e.data?.name ?? e.data?.source ?? e.data?.phase ?? "",
        path: e.data?.path,
      }));
    });
    const summary = {};
    for (const e of timeline) {
      const key = `${e.category}:${e.name}`;
      summary[key] ??= { first: e.t, last: e.t, count: 0 };
      summary[key].last = e.t;
      summary[key].count++;
    }
    console.log(JSON.stringify(summary, null, 1));
    if (process.env.BENCH_SYNC_TIMELINE === "full") {
      for (const e of timeline) if (e.category !== "handler") console.log(e.t, e.category, e.name, e.path ?? "");
    }
  }
  await context.close();
  return times;
}

const browser = await chromium.launch({ args: ["--no-sandbox", "--disable-gpu"] });
const servers = [];
let storage;
try {
  storage = await startStorage();
  const builds = [];
  for (const dist of DISTS) {
    const server = await serveDist(dist);
    servers.push(server);
    builds.push({ dist, origin: `http://127.0.0.1:${server.address().port}` });
  }
  console.log(
    `articles=${ARTICLES} body=${BODY_KB}KiB cpu=${CPU_SLOWDOWN}x runs=${RUNS} (medians; builds interleaved)`
  );
  const results = builds.map(() => []);
  for (let i = 0; i < RUNS; i++) {
    for (const [b, build] of builds.entries()) results[b].push(await measure(browser, build.origin, storage));
  }
  for (const [b, build] of builds.entries()) {
    const m = (k) => Math.round(median(results[b].map((r) => r[k])));
    console.log(
      `${path.relative(process.cwd(), build.dist).padEnd(24)} first row ${String(m("first")).padStart(6)} ms   all ${ARTICLES} rows ${String(m("all")).padStart(6)} ms`
    );
  }
} finally {
  await browser.close();
  for (const server of servers) server.close();
  if (storage) {
    storage.server.stop?.();
    fs.rmSync(storage.dir, { recursive: true, force: true });
  }
  // Armadietto keeps its listener open; nothing else is pending.
  process.exit(0);
}
