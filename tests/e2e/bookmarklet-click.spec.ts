import { type Page } from "@playwright/test";
import { test, expect, waitForInPage } from "./fixtures";
import { getContentServerUrl } from "./utils/remotestorage-helper";

/**
 * The one Savr bookmarklet from Preferences, run the way a browser runs a
 * `javascript:` bookmark: on an ordinary page it delivers the page HTML
 * (`savr-html`); on a YouTube watch page it delivers the transcript as raw
 * content (`savr-raw`), and falls back to the page HTML when there is none.
 */

type SavedArticle = { url: string | null; ingestSource?: string; title?: string };
type Win = Window & { savrDb?: { articles: { toArray(): Promise<SavedArticle[]> } } };

const YOUTUBE_URL = "https://www.youtube.com/watch?v=fixture0001";

const articleParagraphs = Array.from(
  { length: 8 },
  (_, i) =>
    `<p>Paragraph ${i + 1} of a page about bookmarklets. It has enough prose for Readability to treat it as the article body rather than boilerplate, so the fallback save has something to keep.</p>`
).join("\n");

function youtubeFixture(withTranscript: boolean): string {
  const transcript = withTranscript
    ? `<transcript-segment-view-model>
         <div class="ytwTranscriptSegmentViewModelTimestamp">0:05</div>
         <span class="ytAttributedStringHost">Hello from the transcript</span>
       </transcript-segment-view-model>
       <transcript-segment-view-model>
         <div class="ytwTranscriptSegmentViewModelTimestamp">0:12</div>
         <span class="ytAttributedStringHost">Second transcript line</span>
       </transcript-segment-view-model>`
    : "";
  return `<!doctype html><html><head><title>Fixture Video - YouTube</title></head><body>
    <h1 class="ytd-watch-metadata">Fixture Video</h1>
    <ytd-channel-name><div id="text"><a>Fixture Channel</a></div></ytd-channel-name>
    <article><h2>Fixture Video</h2>${articleParagraphs}</article>
    ${transcript}
  </body></html>`;
}

/** The bookmarklet's source, as the browser would run it from the bookmark. */
async function bookmarkletCode(page: Page): Promise<string> {
  await page.goto("/prefs");
  const link = page.getByTestId("savr-bookmarklet");
  await expect(link).toHaveAttribute("href", /^javascript:/);
  const href = (await link.getAttribute("href"))!;
  // Browsers percent-decode a javascript: URL before running it.
  return decodeURIComponent(href.slice("javascript:".length));
}

/** Run the bookmarklet on `page` and return the Savr tab it opens, with the save confirmed (#150). */
async function runBookmarklet(page: Page, code: string): Promise<Page> {
  const [app] = await Promise.all([
    page.context().waitForEvent("page"),
    page.evaluate((source) => {
      (0, eval)(source);
    }, code),
  ]);
  await app.getByTestId("delivery-confirm-save").click();
  return app;
}

async function savedArticles(app: Page): Promise<SavedArticle[]> {
  return app.evaluate(async () => (await (window as Win).savrDb?.articles.toArray()) ?? []);
}

async function savedArticle(app: Page, url: string): Promise<SavedArticle | null> {
  await expect
    .poll(async () => (await savedArticles(app)).find((a) => a.url === url) ?? null, {
      timeout: 30000,
    })
    .not.toBeNull();
  return (await savedArticles(app)).find((a) => a.url === url)!;
}

test.describe("Savr bookmarklet", () => {
  let code: string;

  test.beforeEach(async ({ page }) => {
    await page.goto("/");
    await waitForInPage(page, () => Boolean((window as Win).savrDb));
    await page.evaluate(async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (window as any).savrDb.delete();
      localStorage.clear();
    });
    await page.reload();
    await waitForInPage(page, () => Boolean((window as Win).savrDb));
    code = await bookmarkletCode(page);
  });

  test("is listed once, below the browser extension", async ({ page }) => {
    await page.goto("/prefs");
    await expect(page.getByTestId("savr-bookmarklet")).toHaveCount(1);
    await expect(page.getByText("savr yt transcript")).toHaveCount(0);
    const order = await page.evaluate(() => {
      const ext = document.getElementById("browser-extension");
      const bm = document.getElementById("bookmarklet");
      return ext && bm ? ext.compareDocumentPosition(bm) & Node.DOCUMENT_POSITION_FOLLOWING : -1;
    });
    expect(order).toBeTruthy();
    await expect(page.getByText(/needs a CORS proxy/i)).toBeVisible();
  });

  test("saves an ordinary page's HTML", async ({ page }) => {
    const pageUrl = `${getContentServerUrl()}/input/dune-part-two/`;
    await page.goto(pageUrl);
    const app = await runBookmarklet(page, code);
    await app.waitForURL((u) => u.searchParams.get("bookmarklet") === pageUrl);
    expect((await savedArticle(app, pageUrl))?.ingestSource).toBe("bookmarklet");
  });

  test("saves a YouTube video's transcript", async ({ page }) => {
    await page.route("https://www.youtube.com/**", (route) =>
      route.fulfill({ contentType: "text/html", body: youtubeFixture(true) })
    );
    await page.goto(YOUTUBE_URL);
    const app = await runBookmarklet(page, code);
    await app.waitForURL((u) => u.searchParams.get("rawIngest") === "1");
    const article = await savedArticle(app, YOUTUBE_URL);
    expect(article?.ingestSource).toBe("raw");
    expect(article?.title).toBe("Fixture Video");
  });

  test("falls back to the page HTML on a YouTube video without a transcript", async ({ page }) => {
    await page.route("https://www.youtube.com/**", (route) =>
      route.fulfill({ contentType: "text/html", body: youtubeFixture(false) })
    );
    await page.goto(YOUTUBE_URL);
    const app = await runBookmarklet(page, code);
    await app.waitForURL((u) => u.searchParams.get("bookmarklet") === YOUTUBE_URL);
    expect((await savedArticle(app, YOUTUBE_URL))?.ingestSource).toBe("bookmarklet");
  });
});
