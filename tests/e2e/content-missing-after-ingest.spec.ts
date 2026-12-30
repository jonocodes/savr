import type { Page } from "@playwright/test";
import { test, expect, watchCspViolations } from "./fixtures";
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

// A device that learns of an article through sync gets its article.json, and
// so its list row, before RemoteStorage has downloaded the content file and
// thumbnail. The row must not stay flagged "(content missing)", or keep the
// placeholder thumbnail, once they arrive.

const SETTLE_MS = 3000;
const CONTENT_MISSING = "(content missing)";

const PLACEHOLDER_THUMBNAIL = "/static/article_bw.webp";

const ARTICLES = [
  { dir: "test-article-with-image", title: "Test Article with Image" },
  { dir: "test-article-secondary", title: "Secondary Test Article" },
];

async function resetApp(page: Page): Promise<void> {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await page.evaluate(async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const db = (window as any).savrDb;
    if (db) await db.delete();
    localStorage.clear();
    sessionStorage.clear();
  });
  await page.reload();
  await page.waitForLoadState("networkidle");
}

async function ingestViaDialog(page: Page, url: string): Promise<void> {
  await page
    .locator('button:has-text("Add Article"), button[aria-label*="add" i], button:has(.MuiSvgIcon-root)')
    .first()
    .click();
  const dialog = page.locator('.MuiDialog-root, [role="dialog"]').first();
  await expect(dialog).toBeVisible({ timeout: 5000 });
  await dialog.locator('input[type="url"], input[placeholder*="url"], .MuiTextField-root input').first().fill(url);
  await dialog.locator('button:has-text("Save")').first().click();
}

/** The row's caption once it has settled, with no reload in between. */
async function settledCaption(page: Page, title: string): Promise<string> {
  const row = page.locator("li", { hasText: title }).first();
  await expect(row).toBeVisible({ timeout: 60000 });
  await page.waitForTimeout(SETTLE_MS);
  return (await row.locator(".MuiTypography-caption").first().textContent()) ?? "";
}

function thumbnail(page: Page, title: string) {
  return page.locator("li", { hasText: title }).first().locator("img").first();
}

test.describe("Article synced from another device", () => {
  test.setTimeout(240000);

  test.beforeEach(async () => {
    await emptyWorkerStorage(getWorkerToken(testEnv.RS_TOKENS));
  });

  test("is not left showing '(content missing)'", async ({ browser }) => {
    const savingContext = await browser.newContext();
    const viewingContext = await browser.newContext();
    const violations = [savingContext, viewingContext].map(watchCspViolations);
    try {
      const saving = await savingContext.newPage();
      const viewing = await viewingContext.newPage();
      for (const page of [saving, viewing]) {
        await resetApp(page);
        await connectToRemoteStorage(page, getWorkerStorageAddress(), getWorkerToken(testEnv.RS_TOKENS));
        await waitForRemoteStorageSync(page);
      }
      await viewing.evaluate(() =>
        (window as unknown as { remoteStorage: { setSyncInterval(ms: number): void } }).remoteStorage.setSyncInterval(3000)
      );

      for (const { dir, title } of ARTICLES) {
        await ingestViaDialog(saving, `${getContentServerUrl()}/input/${dir}/`);
        expect.soft(await settledCaption(saving, title), `saving device: ${title}`).not.toBe(CONTENT_MISSING);
        expect.soft(await settledCaption(viewing, title), `viewing device: ${title}`).not.toBe(CONTENT_MISSING);
        const savedThumbnail = await thumbnail(saving, title).getAttribute("src");
        await expect
          .soft(thumbnail(viewing, title), `viewing device thumbnail: ${title}`)
          .toHaveAttribute("src", savedThumbnail ?? "", { timeout: 30000 });
      }
      await expect(thumbnail(saving, ARTICLES[0].title), "the image article should have a real thumbnail").not.toHaveAttribute(
        "src",
        PLACEHOLDER_THUMBNAIL
      );
    } finally {
      await savingContext.close();
      await viewingContext.close();
    }
    expect(violations.flat(), "pages logged Content-Security-Policy violations").toEqual([]);
  });
});
