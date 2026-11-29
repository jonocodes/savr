import { buildContentSecurityPolicy, injectCspMeta } from "../src/csp";
import { isAllowedVideoEmbed } from "~/utils/article/sanitize";

/** The source list of one directive, e.g. `directive(policy, "script-src")`. */
function directive(policy: string, name: string): string[] | undefined {
  const entry = policy
    .split(";")
    .map((d) => d.trim().split(/\s+/))
    .find(([n]) => n === name);
  return entry?.slice(1);
}

describe("buildContentSecurityPolicy", () => {
  it("only runs the app's own scripts: no inline script, no eval", () => {
    const policy = buildContentSecurityPolicy({});
    expect(directive(policy, "script-src")).toEqual(["'self'"]);
  });

  describe("telemetry", () => {
    it("allows the GoatCounter tracker's origin when telemetry is configured", () => {
      const policy = buildContentSecurityPolicy({
        VITE_GOATCOUNTER_URL: "https://savr.goatcounter.com/count",
      });
      expect(directive(policy, "script-src")).toEqual(["'self'", "https://gc.zgo.at"]);
    });

    it("follows an overridden tracker script URL", () => {
      const policy = buildContentSecurityPolicy({
        VITE_GOATCOUNTER_URL: "https://stats.example.org/count",
        VITE_GOATCOUNTER_SCRIPT: "https://stats.example.org:8443/count.js",
      });
      expect(directive(policy, "script-src")).toEqual(["'self'", "https://stats.example.org:8443"]);
    });

    it("allows no third-party script when telemetry is off (self-hosted builds)", () => {
      const policy = buildContentSecurityPolicy({
        VITE_GOATCOUNTER_URL: "",
        VITE_GOATCOUNTER_SCRIPT: "https://gc.zgo.at/count.js",
      });
      expect(directive(policy, "script-src")).toEqual(["'self'"]);
    });
  });

  describe("frames", () => {
    const frameSrc = directive(buildContentSecurityPolicy({}), "frame-src") ?? [];

    it("lets a saved PDF open in its blob: iframe", () => {
      expect(frameSrc).toContain("blob:");
    });

    it.each([
      "https://www.youtube.com/embed/abc",
      "https://youtube.com/embed/abc",
      "https://www.youtube-nocookie.com/embed/abc",
      "https://player.vimeo.com/video/1",
      "https://www.dailymotion.com/embed/video/x1",
      "https://v.qq.com/txp/iframe/player.html?vid=1",
      "https://archive.org/embed/item",
      "https://upload.wikimedia.org/wikipedia/commons/x.webm",
      "https://player.twitch.tv/?video=1",
    ])("allows the video embed the sanitiser keeps: %s", (src) => {
      expect(isAllowedVideoEmbed(src)).toBe(true);
      expect(frameSrc).toContain(new URL(src).host);
    });

    it("allows no frame host the sanitiser would drop", () => {
      const hosts = frameSrc.filter((s) => s !== "blob:");
      expect(hosts.length).toBeGreaterThan(0);
      for (const host of hosts) expect(isAllowedVideoEmbed(`https://${host}/embed/x`)).toBe(true);
    });
  });

  describe("network", () => {
    const policy = buildContentSecurityPolicy({});

    it("can reach any user-configured endpoint, including a local http model server", () => {
      // remoteStorage servers, CORS proxies and OpenAI-compatible LLM URLs are
      // all user-configured, so connect-src cannot be an allowlist.
      expect(directive(policy, "connect-src")).toEqual(
        expect.arrayContaining(["'self'", "https:", "http:"])
      );
    });

    it("shows saved article images (data:), local files (blob:) and remote images", () => {
      expect(directive(policy, "img-src")).toEqual(
        expect.arrayContaining(["'self'", "data:", "blob:", "https:"])
      );
    });

    it("loads the Google Fonts stylesheet and font files, and MUI's injected styles", () => {
      expect(directive(policy, "style-src")).toEqual(
        expect.arrayContaining(["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"])
      );
      expect(directive(policy, "font-src")).toEqual(
        expect.arrayContaining(["'self'", "https://fonts.gstatic.com"])
      );
    });
  });

  describe("hardening", () => {
    const policy = buildContentSecurityPolicy({});

    it("falls back to the app's own origin for anything not listed", () => {
      expect(directive(policy, "default-src")).toEqual(["'self'"]);
    });

    it("allows no plugins and no foreign form targets", () => {
      expect(directive(policy, "object-src")).toEqual(["'none'"]);
      expect(directive(policy, "form-action")).toEqual(["'self'"]);
    });

    it("leaves <base> alone: ingestion sets one on the article it parses", () => {
      // DOMParser documents inherit the page's policy, and Readability resolves
      // relative links and images against the article's <base>.
      expect(directive(policy, "base-uri")).toBeUndefined();
    });

    it("never allows eval", () => {
      expect(policy).not.toContain("unsafe-eval");
    });
  });
});

describe("injectCspMeta", () => {
  const html = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <link rel="stylesheet" href="/web.css" />
  </head>
  <body><script type="module" src="/src/main.tsx"></script></body>
</html>`;

  it("puts the policy in <head> before anything it governs is loaded", () => {
    const out = injectCspMeta(html, "default-src 'self'; script-src 'self'");
    const meta = `<meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'" />`;
    expect(out).toContain(meta);
    expect(out.indexOf(meta)).toBeLessThan(out.indexOf("<link"));
    expect(out.indexOf(meta)).toBeGreaterThan(out.indexOf("<head>"));
  });

  it("keeps <meta charset> first, inside the 1024 bytes browsers scan for it", () => {
    const out = injectCspMeta(html, "default-src 'self'");
    expect(out.indexOf("<meta charset")).toBeLessThan(out.indexOf("Content-Security-Policy"));
  });

  it("refuses a page with no <head> rather than silently shipping without a policy", () => {
    expect(() => injectCspMeta("<p>hi</p>", "default-src 'self'")).toThrow(/head/);
  });

  it("produces a policy that fits in a double-quoted attribute", () => {
    expect(buildContentSecurityPolicy({ VITE_GOATCOUNTER_URL: "https://x.example/count" })).not.toMatch(/["<>]/);
  });
});
