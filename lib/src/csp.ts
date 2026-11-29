/**
 * Savr's Content-Security-Policy (#149). The app keeps the storage token, LLM
 * keys and the proxy token in localStorage, so the policy's job is to stop any
 * injected script from running in Savr's origin at all.
 */

type Env = Record<string, string | undefined>;

/** The GoatCounter tracker, unless `VITE_GOATCOUNTER_SCRIPT` overrides it. */
export const DEFAULT_GOATCOUNTER_SCRIPT_URL = "https://gc.zgo.at/count.js";

/**
 * Third-party script origins the build needs: only the telemetry tracker, and
 * only when telemetry is configured (see src/utils/telemetry.ts).
 */
function thirdPartyScriptOrigins(env: Env): string[] {
  if (!env.VITE_GOATCOUNTER_URL) return [];
  const scriptUrl =
    "VITE_GOATCOUNTER_SCRIPT" in env ? env.VITE_GOATCOUNTER_SCRIPT : DEFAULT_GOATCOUNTER_SCRIPT_URL;
  if (!scriptUrl) return [];
  return [new URL(scriptUrl).origin];
}

/**
 * Hosts whose video embeds survive article sanitising: the hosts matched by
 * `ALLOWED_VIDEO_EMBED_REGEX` in src/utils/article/sanitize.ts (csp.test.ts
 * keeps the two in step). Scheme-less, so an embed loads over the page's own
 * scheme or an upgrade of it. The regex is unanchored; this list is the
 * browser-enforced backstop that only these exact hosts can be framed.
 */
const VIDEO_EMBED_HOSTS = [
  "youtube.com",
  "www.youtube.com",
  "youtube-nocookie.com",
  "www.youtube-nocookie.com",
  "dailymotion.com",
  "www.dailymotion.com",
  "player.vimeo.com",
  "v.qq.com",
  "archive.org",
  "www.archive.org",
  "upload.wikimedia.org",
  "player.twitch.tv",
];

/** The policy for a build configured by `env` (Vite's `VITE_*` variables). */
export function buildContentSecurityPolicy(env: Env): string {
  const directives: [string, string[]][] = [
    ["default-src", ["'self'"]],
    // The point of the policy: no inline script, no eval, nothing injected.
    ["script-src", ["'self'", ...thirdPartyScriptOrigins(env)]],
    // remoteStorage servers, CORS proxies and LLM endpoints are user-configured,
    // so this can't be an allowlist; http: covers local model servers. Data can
    // therefore leave by fetch, which is why the media sources below stay open
    // too: closing them would protect nothing.
    ["connect-src", ["'self'", "https:", "http:", "data:", "blob:"]],
    // Saved images are data: URLs; image and PDF articles are blob: URLs; the
    // "original" view can still reference remote images.
    ["img-src", ["'self'", "data:", "blob:", "https:", "http:"]],
    ["media-src", ["'self'", "data:", "blob:", "https:", "http:"]],
    // MUI (emotion) injects <style> elements at runtime.
    ["style-src", ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"]],
    ["font-src", ["'self'", "data:", "https://fonts.gstatic.com"]],
    // blob: is a saved PDF, shown in the browser's own viewer.
    ["frame-src", ["blob:", ...VIDEO_EMBED_HOSTS]],
    ["worker-src", ["'self'"]],
    ["object-src", ["'none'"]],
    // No base-uri: documents parsed with DOMParser inherit this policy, and
    // ingestion gives each article a <base> of its own URL so Readability can
    // resolve relative links and images. script-src already stops a hijacked
    // <base> from loading foreign scripts.
    ["form-action", ["'self'"]],
  ];
  return directives.map(([name, sources]) => [name, ...sources].join(" ")).join("; ");
}

/**
 * Add the policy to a page as a `<meta http-equiv>` tag at the top of `<head>`
 * (after `<meta charset>`, which must stay within the first 1024 bytes), so it
 * governs every resource the page loads. A meta tag works on every host
 * (Netlify, Docker, any static server); it can't carry `frame-ancestors`, which
 * savr.link sets as a header instead (public/_headers).
 */
export function injectCspMeta(html: string, policy: string): string {
  const head = /<head[^>]*>/i.exec(html);
  if (!head) throw new Error("injectCspMeta: the page has no <head> to carry the policy");
  const charset = /^\s*<meta charset[^>]*>/i.exec(html.slice(head.index + head[0].length));
  const at = head.index + head[0].length + (charset ? charset[0].length : 0);
  const meta = `\n    <meta http-equiv="Content-Security-Policy" content="${policy}" />`;
  return html.slice(0, at) + meta + html.slice(at);
}
