import createDOMPurify from "dompurify";
import { createArticleSanitizer, isAllowedVideoEmbed, withInlineImagesSetAside } from "./sanitize";

// jsdom ships without types and @types/jsdom isn't a dependency; the repo's
// other DOM-backed tests use an untyped require for the same reason.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { JSDOM } = require("jsdom");

// The app's sanitizer is wired to the browser-bound DOMPurify default. In tests
// there is no global window, so build a jsdom-backed purifier and inject it.
const { window } = new JSDOM("", { url: "https://savr.link" });
const purifier = createDOMPurify(window);
const sanitize = createArticleSanitizer(purifier);

describe("isAllowedVideoEmbed", () => {
  it.each([
    "https://www.youtube.com/embed/dQw4w9WgXcQ",
    "https://youtube.com/embed/dQw4w9WgXcQ",
    "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
    "https://player.vimeo.com/video/12345",
    "https://player.twitch.tv/?channel=x",
    "https://www.dailymotion.com/embed/video/x123",
    "https://archive.org/embed/foo",
  ])("allows %s", (src) => {
    expect(isAllowedVideoEmbed(src)).toBe(true);
  });

  it.each([
    "https://evil.example.com/phish",
    "https://example.com/youtube.com.evil.test",
    "javascript:alert(1)",
    "about:blank",
    "",
    null,
    undefined,
  ])("rejects %s", (src) => {
    expect(isAllowedVideoEmbed(src)).toBe(false);
  });
});

describe("sanitizeArticleHtml", () => {
  it("keeps a YouTube embed, preserving player attributes", () => {
    const html =
      '<iframe width="560" height="315" src="https://www.youtube.com/embed/dQw4w9WgXcQ" title="YouTube video player" frameborder="0" allow="accelerometer; autoplay" allowfullscreen></iframe>';
    const out = sanitize(html);

    expect(out).toContain("<iframe");
    expect(out).toContain('src="https://www.youtube.com/embed/dQw4w9WgXcQ"');
    expect(out).toContain("allowfullscreen");
    expect(out).toContain('allow="accelerometer; autoplay"');
  });

  it("keeps a Vimeo embed", () => {
    const out = sanitize('<iframe src="https://player.vimeo.com/video/12345"></iframe>');
    expect(out).toContain("<iframe");
    expect(out).toContain("player.vimeo.com/video/12345");
  });

  it("drops iframes that are not recognised video embeds", () => {
    const out = sanitize(
      '<p>before</p><iframe src="https://evil.example.com/phish"></iframe><p>after</p>'
    );
    expect(out).not.toContain("<iframe");
    expect(out).toContain("before");
    expect(out).toContain("after");
  });

  it("drops srcdoc and javascript: iframes", () => {
    const out = sanitize(
      '<iframe srcdoc="<script>alert(1)</script>"></iframe><iframe src="javascript:alert(1)"></iframe>'
    );
    expect(out).not.toContain("<iframe");
    expect(out).not.toContain("alert(1)");
  });

  it("keeps embed frames alongside regular article content", () => {
    const out = sanitize(
      '<p>intro</p><iframe src="https://www.youtube.com/embed/abc"></iframe><p>body</p>'
    );
    expect(out).toContain("<p>intro</p>");
    expect(out).toContain("<iframe");
    expect(out).toContain("<p>body</p>");
  });

  it("still strips scripts", () => {
    const out = sanitize('<p>hi</p><script>alert("xss")</script>');
    expect(out).not.toContain("<script");
    expect(out).not.toContain("alert");
  });

  it("preserves the reader stylesheet link (existing ADD_TAGS behaviour)", () => {
    const out = sanitize('<div>hi</div><link rel="stylesheet" href="/web.css">');
    expect(out).toContain('rel="stylesheet"');
    expect(out).toContain('href="/web.css"');
  });
});

describe("inline images are set aside while sanitizing", () => {
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const plain = (html: string) =>
    purifier.sanitize(html, {
      ADD_TAGS: ["link", "iframe"],
      ADD_ATTR: ["rel", "href", "allow", "allowfullscreen", "frameborder", "scrolling", "referrerpolicy"],
    });

  it.each([
    ["an inlined image", `<p>a</p><img src="data:image/png;base64,${png}" width="1" height="1"><p>b</p>`],
    ["single quotes", `<img alt="x" src='data:image/jpeg;base64,${png}'>`],
    ["an event handler next to it", `<img src="data:image/png;base64,${png}" onerror="alert(1)">`],
    ["a script with a data src", `<script src="data:image/png;base64,${png}"></script><p>ok</p>`],
    ["an iframe with a data src", `<iframe src="data:image/svg+xml;base64,${png}"></iframe>`],
    ["an svg image", `<img src="data:image/svg+xml;base64,${png}">`],
    ["several images", `<img src="data:image/png;base64,${png}"><img src="data:image/webp;base64,${png}AA==">`],
    ["a non-base64 data url (left in place)", `<img src="data:image/svg+xml;utf8,<svg></svg>">`],
  ])("gives the same result as sanitizing directly: %s", (_case, html) => {
    expect(sanitize(html)).toBe(plain(html));
  });

  it("passes missing HTML through to DOMPurify, as before (an article without stored content)", () => {
    expect(sanitize(undefined as unknown as string)).toBe(plain(undefined as unknown as string));
  });

  it("leaves a token planted by the article alone (it can't know the nonce)", () => {
    const html = `<p>SAVRplantedI0X</p><img src="data:image/png;base64,${png}">`;
    const out = withInlineImagesSetAside(html, plain, "realnonce");
    expect(out).toContain("SAVRplantedI0X");
    expect(out).toContain(png);
  });

  it("hands the sanitizer short tokens instead of the payloads", () => {
    const seen: string[] = [];
    withInlineImagesSetAside(`<img src="data:image/png;base64,${png}">`, (light) => {
      seen.push(light);
      return light;
    }, "n0nce");
    expect(seen[0]).toBe('<img src="data:image/png;base64,SAVRn0nceI0X">');
  });
});
