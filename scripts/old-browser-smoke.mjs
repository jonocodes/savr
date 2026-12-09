// Smoke-test a built Savr (dist/) in an old WebKit, to check the README's
// "Browser support" promise. Runs in CI (.github/workflows/old-browsers.yml)
// inside Playwright's Docker images, which ship the old WebKit builds.
//
// usage: node scripts/old-browser-smoke.mjs <playwright-core dir> <webkit executable | ""> <dist dir> <out dir>
//
// Fails (exit 1) if a step fails or the page throws an uncaught error.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const [pwCore, exe, root, outDir] = process.argv.slice(2);
const { webkit } = await import(path.join(pwCore, "index.mjs"));
fs.mkdirSync(outDir, { recursive: true });

const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json" };
const server = http
  .createServer((req, res) => {
    let f = path.join(root, decodeURIComponent(new URL(req.url, "http://x").pathname));
    if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(root, "index.html");
    res.writeHead(200, { "content-type": types[path.extname(f)] || "application/octet-stream" });
    fs.createReadStream(f).pipe(res);
  })
  .listen(6301);
const base = "http://localhost:6301";

const now = new Date().toISOString();
const articles = [1, 2, 3].map((i) => ({ slug: `sample-${i}`, title: `Sample article number ${i}`, url: `https://example.com/${i}`, state: "unread", publication: "Example Times", author: "A. Writer", publishedDate: now, ingestDate: now, ingestPlatform: "web", ingestSource: "url", mimeType: "text/html", wordCount: 1200 * i, progress: 0, favorite: i === 1 }));

const browser = await webkit.launch(exe ? { executablePath: exe } : {});
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
const page = await ctx.newPage();
const problems = [];
page.on("pageerror", (e) => problems.push(`PAGEERROR ${page.url()}: ${e.message}`));
page.on("requestfailed", (r) => problems.push(`requestfailed ${r.url()}: ${r.failure()?.errorText}`));
page.on("console", (m) => {
  if (m.type() === "error") problems.push(`console.error ${page.url()}: ${m.text().slice(0, 200)}`);
});

const results = [];
page.setDefaultTimeout(15000);
// A wedged browser must not hang CI: report what we have and fail.
const watchdog = setTimeout(() => {
  console.log("WATCHDOG: gave up after 5 minutes");
  console.log("problems:\n  " + [...new Set(problems)].join("\n  "));
  process.exit(1);
}, 5 * 60 * 1000);
async function step(name, fn) {
  try {
    await fn();
    // Let lazy chunks (e.g. the remoteStorage widget) finish loading before
    // moving on, so a navigation can't cancel them mid-import.
    await page.waitForLoadState("networkidle");
    results.push(`ok    ${name}`);
  } catch (e) {
    results.push(`FAIL  ${name}: ${e.message.split("\n")[0]}`);
  }
  console.log(results[results.length - 1]);
  await page.screenshot({ path: `${outDir}/${name}.png` }).catch(() => {});
}

console.log("WebKit:", browser.version(), "|", await page.evaluate(() => navigator.userAgent));

await step("load-list", async () => {
  await page.goto(base + "/");
  await page.waitForTimeout(2000);
  await page.evaluate(
    (arts) =>
      new Promise((ok, bad) => {
        const r = indexedDB.open("savrDb");
        r.onsuccess = () => {
          const tx = r.result.transaction("articles", "readwrite");
          arts.forEach((a) => tx.objectStore("articles").put(a));
          tx.oncomplete = () => ok();
          tx.onerror = () => bad(tx.error);
        };
        r.onerror = () => bad(r.error);
      }),
    articles
  );
  await page.reload();
  await page.locator("text=Sample article number 1").first().waitFor({ timeout: 10000 });
});
await step("list-item-menu", async () => {
  await page.locator("[data-testid=article-menu-button]").first().click();
  await page.locator("[role=menuitem]").first().waitFor({ timeout: 5000 });
  await page.keyboard.press("Escape");
});
await step("prefs", async () => {
  await page.goto(base + "/prefs");
  await page.locator("text=Bookmarklet").first().waitFor({ timeout: 10000 });
});
await step("submit", async () => {
  await page.goto(base + "/submit");
  await page.waitForTimeout(1500);
});
await step("diagnostics", async () => {
  await page.goto(base + "/diagnostics");
  await page.waitForTimeout(1500);
});
await step("article-menu", async () => {
  await page.goto(base + "/article/sample-1");
  await page.locator("[data-testid=article-page-menu-button]").click({ timeout: 10000 });
  await page.locator("[role=menuitem]").first().waitFor({ timeout: 5000 });
  await page.keyboard.press("Escape");
});

const feats = await page.evaluate(() => ({
  abortSignalTimeout: typeof AbortSignal.timeout,
  colorMix: CSS.supports("color", "color-mix(in srgb, red, blue)"),
  containerQueries: CSS.supports("container-type", "inline-size"),
  hasSelector: CSS.supports("selector(:has(a))"),
}));
console.log("features:", JSON.stringify(feats));
console.log(problems.length ? "problems:\n  " + [...new Set(problems)].join("\n  ") : "problems: none");
clearTimeout(watchdog);
await browser.close();
server.close();
const failed = results.some((r) => r.startsWith("FAIL")) || problems.some((p) => p.startsWith("PAGEERROR"));
process.exitCode = failed ? 1 : 0;
