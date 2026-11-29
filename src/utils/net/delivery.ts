import { isHttpUrl } from "../../../lib/src/lib";

/**
 * How the app treats a page delivered by postMessage (`savr-html` /
 * `savr-raw`):
 * - `trusted`: saved straight away.
 * - `ask`: saved only once the user confirms it in the save dialog.
 * - `rejected`: ignored.
 */
export type DeliveryTrust = "trusted" | "ask" | "rejected";

/**
 * Any window that opens the app with `?bookmarklet=` or `?rawIngest=1` can
 * post to it, so the sender has to account for the URL it claims
 * (GHSA-cwwx-38cm-37px) and the user has to agree to the save (#150):
 * - The browser extension's bridge posts on the app's own window. It is
 *   trusted; the URL is still checked when the article is stored.
 * - Any other sender (a bookmarklet runs on the page it saves) may only save a
 *   web URL on its own origin, so a hostile page can't plant a script URL or
 *   attribute made-up content to another site. Even then the user is asked
 *   first: a page that opens Savr by itself must not fill the library.
 */
export function classifyDelivery(
  event: Pick<MessageEvent, "origin" | "source" | "data">,
  win: Window = window
): DeliveryTrust {
  if (!event.origin || event.origin === "null") return "rejected";
  if (event.origin === win.location.origin && event.source === win) return "trusted";

  const url: unknown = event.data?.url;
  return isHttpUrl(url) && new URL(url).origin === event.origin ? "ask" : "rejected";
}

/**
 * What Savr tells a page it asked about once the user answers, posted back to
 * that page's window. The Preferences bookmarklet uses it to stop sending the
 * page and to say "saved" only when it was.
 */
export type DeliveryOutcome = "savr-saved" | "savr-cancelled";

const MAX_PROMPT_TITLE = 150;

/** The sending site and page title shown when asking the user to save. */
export type DeliveryPrompt = { site: string; title: string };

/**
 * What the save prompt names for a delivery that needs asking: the sending
 * site (from the message origin, which the page can't forge) and the page's
 * title (which it can, so it is only a label), falling back to the URL.
 */
export function deliveryPrompt(
  origin: string,
  title: string | null | undefined,
  url: string
): DeliveryPrompt {
  const label = (title ?? "").replace(/\s+/g, " ").trim() || url;
  return {
    site: new URL(origin).host,
    title: label.length > MAX_PROMPT_TITLE ? `${label.slice(0, MAX_PROMPT_TITLE - 1)}…` : label,
  };
}
