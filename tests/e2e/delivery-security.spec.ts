import { type Page } from "@playwright/test";
import { test, expect, waitForInPage } from "./fixtures";
import { getAppOrigin, getArticleFromDB, getContentServerUrl } from "./utils/remotestorage-helper";

/**
 * GHSA-cwwx-38cm-37px: any page could open Savr with `?bookmarklet=` and post
 * an article whose URL was `javascript:...`; "Visit original" then ran it in
 * Savr's origin. These tests replay that from a real cross-origin page (the
 * content server), the way a hostile site or a bookmarklet would.
 */

const slug = "dune-part-two";

type Win = Window & { savrDb?: { articles: { toArray(): Promise<{ url: string | null }[]> } } };

/**
 * From `page` (another origin), open Savr for a bookmarklet save, wait until
 * it can ingest, then post each payload in order.
 */
async function deliverFromPage(page: Page, payloads: { url: string; html: string }[]): Promise<Page> {
  const [app] = await Promise.all([
    page.context().waitForEvent("page"),
    page.evaluate((appOrigin) => {
      const savr = window.open(`${appOrigin}/?bookmarklet=x`, "_blank")!;
      (window as { __savr?: Window }).__savr = savr;
    }, getAppOrigin()),
  ]);
  // Payloads that arrive before the storage client exists are queued and the
  // last one wins, which would hide an accepted hostile payload behind the
  // legitimate one. Post once Savr can ingest, so the first accepted payload
  // is the one saved.
  await waitForInPage(app, () => Boolean((window as { remoteStorageClient?: unknown }).remoteStorageClient));
  await expect(app.locator('[role="dialog"]').first()).toBeVisible();
  await app.waitForTimeout(500);
  await page.evaluate((payloads) => {
    const savr = (window as { __savr?: Window }).__savr!;
    for (const p of payloads) savr.postMessage({ action: "savr-html", ...p }, "*");
  }, payloads);
  return app;
}

async function articleUrls(app: Page): Promise<(string | null)[]> {
  return app.evaluate(async () => {
    const articles = (await (window as Win).savrDb?.articles.toArray()) ?? [];
    return articles.map((a) => a.url);
  });
}

test.describe("Delivered pages (GHSA-cwwx-38cm-37px)", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
    await waitForInPage(page, () => Boolean((window as Win).savrDb));
    await page.evaluate(async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (window as any).savrDb.delete();
      localStorage.clear();
    });
    // Deleting closes the database; reload so the app opens a fresh one.
    await page.reload();
    await waitForInPage(page, () => Boolean((window as Win).savrDb));
  });

  for (const [label, hostileUrl] of [
    ["a script URL", "javascript:alert(document.domain)"],
    ["another site's URL", "https://news.example/forged-story"],
  ]) {
    test(`a page can save itself, but not under ${label}`, async ({ page }) => {
      const pageUrl = `${getContentServerUrl()}/input/${slug}/`;
      await page.goto(pageUrl);
      const html = await page.content();

      // The hostile payload goes first: if it were accepted, it would be
      // ingested and the page's own save (arriving mid-ingest) dropped.
      const app = await deliverFromPage(page, [
        { url: hostileUrl, html },
        { url: pageUrl, html },
      ]);

      await expect
        .poll(async () => (await getArticleFromDB(app, slug))?.url ?? null, { timeout: 30000 })
        .not.toBeNull();
      expect(await articleUrls(app)).toEqual([pageUrl]);
    });
  }

  test("Visit original never opens a script URL, even one synced from an unpatched device", async ({
    page,
  }) => {
    await page.evaluate(async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (window as any).savrDb.articles.put({
        slug: "planted",
        title: "Planted",
        // What the reporter showed: script in Savr's origin reaching localStorage.
        url: "javascript:localStorage.setItem('pwned',document.domain);void 0",
        state: "unread",
        ingestDate: new Date().toISOString(),
        mimeType: "text/html",
        progress: 0,
      });
    });

    await page.goto("/article/planted");
    await page.getByTestId("article-page-menu-button").click();
    const visit = page.getByTestId("article-page-menu-visit-original");
    await expect(visit).toHaveAttribute("aria-disabled", "true");

    let opened = false;
    page.context().on("page", () => (opened = true));
    await visit.click({ force: true });
    await page.waitForTimeout(1000);

    expect(opened).toBe(false);
    expect(await page.evaluate(() => localStorage.getItem("pwned"))).toBeNull();
  });

  test("Visit original opens a web URL in a tab that cannot reach back into Savr", async ({ page }) => {
    const original = `${getContentServerUrl()}/input/${slug}/`;
    await page.evaluate(async (url) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (window as any).savrDb.articles.put({
        slug: "web",
        title: "Web",
        url,
        state: "unread",
        ingestDate: new Date().toISOString(),
        mimeType: "text/html",
        progress: 0,
      });
    }, original);

    await page.goto("/article/web");
    await page.getByTestId("article-page-menu-button").click();
    const [tab] = await Promise.all([
      page.context().waitForEvent("page"),
      page.getByTestId("article-page-menu-visit-original").click(),
    ]);

    await tab.waitForLoadState();
    expect(tab.url()).toBe(original);
    expect(await tab.evaluate(() => window.opener)).toBeNull();
  });
});
