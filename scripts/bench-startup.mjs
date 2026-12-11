#!/usr/bin/env node
// Startup benchmark: how long a built Savr takes to show the article list.
//
//   npm run build && node scripts/bench-startup.mjs [--articles 300] [--runs 5] [--dist dist[,other-dist]]
//
// Serves the built app (no backend), seeds N articles into IndexedDB, then
// measures fresh-context loads under a mid-range-phone profile (4x CPU
// slowdown; "cold" also throttles the network to ~Fast 4G and has no HTTP or
// service-worker cache). Third-party requests are blocked so numbers are
// repeatable offline; "cold" stands in a delayed Google Fonts stylesheet.
// Reports medians in ms.
//
// Run inside flox (Playwright's Chromium); in a paseo worktree unset
// LD_LIBRARY_PATH first (see docs/DEVELOPMENT.md).
import http from "node:http";
import zlib from "node:zlib";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => {
    if (a.startsWith("--")) acc.push([a.slice(2), all[i + 1]]);
    return acc;
  }, [])
);
const ARTICLES = Number(args.articles ?? 300);
const RUNS = Number(args.runs ?? 5);
// Comma-separated: compare builds, e.g. --dist /tmp/main-dist,dist
const DISTS = (args.dist ?? "dist").split(",").map((d) => path.resolve(d));
const CPU_SLOWDOWN = Number(args.cpu ?? 4);
const LATENCY_MS = 150; // "cold" round-trip time

const TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

const gzipped = new Map();

function serve(dir) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    let file = path.join(dir, decodeURIComponent(url.pathname));
    if (!file.startsWith(dir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      file = path.join(dir, "index.html"); // SPA fallback
    }
    const type = TYPES[path.extname(file)] ?? "application/octet-stream";
    // Compress text like the real host (Netlify) does, so cold-load bytes are realistic.
    if (/text|javascript|json/.test(type) && /gzip/.test(req.headers["accept-encoding"] ?? "")) {
      if (!gzipped.has(file)) gzipped.set(file, zlib.gzipSync(fs.readFileSync(file), { level: 6 }));
      res.writeHead(200, { "content-type": type, "content-encoding": "gzip" });
      res.end(gzipped.get(file));
      return;
    }
    res.writeHead(200, { "content-type": type });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

function fakeArticles(n) {
  const states = ["unread", "unread", "unread", "archived", "reading"];
  return Array.from({ length: n }, (_, i) => ({
    slug: `bench-article-${i}`,
    title: `Benchmark article number ${i} with a reasonably long title for wrapping`,
    url: `https://example.com/articles/${i}`,
    state: states[i % states.length],
    publication: "Example Times",
    author: "A. Writer",
    publishedDate: new Date(Date.UTC(2025, 0, 1 + (i % 300))).toISOString(),
    ingestDate: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
    ingestPlatform: "typescript/web (bench)",
    ingestSource: "bench",
    mimeType: "text/html",
    wordCount: 500 + ((i * 37) % 4000),
    progress: (i * 13) % 100,
    favorite: i % 11 === 0,
  }));
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

async function seed(browser, origin, articles) {
  const context = await browser.newContext({ serviceWorkers: "block" });
  await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
  const page = await context.newPage();
  await page.goto(origin + "/");
  // Let the app create its Dexie schema, then write rows straight into it.
  await page.waitForFunction(() => document.querySelector("#root")?.childElementCount > 0);
  await page.waitForTimeout(500);
  await page.evaluate(async (rows) => {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open("savrDb");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    await new Promise((resolve, reject) => {
      const tx = db.transaction("articles", "readwrite");
      const store = tx.objectStore("articles");
      store.clear();
      for (const row of rows) store.put(row);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, articles);
  const state = await context.storageState({ indexedDB: true });
  await context.close();
  return state;
}

async function measure(browser, origin, storageState, { throttleNetwork, expectItems, expectRows }) {
  const context = await browser.newContext({ serviceWorkers: "block", locale: "en-US", storageState });
  await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU_SLOWDOWN });
  if (throttleNetwork) {
    // A cold visit also opens a new connection to Google Fonts (DNS, TCP, TLS,
    // request: ~4 round trips) for the stylesheet. Model it with a delayed
    // empty stylesheet; the font files themselves stay blocked.
    await context.route(/^https:\/\/fonts\.googleapis\.com\//, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 4 * LATENCY_MS));
      await route.fulfill({ status: 200, contentType: "text/css", body: "/* fonts */" });
    });
    await cdp.send("Network.enable");
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
    await cdp.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: LATENCY_MS,
      downloadThroughput: (9 * 1024 * 1024) / 8,
      uploadThroughput: (1.5 * 1024 * 1024) / 8,
    });
  }
  await page.goto(origin + "/", { waitUntil: "commit" });
  const selector = expectItems ? '[data-testid="article-menu-button"]' : 'text=Start saving articles';
  await page.waitForSelector(selector, { timeout: 120_000 });
  const listVisible = await page.evaluate(() => performance.now());
  // Every row of the default (unread) view in the DOM. Polled from inside the
  // page: the app's CSP refuses waitForFunction's eval.
  const allRows = await page.evaluate(
    (n) =>
      new Promise((resolve) => {
        const check = () =>
          document.querySelectorAll('[data-testid="article-menu-button"]').length >= n
            ? resolve(performance.now())
            : requestAnimationFrame(check);
        check();
      }),
    expectRows
  );
  const t = await page.evaluate(() => {
    const nav = performance.getEntriesByType("navigation")[0];
    const fcp = performance.getEntriesByName("first-contentful-paint")[0];
    return {
      fcp: fcp ? fcp.startTime : NaN,
      domContentLoaded: nav.domContentLoadedEventEnd,
    };
  });
  const transferredJs = await page.evaluate(() =>
    performance
      .getEntriesByType("resource")
      .filter((e) => e.initiatorType === "script" || e.name.endsWith(".js"))
      .reduce((n, e) => n + (e.encodedBodySize || 0), 0)
  );
  await context.close();
  return { ...t, listVisible, allRows, transferredJs };
}

const browser = await chromium.launch({ args: ["--no-sandbox", "--disable-gpu"] });
const servers = [];
try {
  const seeded = fakeArticles(ARTICLES);
  const unreadRows = seeded.filter((a) => a.state === "unread").length;
  // One server (so one origin, one IndexedDB) per build under test.
  const builds = [];
  for (const dist of DISTS) {
    const server = await serve(dist);
    servers.push(server);
    const origin = `http://127.0.0.1:${server.address().port}`;
    builds.push({
      dist,
      origin,
      empty: await seed(browser, origin, []),
      full: await seed(browser, origin, seeded),
    });
  }
  const scenarios = [
    { name: `fast net, 0 articles`, seeded: "empty", throttleNetwork: false, expectItems: false, expectRows: 0 },
    { name: `fast net, ${ARTICLES} articles`, seeded: "full", throttleNetwork: false, expectItems: ARTICLES > 0, expectRows: unreadRows },
    { name: `cold 4G, ${ARTICLES} articles`, seeded: "full", throttleNetwork: true, expectItems: ARTICLES > 0, expectRows: unreadRows },
  ];
  console.log(`cpu=${CPU_SLOWDOWN}x runs=${RUNS} (medians; builds interleaved run by run)`);
  for (const s of scenarios) {
    const results = builds.map(() => []);
    for (let i = 0; i < RUNS; i++) {
      for (const [b, build] of builds.entries()) {
        results[b].push(await measure(browser, build.origin, build[s.seeded], s));
      }
    }
    for (const [b, build] of builds.entries()) {
      const m = (k) => Math.round(median(results[b].map((r) => r[k])));
      console.log(
        `${s.name.padEnd(24)} ${path.relative(process.cwd(), build.dist).padEnd(20)} list visible ${String(m("listVisible")).padStart(5)} ms   all rows ${String(m("allRows")).padStart(5)} ms   FCP ${String(m("fcp")).padStart(5)} ms   JS ${(m("transferredJs") / 1024).toFixed(0)} KiB`
      );
    }
  }
} finally {
  await browser.close();
  for (const server of servers) server.close();
}
