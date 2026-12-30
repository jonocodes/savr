import type { BrowserContext, Page } from "@playwright/test";
import { test, expect, watchCspViolations, waitForInPage } from "./fixtures";
import {
  connectToRemoteStorage,
  waitForRemoteStorageSync,
  getWorkerStorageAddress,
  getContentServerUrl,
  getWorkerToken,
  emptyWorkerStorage,
} from "./utils/remotestorage-helper";
import { loadTestEnv } from "./utils/test-helpers";

const testEnv = loadTestEnv();

// Saving from the browser extension opens Savr in a new tab and posts the page
// there. The new row must not be left showing "(content missing)" in that tab,
// nor in a Savr list tab that was already open (they share one local store).

const SETTLE_MS = 3000;
const CONTENT_MISSING = "(content missing)";
const ARTICLE = { dir: "test-article-for-local-ingestion", title: "Test Article for Local Ingestion" };

type SavrWindow = { savrDb?: { delete(): Promise<void> }; remoteStorage?: { remote?: { connected?: boolean } } };

async function resetAndConnect(page: Page): Promise<void> {
  await page.goto("/");
  await waitForInPage(page, () => Boolean((window as unknown as SavrWindow).savrDb));
  await page.evaluate(async () => {
    await (window as unknown as SavrWindow).savrDb!.delete();
    localStorage.clear();
    sessionStorage.clear();
  });
  await page.reload();
  await connectToRemoteStorage(page, getWorkerStorageAddress(), getWorkerToken(testEnv.RS_TOKENS));
  await waitForRemoteStorageSync(page);
}

/** What the extension does: open `/?bookmarklet=` in a new tab, then its bridge posts on that tab's own window. */
async function saveAsExtension(context: BrowserContext, url: string): Promise<Page> {
  const html = await (await context.request.get(url)).text();
  const app = await context.newPage();
  await app.addInitScript(() => {
    window.addEventListener("message", (event) => {
      if (event.source === window && event.data?.action === "savr-ready") {
        (window as unknown as { savrReady?: boolean }).savrReady = true;
      }
    });
  });
  await app.goto(`/?bookmarklet=${encodeURIComponent(url)}`);
  await waitForInPage(app, () => Boolean((window as unknown as { savrReady?: boolean }).savrReady), { timeout: 15000 });
  await app.evaluate(
    ({ html, url }) =>
      window.postMessage({ action: "savr-html", html, url, source: "extension", protocol: 1 }, window.location.origin),
    { html, url }
  );
  return app;
}

/** The row's caption once it has settled, with no reload in between. */
async function settledCaption(page: Page, title: string): Promise<string> {
  const row = page.locator("li", { hasText: title }).first();
  await expect(row).toBeVisible({ timeout: 60000 });
  await page.waitForTimeout(SETTLE_MS);
  return (await row.locator(".MuiTypography-caption").first().textContent()) ?? "";
}

test.describe("Article saved from the extension into a new tab", () => {
  test.setTimeout(180000);

  test.beforeEach(async () => {
    await emptyWorkerStorage(getWorkerToken(testEnv.RS_TOKENS));
  });

  test("is not left showing '(content missing)' in either Savr tab", async ({ browser }) => {
    const context = await browser.newContext();
    const violations = watchCspViolations(context);
    try {
      const listTab = await context.newPage();
      await resetAndConnect(listTab);

      const newTab = await saveAsExtension(context, `${getContentServerUrl()}/input/${ARTICLE.dir}/`);

      expect.soft(await settledCaption(newTab, ARTICLE.title), "new tab").not.toBe(CONTENT_MISSING);
      expect.soft(await settledCaption(listTab, ARTICLE.title), "existing tab").not.toBe(CONTENT_MISSING);
    } finally {
      await context.close();
    }
    expect(violations, "pages logged Content-Security-Policy violations").toEqual([]);
  });
});
