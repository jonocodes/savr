import { isHttpUrl } from "../../../lib/src/lib";

/**
 * Whether a page delivered by postMessage (`savr-html` / `savr-raw`) may be
 * saved.
 *
 * Any window that opens the app with `?bookmarklet=` or `?rawIngest=1` can
 * post to it, so the sender has to account for the URL it claims
 * (GHSA-cwwx-38cm-37px):
 * - The browser extension's bridge posts on the app's own window. It is
 *   trusted; the URL is still checked when the article is stored.
 * - Any other sender (a bookmarklet runs on the page it saves) may only save a
 *   web URL on its own origin. A hostile page can no longer plant a script URL
 *   or attribute made-up content to another site.
 */
export function isAcceptedDelivery(
  event: Pick<MessageEvent, "origin" | "source" | "data">,
  win: Window = window
): boolean {
  if (!event.origin || event.origin === "null") return false;
  if (event.origin === win.location.origin && event.source === win) return true;

  const url: unknown = event.data?.url;
  return isHttpUrl(url) && new URL(url).origin === event.origin;
}
