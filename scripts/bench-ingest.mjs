#!/usr/bin/env node
// Save benchmark: how long a built Savr takes from pressing Save on a URL to
// the article being in the list (and the add dialog closed), then to open the
// saved article in the reader.
//
//   npm run build && node scripts/bench-ingest.mjs [--images 12] [--latency 400] [--runs 5] [--dist dist[,other-dist]]
//
// Serves the built app plus a fixture article with N images, and stands in
// for the CORS proxy: requests to the app's default proxy are answered from
// the fixture server after `latency` ms (a proxy round trip plus the origin's
// response). Builds given as a comma-separated --dist are interleaved run by
// run. No remoteStorage connection; 4x CPU slowdown. Reports medians in ms.
//
// PROFILE=save or PROFILE=open prints a CPU profile of that step.
//
// Run inside flox (Playwright's Chromium); in a paseo worktree unset
// LD_LIBRARY_PATH first (see docs/DEVELOPMENT.md).
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => {
    if (a.startsWith("--")) acc.push([a.slice(2), all[i + 1]]);
    return acc;
  }, [])
);
const IMAGES = Number(args.images ?? 12);
const LATENCY_MS = Number(args.latency ?? 400);
const RUNS = Number(args.runs ?? 5);
const CPU_SLOWDOWN = Number(args.cpu ?? 4);
const DISTS = (args.dist ?? "dist").split(",").map((d) => path.resolve(d));

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const IMAGE_BYTES = fs.readFileSync(path.join(root, "test_data/input/sample-image/header-transparent.png"));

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

const paragraph =
  "The committee met again on Tuesday to weigh the proposal, which would change how the " +
  "city funds its libraries over the next decade. Supporters argued that the plan was overdue; " +
  "critics said it moved too fast and left smaller branches exposed. ";

function fixtureHtml() {
  const parts = [];
  for (let i = 0; i < IMAGES; i++) {
    parts.push(`<p>${paragraph.repeat(4)}</p>`);
    parts.push(`<figure><img src="/fixture/img-${i}.png" alt="Figure ${i}"><figcaption>Figure ${i}</figcaption></figure>`);
  }
  parts.push(`<p>${paragraph.repeat(6)}</p>`);
  return `<!doctype html><html><head><title>Library funding plan advances</title>
<meta name="author" content="Bench Reporter"></head><body><article><h1>Library funding plan advances</h1>
${parts.join("\n")}</article></body></html>`;
}

function serve(dir) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    if (url.pathname === "/fixture/article.html") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(fixtureHtml());
      return;
    }
    if (url.pathname.startsWith("/fixture/img-")) {
      res.writeHead(200, { "content-type": "image/png" });
      res.end(IMAGE_BYTES);
      return;
    }
    let file = path.join(dir, decodeURIComponent(url.pathname));
    if (!file.startsWith(dir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      file = path.join(dir, "index.html");
    }
    res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function measure(browser, origin) {
  const context = await browser.newContext({ serviceWorkers: "block", locale: "en-US" });
  // The default CORS proxy (a workers.dev URL taking ?url=): answer from the
  // fixture server after the simulated round trip, with CORS headers.
  await context.route(/^https:\/\/[^/]*workers\.dev\//, async (route) => {
    const target = new URL(route.request().url()).searchParams.get("url");
    if (!target) {
      await route.fulfill({ status: 400, headers: { "access-control-allow-origin": "*" }, body: "" });
      return;
    }
    await sleep(LATENCY_MS);
    const upstream = await fetch(target);
    await route.fulfill({
      status: upstream.status,
      headers: {
        "content-type": upstream.headers.get("content-type") ?? "application/octet-stream",
        "access-control-allow-origin": "*",
      },
      body: Buffer.from(await upstream.arrayBuffer()),
    });
  });
  await context.route(/^https?:\/\/(?!127\.0\.0\.1)(?![^/]*workers\.dev\/)/, (route) => route.abort());

  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU_SLOWDOWN });
  await page.goto(origin + "/");
  await page.getByRole("button", { name: "Add article" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.locator("input").first().fill(`${origin}/fixture/article.html`);
  const save = dialog.getByRole("button", { name: "Save" });

  const startProfile = async () => {
    await cdp.send("Profiler.enable");
    await cdp.send("Profiler.setSamplingInterval", { interval: 200 });
    await cdp.send("Profiler.start");
  };
  if (process.env.PROFILE === "save") await startProfile();
  const t0 = Date.now();
  await save.click();
  await page.locator('[data-testid="article-menu-button"]').first().waitFor({ timeout: 180_000 });
  const inList = Date.now() - t0;
  await dialog.waitFor({ state: "hidden", timeout: 180_000 });
  const dialogClosed = Date.now() - t0;

  // Open it: click the row until the article's last paragraph is on screen
  // (the body has every image inlined, so this exercises the reader on a
  // heavy document).
  const t1 = Date.now();
  if (process.env.PROFILE === "save") await printProfile(cdp);
  if (process.env.PROFILE === "open") await startProfile();
  await page.getByText("Library funding plan advances").first().click();
  await page.locator("figcaption", { hasText: `Figure ${IMAGES - 1}` }).waitFor({ timeout: 60_000 });
  const opened = Date.now() - t1;
  if (process.env.PROFILE === "open") await printProfile(cdp);
  await context.close();
  return { inList, dialogClosed, opened };
}

/** Stop the CDP profiler and print the top functions by self and total time (PROFILE=save|open). */
async function printProfile(cdp) {
  const { profile } = await cdp.send("Profiler.stop");
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const parent = new Map();
  for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  const self = new Map();
  const total = new Map();
  profile.samples.forEach((id, i) => {
    const dt = (profile.timeDeltas[i] ?? 0) / 1000;
    const key = (n) => `${n.callFrame.functionName || "(anon)"} ${n.callFrame.url.split("/").pop()}:${n.callFrame.lineNumber}:${n.callFrame.columnNumber}`;
    const n = byId.get(id);
    self.set(key(n), (self.get(key(n)) ?? 0) + dt);
    const seen = new Set();
    for (let cur = id; cur !== undefined; cur = parent.get(cur)) {
      const k = key(byId.get(cur));
      if (seen.has(k)) continue;
      seen.add(k);
      total.set(k, (total.get(k) ?? 0) + dt);
    }
  });
  const top = (m) => [...m].sort((a, b) => b[1] - a[1]).slice(0, 22).map(([k, v]) => `${v.toFixed(0).padStart(6)} ${k}`).join("\n");
  console.log("--- self ms\n" + top(self) + "\n--- total ms\n" + top(total));
}

const browser = await chromium.launch({ args: ["--no-sandbox", "--disable-gpu"] });
const servers = [];
try {
  const builds = [];
  for (const dist of DISTS) {
    const server = await serve(dist);
    servers.push(server);
    builds.push({ dist, origin: `http://127.0.0.1:${server.address().port}` });
  }
  console.log(`images=${IMAGES} latency=${LATENCY_MS}ms cpu=${CPU_SLOWDOWN}x runs=${RUNS} (medians; builds interleaved)`);
  const results = builds.map(() => []);
  for (let i = 0; i < RUNS; i++) {
    for (const [b, build] of builds.entries()) results[b].push(await measure(browser, build.origin));
  }
  for (const [b, build] of builds.entries()) {
    const m = (k) => Math.round(median(results[b].map((r) => r[k])));
    console.log(
      `${path.relative(process.cwd(), build.dist).padEnd(24)} in list ${String(m("inList")).padStart(6)} ms   dialog closed ${String(m("dialogClosed")).padStart(6)} ms   article opened ${String(m("opened")).padStart(5)} ms`
    );
  }
} finally {
  await browser.close();
  for (const server of servers) server.close();
}
