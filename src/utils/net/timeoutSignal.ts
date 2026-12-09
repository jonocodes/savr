/**
 * An AbortSignal that aborts after `ms` milliseconds.
 *
 * `AbortSignal.timeout` only exists from Safari 16, and every page and image
 * fetch goes through here, so older iPhones need the fallback to save
 * articles at all. See "Browser support" in the README.
 */
export function timeoutSignal(ms: number): AbortSignal {
  if (typeof AbortSignal.timeout === "function") return AbortSignal.timeout(ms);
  const controller = new AbortController();
  setTimeout(
    () => controller.abort(new DOMException("The operation timed out.", "TimeoutError")),
    ms
  );
  return controller.signal;
}
