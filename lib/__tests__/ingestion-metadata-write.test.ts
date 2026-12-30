/**
 * A URL save writes article.json once (#187). A second write straight after
 * the first can race RemoteStorage's push of the first and lose to a sync
 * conflict, leaving the first version (without ingestSource "url") on every
 * device.
 */

import { ingestUrl } from "../src/ingestion";
import type { PageSource } from "~/utils/net/pageSources";

const { JSDOM } = require("jsdom");
(global as unknown as { DOMParser: unknown }).DOMParser = new JSDOM().window.DOMParser;

jest.mock("~/utils/sync/storage", () => ({
  saveResource: jest.fn().mockResolvedValue("mocked-path"),
}));

jest.mock("~/utils/article/tools", () => ({
  fetchWithTimeout: jest.fn(),
  imageToDataUrl: jest.fn().mockResolvedValue("data:image/png;base64,test"),
  FetchError: class FetchError extends Error {},
}));

const ARTICLE_TEXT =
  "<p>" + "A story long enough for Readability to keep as the article body. ".repeat(20) + "</p>";

function serving(body: BodyInit, contentType: string): PageSource {
  return {
    label: "test",
    fetchPage: async () => new Response(body, { headers: { "content-type": contentType } }),
  };
}

async function save(url: string, source: PageSource) {
  const storeFile = jest.fn().mockResolvedValue(undefined);
  const article = await ingestUrl({ storeFile } as never, url, jest.fn(), { pageSources: [source] });
  const metadataWrites = storeFile.mock.calls.filter(([, path]) => String(path).endsWith("/article.json"));
  return { article, metadataWrites };
}

describe("ingestUrl writes article.json once", () => {
  beforeEach(() => {
    (globalThis as { localStorage?: Storage }).localStorage = {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    } as unknown as Storage;
  });

  afterEach(() => {
    delete (globalThis as { localStorage?: Storage }).localStorage;
  });

  it.each([
    ["an HTML page", "text/html; charset=utf-8", `<html><body><article>${ARTICLE_TEXT}</article></body></html>`, "text/html"],
    ["a plain-text file", "text/plain", "A story long enough to keep. ".repeat(20), "text/plain"],
    ["a markdown file", "text/markdown", "# Story\n\n" + "A story long enough to keep. ".repeat(20), "text/markdown"],
    ["a PDF", "application/pdf", "%PDF-1.4 test", "application/pdf"],
  ])("for %s, with the URL save's metadata", async (_name, contentType, body, mimeType) => {
    const { article, metadataWrites } = await save("https://news.example/story", serving(body, contentType));

    expect(metadataWrites).toHaveLength(1);
    const stored = JSON.parse(String(metadataWrites[0][2]));
    expect(stored).toMatchObject({ slug: article.slug, ingestSource: "url", mimeType });
    expect(article).toMatchObject({ ingestSource: "url", mimeType });
  });
});
