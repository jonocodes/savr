import { classifyDelivery, deliveryPrompt } from "./delivery";

/**
 * Pages reach the app by postMessage: a bookmarklet posts from the page it
 * saves, the browser extension's bridge posts on the app's own window. Any
 * other window that opens the app could post too, so a foreign sender may only
 * save its own URL (GHSA-cwwx-38cm-37px), and only once the user says so (#150).
 */
describe("classifyDelivery", () => {
  const win = { location: { origin: "https://savr.link" } } as unknown as Window;
  const foreignWindow = {} as Window;

  const fromPage = (origin: string, url: unknown) => ({
    origin,
    source: foreignWindow,
    data: { action: "savr-html", url, html: "<p>x</p>" },
  });

  it("asks before saving a page delivered by the page itself (a bookmarklet)", () => {
    expect(classifyDelivery(fromPage("https://news.example", "https://news.example/story?id=1"), win)).toBe("ask");
  });

  it("rejects a page claiming another site's URL", () => {
    expect(classifyDelivery(fromPage("https://evil.example", "https://news.example/story"), win)).toBe("rejected");
  });

  it("rejects a page sending a script URL", () => {
    expect(classifyDelivery(fromPage("https://evil.example", "javascript:alert(1)"), win)).toBe("rejected");
  });

  it("rejects a foreign page that names no URL", () => {
    expect(classifyDelivery(fromPage("https://evil.example", undefined), win)).toBe("rejected");
    expect(classifyDelivery(fromPage("https://evil.example", ""), win)).toBe("rejected");
  });

  it("rejects a subdomain or a different port of the sender", () => {
    expect(classifyDelivery(fromPage("https://news.example", "https://other.news.example/a"), win)).toBe("rejected");
    expect(classifyDelivery(fromPage("https://news.example", "https://news.example:8443/a"), win)).toBe("rejected");
  });

  it("rejects sandboxed and opaque senders", () => {
    expect(classifyDelivery(fromPage("null", "https://news.example/a"), win)).toBe("rejected");
    expect(classifyDelivery(fromPage("", "https://news.example/a"), win)).toBe("rejected");
  });

  it("trusts the extension's bridge, which posts on the app's own window", () => {
    const event = {
      origin: "https://savr.link",
      source: win,
      data: { action: "savr-raw", url: "https://www.youtube.com/watch?v=abc" },
    };
    expect(classifyDelivery(event, win)).toBe("trusted");
  });

  it("does not trust the app's origin when the message comes from another window", () => {
    const event = {
      origin: "https://savr.link",
      source: foreignWindow,
      data: { action: "savr-html", url: "https://news.example/story" },
    };
    expect(classifyDelivery(event, win)).toBe("rejected");
  });

  it("rejects a message with no data", () => {
    expect(classifyDelivery({ origin: "https://news.example", source: foreignWindow, data: null }, win)).toBe("rejected");
  });
});

describe("deliveryPrompt", () => {
  it("names the sending site and the page title", () => {
    expect(deliveryPrompt("https://news.example", "  Big Story \n", "https://news.example/a")).toEqual({
      site: "news.example",
      title: "Big Story",
    });
  });

  it("keeps a non-default port in the site", () => {
    expect(deliveryPrompt("http://localhost:8080", "T", "http://localhost:8080/a").site).toBe("localhost:8080");
  });

  it("falls back to the URL when the page has no title", () => {
    expect(deliveryPrompt("https://news.example", "", "https://news.example/a").title).toBe("https://news.example/a");
    expect(deliveryPrompt("https://news.example", null, "https://news.example/a").title).toBe("https://news.example/a");
  });

  it("collapses whitespace and shortens a very long title", () => {
    const { title } = deliveryPrompt("https://news.example", `a\n\n  b ${"x".repeat(500)}`, "https://news.example/a");
    expect(title.startsWith("a b x")).toBe(true);
    expect(title.length).toBeLessThanOrEqual(150);
    expect(title.endsWith("…")).toBe(true);
  });
});
