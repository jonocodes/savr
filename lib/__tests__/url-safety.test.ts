/**
 * An article's `url` arrives from outside (a bookmarklet, the browser
 * extension, a typed field) and is later opened ("Visit original") and linked
 * (the reader header). Only web URLs may be stored or linked: a `javascript:`
 * URL opened from the app runs in the app's origin (GHSA-cwwx-38cm-37px).
 */

import { ingestHtml, ingestRaw, ingestUrl } from "../src/ingestion";
import { generateInfoForArticle, isHttpUrl, safeArticleUrl } from "../src/lib";
import { Article } from "../src/models";
import { fetchWithTimeout } from "~/utils/article/tools";

const { JSDOM } = require("jsdom");
(global as unknown as { DOMParser: unknown }).DOMParser = new JSDOM().window.DOMParser;

jest.mock("~/utils/sync/storage", () => ({
  saveResource: jest.fn().mockResolvedValue("mocked-path"),
}));

jest.mock("~/utils/article/tools", () => {
  class FetchError extends Error {
    requestUrl = "";
  }
  return {
    fetchWithTimeout: jest.fn(),
    imageToDataUrl: jest.fn().mockResolvedValue("data:image/png;base64,test"),
    FetchError,
  };
});

const SCRIPT_URLS = [
  "javascript:alert(document.domain)",
  "JavaScript:alert(1)",
  " javascript:alert(1)",
  "data:text/html,<script>alert(1)</script>",
  "vbscript:msgbox(1)",
];

function storedArticle(storeFile: jest.Mock): Article {
  const call = storeFile.mock.calls.find((c) => c[1].endsWith("/article.json"));
  return JSON.parse(call![2]);
}

describe("isHttpUrl", () => {
  it("accepts http and https URLs", () => {
    expect(isHttpUrl("https://example.com/a")).toBe(true);
    expect(isHttpUrl("http://example.com")).toBe(true);
  });

  it.each(SCRIPT_URLS)("rejects %s", (url) => {
    expect(isHttpUrl(url)).toBe(false);
  });

  it("rejects non-strings, relative and schemeless values", () => {
    expect(isHttpUrl(null)).toBe(false);
    expect(isHttpUrl(undefined)).toBe(false);
    expect(isHttpUrl(42)).toBe(false);
    expect(isHttpUrl("/article/foo")).toBe(false);
    expect(isHttpUrl("example.com/a")).toBe(false);
  });
});

describe("safeArticleUrl", () => {
  it("keeps web URLs, trimmed", () => {
    expect(safeArticleUrl("  https://example.com/a  ")).toBe("https://example.com/a");
  });

  it("keeps the file:// labels uploads use", () => {
    expect(safeArticleUrl("file://report.pdf")).toBe("file://report.pdf");
  });

  it.each(SCRIPT_URLS)("drops %s", (url) => {
    expect(safeArticleUrl(url)).toBeNull();
  });

  it("maps blank and missing values to null", () => {
    expect(safeArticleUrl("")).toBeNull();
    expect(safeArticleUrl("   ")).toBeNull();
    expect(safeArticleUrl(null)).toBeNull();
    expect(safeArticleUrl(undefined)).toBeNull();
  });
});

describe("generateInfoForArticle link", () => {
  const article = (url: string) => ({ slug: "s", title: "T", url, state: "unread" }) as Article;

  it("does not let a quote in the URL break out of the href attribute", () => {
    const html = generateInfoForArticle(article('https://example.com/a"onmouseover="alert(1)'));
    const anchor = new JSDOM(html).window.document.querySelector("a");

    expect(anchor.getAttributeNames()).toEqual(["href"]);
    expect(anchor.getAttribute("href")).toBe("https://example.com/a%22onmouseover=%22alert(1)");
  });

  it("does not link a script URL", () => {
    expect(generateInfoForArticle(article("javascript://example.com/%0aalert(1)"))).not.toContain("<a");
  });
});

describe("ingest stores only web URLs", () => {
  beforeEach(() => {
    (globalThis as { localStorage?: Storage }).localStorage = {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    } as unknown as Storage;
  });

  afterEach(() => {
    (fetchWithTimeout as jest.Mock).mockReset();
    delete (globalThis as { localStorage?: Storage }).localStorage;
  });

  const html = "<html><head><title>T</title></head><body><article><p>Body</p></article></body></html>";

  it.each(SCRIPT_URLS)("ingestHtml drops %s", async (url) => {
    const storeFile = jest.fn().mockResolvedValue(undefined);
    const { article } = await ingestHtml({ storeFile } as never, html, "text/html", url, jest.fn());

    expect(article.url).toBeNull();
    expect(storedArticle(storeFile).url).toBeNull();
  });

  it("ingestHtml keeps a web URL", async () => {
    const storeFile = jest.fn().mockResolvedValue(undefined);
    const { article } = await ingestHtml(
      { storeFile } as never,
      html,
      "text/html",
      "https://news.example/story",
      jest.fn()
    );

    expect(article.url).toBe("https://news.example/story");
  });

  it.each(SCRIPT_URLS)("ingestRaw drops %s", async (url) => {
    const storeFile = jest.fn().mockResolvedValue(undefined);
    const { article } = await ingestRaw(
      { storeFile } as never,
      { content: "hello world", contentType: "text/plain", title: "Raw", url },
      jest.fn()
    );

    expect(article.url).toBeNull();
    expect(storedArticle(storeFile).url).toBeNull();
  });

  it("ingestUrl refuses a script URL without fetching it", async () => {
    await expect(
      ingestUrl({ storeFile: jest.fn() } as never, "javascript:alert(1)", jest.fn())
    ).rejects.toThrow();
    expect(fetchWithTimeout).not.toHaveBeenCalled();
  });
});
