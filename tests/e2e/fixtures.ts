import { test as base, expect, type BrowserContext, type Page } from "@playwright/test";

/**
 * Collect the Content-Security-Policy violations any page in `context` logs,
 * into the returned (live) array.
 */
export function watchCspViolations(context: BrowserContext): string[] {
  const violations: string[] = [];
  context.on("console", (message) => {
    if (/Content Security Policy/.test(message.text())) {
      violations.push(`${message.page()?.url() ?? "(no page)"}: ${message.text()}`);
    }
  });
  return violations;
}

/**
 * The e2e `test`, with one addition: a test fails if any page in its browser
 * context logs a Content-Security-Policy violation (#149). The app ships an
 * enforced policy, so a violation is a feature the policy silently broke. A
 * spec that triggers violations on purpose opts out with
 * `test.use({ allowCspViolations: true })`.
 *
 * Contexts a test creates itself (`browser.newContext()`, a persistent
 * context) aren't watched; call `watchCspViolations` on them.
 */
export const test = base.extend<{ allowCspViolations: boolean; cspGuard: void }>({
  allowCspViolations: [false, { option: true }],
  cspGuard: [
    async ({ context, allowCspViolations }, use) => {
      const violations = watchCspViolations(context);
      await use();
      if (!allowCspViolations) {
        expect(violations, "pages logged Content-Security-Policy violations").toEqual([]);
      }
    },
    { auto: true },
  ],
});

export { expect };

/**
 * Wait until `fn`, run in the page, returns something truthy. Use this instead
 * of `page.waitForFunction`: Playwright compiles a waitForFunction predicate
 * with eval inside the page, which Savr's policy (no 'unsafe-eval') refuses.
 * `page.evaluate` goes through the DevTools protocol, which the policy doesn't
 * govern. Without a `timeout` it waits as long as the test allows.
 */
export async function waitForInPage<Arg>(
  page: Page,
  fn: (arg: Arg) => unknown,
  options: { arg?: Arg; timeout?: number; polling?: number } = {}
): Promise<void> {
  const deadline = options.timeout === undefined ? Infinity : Date.now() + options.timeout;
  for (;;) {
    try {
      if (await page.evaluate(fn as (arg: unknown) => unknown, options.arg)) return;
    } catch (error) {
      // A navigation mid-poll destroys the context; poll again in the new one,
      // as waitForFunction would.
      if (!/context was destroyed|navigat/i.test(String(error))) throw error;
    }
    if (Date.now() >= deadline) {
      throw new Error(`waitForInPage: condition not met within ${options.timeout}ms`);
    }
    await page.waitForTimeout(options.polling ?? 100);
  }
}
