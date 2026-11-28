import { isAcceptedDelivery } from "./delivery";

/**
 * Pages reach the app by postMessage: a bookmarklet posts from the page it
 * saves, the browser extension's bridge posts on the app's own window. Any
 * other window that opens the app could post too, so a foreign sender may only
 * save its own URL (GHSA-cwwx-38cm-37px).
 */
describe("isAcceptedDelivery", () => {
  const win = { location: { origin: "https://savr.link" } } as unknown as Window;
  const foreignWindow = {} as Window;

  const fromPage = (origin: string, url: unknown) => ({
    origin,
    source: foreignWindow,
    data: { action: "savr-html", url, html: "<p>x</p>" },
  });

  it("accepts a bookmarklet saving the page it runs on", () => {
    expect(isAcceptedDelivery(fromPage("https://news.example", "https://news.example/story?id=1"), win)).toBe(true);
  });

  it("rejects a page claiming another site's URL", () => {
    expect(isAcceptedDelivery(fromPage("https://evil.example", "https://news.example/story"), win)).toBe(false);
  });

  it("rejects a page sending a script URL", () => {
    expect(isAcceptedDelivery(fromPage("https://evil.example", "javascript:alert(1)"), win)).toBe(false);
  });

  it("rejects a foreign page that names no URL", () => {
    expect(isAcceptedDelivery(fromPage("https://evil.example", undefined), win)).toBe(false);
    expect(isAcceptedDelivery(fromPage("https://evil.example", ""), win)).toBe(false);
  });

  it("rejects a subdomain or a different port of the sender", () => {
    expect(isAcceptedDelivery(fromPage("https://news.example", "https://other.news.example/a"), win)).toBe(false);
    expect(isAcceptedDelivery(fromPage("https://news.example", "https://news.example:8443/a"), win)).toBe(false);
  });

  it("rejects sandboxed and opaque senders", () => {
    expect(isAcceptedDelivery(fromPage("null", "https://news.example/a"), win)).toBe(false);
    expect(isAcceptedDelivery(fromPage("", "https://news.example/a"), win)).toBe(false);
  });

  it("accepts the extension's bridge, which posts on the app's own window", () => {
    const event = {
      origin: "https://savr.link",
      source: win,
      data: { action: "savr-raw", url: "https://www.youtube.com/watch?v=abc" },
    };
    expect(isAcceptedDelivery(event, win)).toBe(true);
  });

  it("does not trust the app's origin when the message comes from another window", () => {
    const event = {
      origin: "https://savr.link",
      source: foreignWindow,
      data: { action: "savr-html", url: "https://news.example/story" },
    };
    expect(isAcceptedDelivery(event, win)).toBe(false);
  });

  it("rejects a message with no data", () => {
    expect(isAcceptedDelivery({ origin: "https://news.example", source: foreignWindow, data: null }, win)).toBe(false);
  });
});
