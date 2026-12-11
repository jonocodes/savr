/** The placeholder the build leaves in the Savr bookmarklet for the app's origin. */
export const SAVR_ORIGIN_PLACEHOLDER = "__SAVR_ORIGIN__";

/**
 * Put this app's origin into the built bookmarklet source. The minifier picks
 * the quote style for the placeholder's string literal (Vite 8 emits a
 * template literal, `__SAVR_ORIGIN__`), so the whole literal is replaced, in
 * whichever quotes it came, by a JSON string. Throws if the placeholder is
 * missing, rather than shipping a bookmarklet that opens a blank tab.
 */
export function withSavrOrigin(source: string, origin: string): string {
  const literal = new RegExp(`(["'\`])${SAVR_ORIGIN_PLACEHOLDER}\\1`);
  if (!literal.test(source)) {
    throw new Error("Savr bookmarklet: origin placeholder not found in the built source");
  }
  return source.replace(literal, () => JSON.stringify(origin));
}
