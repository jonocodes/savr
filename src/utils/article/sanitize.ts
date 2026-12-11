import DOMPurify, { type Config, type DOMPurify as Purifier } from "dompurify";

/**
 * The embed hosts Readability deliberately keeps when it cleans an article body
 * (its internal `REGEXPS.videos`). DOMPurify's default allow-list drops every
 * `<iframe>`, so a video embedded by the original page survived scraping but
 * vanished at render time. We re-allow exactly this set, so an iframe only
 * appears when both stages agree it is a genuine video embed — arbitrary
 * iframes stay blocked.
 */
export const ALLOWED_VIDEO_EMBED_REGEX =
  /\/\/(www\.)?((dailymotion|youtube|youtube-nocookie|player\.vimeo|v\.qq)\.com|(archive|upload\.wikimedia)\.org|player\.twitch\.tv)/i;

export function isAllowedVideoEmbed(src: string | null | undefined): boolean {
  return !!src && ALLOWED_VIDEO_EMBED_REGEX.test(src);
}

// `link` must stay allowed because stored article content is an ArticleTemplate
// fragment that references the reader stylesheet. The extra iframe attributes
// preserve the player chrome (fullscreen, autoplay policy) the original page set.
const SANITIZE_CONFIG: Config = {
  ADD_TAGS: ["link", "iframe"],
  ADD_ATTR: [
    "rel",
    "href",
    "allow",
    "allowfullscreen",
    "frameborder",
    "scrolling",
    "referrerpolicy",
  ],
};

/**
 * An inlined image in a saved article: `src="data:image/…;base64,…"`. Only a
 * payload of pure base64 characters matches, so putting it back can never
 * close the attribute or add markup.
 */
const INLINE_IMAGE_SRC = /(\ssrc\s*=\s*)(["'])data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)\2/gi;

/**
 * Saved articles carry every image inline as base64, often megabytes of it.
 * DOMPurify makes several passes over every attribute value (trims, regex
 * checks, copies), so on a phone most of the time spent opening a long
 * article went into scanning image bytes. They're swapped for short tokens
 * before sanitizing and put back after: the sanitizer still sees each
 * `<img src="data:image/…">` and decides on it exactly as before, just
 * without the payload. A per-call random nonce keeps article content from
 * planting a token of its own.
 */
export function withInlineImagesSetAside(
  html: string,
  sanitize: (html: string) => string,
  nonce: string = randomNonce()
): string {
  // The reader can pass no HTML (an article whose content isn't stored);
  // DOMPurify turns that into "", so let it.
  if (typeof html !== "string") return sanitize(html);
  const payloads: string[] = [];
  const light = html.replace(INLINE_IMAGE_SRC, (_match, prefix, quote, type, payload) => {
    payloads.push(payload);
    return `${prefix}${quote}data:${type};base64,${tokenFor(nonce, payloads.length - 1)}${quote}`;
  });
  if (payloads.length === 0) return sanitize(html);
  const clean = sanitize(light);
  return clean.replace(new RegExp(`SAVR${nonce}I(\\d+)X`, "g"), (token, index: string) => {
    return payloads[Number(index)] ?? token;
  });
}

function tokenFor(nonce: string, index: number): string {
  // Base64 alphabet only, so it is a valid (if tiny) data URI as sanitized.
  return `SAVR${nonce}I${index}X`;
}

function randomNonce(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(36).padStart(2, "0")).join("");
}

/**
 * Build a sanitiser around a DOMPurify instance. The purifier is injected so
 * the policy can be unit-tested against a jsdom window (the app itself uses the
 * browser-bound default below).
 */
export function createArticleSanitizer(purify: Purifier): (html: string) => string {
  let hookRegistered = false;

  return (html: string): string => {
    if (!hookRegistered) {
      hookRegistered = true;
      purify.addHook("uponSanitizeElement", (node, data) => {
        if (data.tagName !== "iframe") return;
        const src = (node as Element).getAttribute?.("src") ?? null;
        if (isAllowedVideoEmbed(src)) return;
        node.parentNode?.removeChild(node);
      });
    }

    return withInlineImagesSetAside(html, (light) => purify.sanitize(light, SANITIZE_CONFIG));
  };
}

export const sanitizeArticleHtml = createArticleSanitizer(DOMPurify);
