import { type Page } from "@playwright/test";
import { test, expect, waitForInPage } from "./fixtures";
import { getAppOrigin, getArticleFromDB, getContentServerUrl } from "./utils/remotestorage-helper";

/**
 * GHSA-cwwx-38cm-37px: any page could open Savr with `?bookmarklet=` and post
 * an article whose URL was `javascript:...`; "Visit original" then ran it in
 * Savr's origin. These tests replay that from a real cross-origin page (the
 * content server), the way a hostile site or a bookmarklet would.
 *
 * #150: even a page saving its own URL is only saved once the user confirms
 * it, so a page that opens Savr by itself can't fill the library.
 */

const slug = "dune-part-two";

type Win = Window & { savrDb?: { articles: { toArray(): Promise<{ url: string | null }[]> } } };

/**
 * From `page` (another origin), open Savr at `path`, wait until it can ingest,
 * then post each message in order.
 */
async function deliverFromPage(page: Page, path: string, messages: object[]): Promise<Page> {
  const [app] = await Promise.all([
    page.context().waitForEvent("page"),
    page.evaluate((url) => {
      const savr = window.open(url, "_blank")!;
      (window as { __savr?: Window }).__savr = savr;
    }, `${getAppOrigin()}${path}`),
  ]);
  // Payloads that arrive before the storage client exists are queued and the
  // last one wins, which would hide an accepted hostile payload behind the
  // legitimate one. Post once Savr can ingest, so the first accepted payload
  // is the one offered.
  await waitForInPage(app, () => Boolean((window as { remoteStorageClient?: unknown }).remoteStorageClient));
  await expect(app.locator('[role="dialog"]').first()).toBeVisible();
  await app.waitForTimeout(500);
  await page.evaluate((messages) => {
    const savr = (window as { __savr?: Window }).__savr!;
    for (const m of messages) savr.postMessage(m, "*");
  }, messages);
  return app;
}

/** A bookmarklet save (`savr-html`) of each payload, from `page`. */
function deliverHtml(page: Page, payloads: { url: string; html: string }[]): Promise<Page> {
  return deliverFromPage(
    page,
    "/?bookmarklet=x",
    payloads.map((p) => ({ action: "savr-html", ...p }))
  );
}

/** The `javascript:` URL of a bookmarklet link on the Preferences screen. */
async function bookmarkletHref(page: Page, linkText: string): Promise<string> {
  await page.goto("/prefs");
  const href = await page.getByText(linkText).getAttribute("href");
  expect(href).toMatch(/^javascript:/);
  return href!;
}

/** Run a bookmarklet on `page`, as clicking the bookmark would, and return the Savr tab it opens. */
async function runBookmarklet(page: Page, href: string): Promise<Page> {
  const [app] = await Promise.all([
    page.context().waitForEvent("page"),
    page.addScriptTag({ content: href.slice("javascript:".length) }),
  ]);
  return app;
}

/** Alerts `page` shows from now on (dismissed as they come). */
function collectAlerts(page: Page): string[] {
  const alerts: string[] = [];
  page.on("dialog", (dialog) => {
    alerts.push(dialog.message());
    void dialog.dismiss();
  });
  return alerts;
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
      const app = await deliverHtml(page, [
        { url: hostileUrl, html },
        { url: pageUrl, html },
      ]);

      const prompt = app.getByTestId("delivery-confirm");
      await expect(prompt).toContainText(new URL(pageUrl).host);
      await app.getByTestId("delivery-confirm-save").click();

      await expect
        .poll(async () => (await getArticleFromDB(app, slug))?.url ?? null, { timeout: 30000 })
        .not.toBeNull();
      expect(await articleUrls(app)).toEqual([pageUrl]);
    });
  }

  test("a page that opens Savr can't save itself until the user says so", async ({ page }) => {
    const pageUrl = `${getContentServerUrl()}/input/${slug}/`;
    await page.goto(pageUrl);
    const title = await page.title();
    const app = await deliverHtml(page, [{ url: pageUrl, html: await page.content() }]);

    const prompt = app.getByTestId("delivery-confirm");
    await expect(prompt).toContainText(title);
    await expect(prompt).toContainText(new URL(pageUrl).host);
    // Holding Enter (which a page could ask for) must not land on Save.
    await app.bringToFront();
    await expect(app.getByTestId("delivery-confirm-cancel")).toBeFocused();

    // Left alone, nothing is saved.
    await app.waitForTimeout(2000);
    expect(await articleUrls(app)).toEqual([]);

    // Cancel drops it, and the page posting again doesn't bring it back.
    await app.getByTestId("delivery-confirm-cancel").click();
    await expect(prompt).toBeHidden();
    await page.evaluate((url) => {
      const savr = (window as { __savr?: Window }).__savr!;
      savr.postMessage({ action: "savr-html", url, html: document.documentElement.outerHTML }, "*");
    }, pageUrl);
    await app.waitForTimeout(1500);
    await expect(prompt).toBeHidden();
    expect(await articleUrls(app)).toEqual([]);
  });

  test("a page that posts after the user closed the waiting dialog is still asked about, visibly", async ({
    page,
  }) => {
    const pageUrl = `${getContentServerUrl()}/input/${slug}/`;
    await page.goto(pageUrl);
    const app = await deliverHtml(page, []);
    await app.keyboard.press("Escape");
    await expect(app.locator('[role="dialog"]')).toBeHidden();

    await page.evaluate((url) => {
      const savr = (window as { __savr?: Window }).__savr!;
      savr.postMessage({ action: "savr-html", url, html: document.documentElement.outerHTML }, "*");
    }, pageUrl);

    await expect(app.getByTestId("delivery-confirm")).toBeVisible();
    await app.bringToFront();
    await expect(app.getByTestId("delivery-confirm-cancel")).toBeFocused();
    await app.keyboard.press("Enter");
    await expect(app.getByTestId("delivery-confirm")).toBeHidden();
    await app.waitForTimeout(1000);
    expect(await articleUrls(app)).toEqual([]);
  });

  test("the bookmarklet from Preferences still saves, with one click on Save", async ({ page }) => {
    const href = await bookmarkletHref(page, "savr save 🟣");
    const pageUrl = `${getContentServerUrl()}/input/${slug}/`;
    await page.goto(pageUrl);
    const alerts = collectAlerts(page);
    const app = await runBookmarklet(page, href);

    await app.getByTestId("delivery-confirm-save").click();
    await expect.poll(() => articleUrls(app), { timeout: 30000 }).toEqual([pageUrl]);

    // The page confirms the save once the Savr tab is closed.
    await app.close();
    await expect.poll(() => alerts).toEqual(["Article saved successfully!"]);
  });

  test("cancelling a bookmarklet save doesn't tell the page it was saved", async ({ page }) => {
    const href = await bookmarkletHref(page, "savr save 🟣");
    await page.goto(`${getContentServerUrl()}/input/${slug}/`);
    const alerts = collectAlerts(page);
    const app = await runBookmarklet(page, href);

    await app.getByTestId("delivery-confirm-cancel").click();
    await expect(app.getByTestId("delivery-confirm")).toBeHidden();
    await app.close();
    await page.waitForTimeout(1500);
    expect(alerts).toEqual([]);
  });

  test("the bookmarklet from Preferences saves a YouTube transcript, with one click on Save", async ({
    page,
  }) => {
    const href = await bookmarkletHref(page, "savr save 🟣");
    // A watch page stand-in: the transcript DOM the extractor reads, served at
    // a YouTube watch URL (the bookmarklet only extracts there).
    const pageUrl = "https://www.youtube.com/watch?v=fixture0001";
    await page.route("https://www.youtube.com/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html><body>
        <h1 class="ytd-watch-metadata">Fixture Video Title</h1>
        <ytd-channel-name><div id="text"><a>Fixture Channel</a></div></ytd-channel-name>
        <transcript-segment-view-model>
          <div class="ytwTranscriptSegmentViewModelTimestamp">0:05</div>
          <span class="ytAttributedStringHost">Hello from the transcript</span>
        </transcript-segment-view-model></body></html>`,
      })
    );
    await page.goto(pageUrl);
    const alerts = collectAlerts(page);
    const app = await runBookmarklet(page, href);

    const prompt = app.getByTestId("delivery-confirm");
    await expect(prompt).toContainText("Fixture Video Title");
    await expect(prompt).toContainText(new URL(pageUrl).host);
    await app.getByTestId("delivery-confirm-save").click();

    await expect.poll(() => articleUrls(app), { timeout: 30000 }).toEqual([pageUrl]);
    const saved = await app.evaluate(async () => {
      const [article] = (await (window as Win).savrDb!.articles.toArray()) as { title?: string; author?: string }[];
      return { title: article.title, author: article.author };
    });
    expect(saved).toEqual({ title: "Fixture Video Title", author: "Fixture Channel" });

    // Like a page save, the transcript save is confirmed once the Savr tab closes.
    await app.close();
    await expect.poll(() => alerts).toEqual(["Article saved successfully!"]);
  });

  test("a raw save from another site (the YouTube bookmarklet) also asks first", async ({ page }) => {
    const pageUrl = `${getContentServerUrl()}/input/${slug}/`;
    await page.goto(pageUrl);
    const app = await deliverFromPage(page, "/?rawIngest=1", [
      {
        action: "savr-raw",
        url: pageUrl,
        title: "Transcript of a video",
        content: "# Transcript\n\nHello there, this is the transcript.",
        contentType: "text/markdown",
      },
    ]);

    const prompt = app.getByTestId("delivery-confirm");
    await expect(prompt).toContainText("Transcript of a video");
    await app.waitForTimeout(1000);
    expect(await articleUrls(app)).toEqual([]);

    await app.getByTestId("delivery-confirm-save").click();
    await expect.poll(() => articleUrls(app), { timeout: 30000 }).toEqual([pageUrl]);
  });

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
