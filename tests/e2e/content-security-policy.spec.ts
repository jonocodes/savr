import type { Page } from "@playwright/test";
import { test, expect, waitForInPage } from "./fixtures";

/**
 * #149: Savr keeps the storage token, LLM keys and the proxy token in
 * localStorage, so the policy has to stop any script that gets injected into
 * Savr's origin from running at all. Every other spec runs under the policy
 * too (see fixtures.ts), which is what shows it doesn't break the app.
 */

type Win = Window & { savrDb?: unknown; __ran?: string[]; __blocked?: string[] };

test.describe("Content-Security-Policy (#149)", () => {
  test("the app ships a policy that forbids inline script and eval", async ({ page }) => {
    await page.goto("/");
    const policy = await page
      .locator('meta[http-equiv="Content-Security-Policy"]')
      .getAttribute("content");
    const scriptSrc = policy
      ?.split(";")
      .map((d) => d.trim())
      .find((d) => d.startsWith("script-src "));
    expect(scriptSrc).toBeDefined();
    expect(scriptSrc).not.toContain("'unsafe-inline'");
    expect(scriptSrc).not.toContain("'unsafe-eval'");
    // The app still boots under it.
    await expect(page.locator('.MuiFab-root, button[aria-label*="add" i]').first()).toBeVisible();
  });

  test.describe("injected script", () => {
    test.use({ allowCspViolations: true });

    test.beforeEach(async ({ page }) => {
      await page.goto("/");
      await waitForInPage(page, () => Boolean((window as Win).savrDb));
    });

    /** Run `inject` in the app; report which payloads ran and which directives blocked them. */
    async function attempt(page: Page, inject: () => void) {
      await page.evaluate(() => {
        const win = window as Win;
        win.__ran = [];
        win.__blocked = [];
        document.addEventListener("securitypolicyviolation", (e) =>
          win.__blocked!.push(e.effectiveDirective)
        );
      });
      await page.evaluate(inject);
      await page.waitForTimeout(500);
      return page.evaluate(() => ({ ran: (window as Win).__ran!, blocked: (window as Win).__blocked! }));
    }

    test("an inline <script> does not run", async ({ page }) => {
      const result = await attempt(page, () => {
        const script = document.createElement("script");
        script.textContent = "window.__ran.push('script')";
        document.body.appendChild(script);
      });
      expect(result.ran).toEqual([]);
      expect(result.blocked).toContain("script-src-elem");
    });

    test("an inline event handler does not run", async ({ page }) => {
      const result = await attempt(page, () => {
        const div = document.createElement("div");
        div.innerHTML = `<img src="data:," onerror="window.__ran.push('handler')">`;
        document.body.appendChild(div);
      });
      expect(result.ran).toEqual([]);
      expect(result.blocked).toContain("script-src-attr");
    });

    test("a javascript: URL does not run", async ({ page }) => {
      const result = await attempt(page, () => {
        const a = document.createElement("a");
        a.href = "javascript:window.__ran.push('url')";
        document.body.appendChild(a);
        a.click();
      });
      expect(result.ran).toEqual([]);
      expect(result.blocked.length).toBeGreaterThan(0);
    });

    test("a script from another origin does not load", async ({ page }) => {
      const result = await attempt(page, () => {
        const script = document.createElement("script");
        script.src = "https://attacker.invalid/steal.js";
        document.body.appendChild(script);
      });
      expect(result.blocked).toContain("script-src-elem");
    });
  });
});
