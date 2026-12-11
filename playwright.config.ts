import os from "node:os";
import { defineConfig, devices } from "@playwright/test";

// Connect to Playwright server in Docker when PW_SERVER is set
const connectOptions = process.env.PW_SERVER ? { wsEndpoint: process.env.PW_SERVER } : undefined;

// When using Docker browser, use host.docker.internal instead of localhost
const baseHost = process.env.PW_SERVER ? "host.docker.internal" : "localhost";
const webServerPort = process.env.PLAYWRIGHT_WEB_SERVER_PORT || "3002";
const defaultBaseURL = `http://${baseHost}:${webServerPort}`;
// Locally the dev server is launched inside a flox environment. CI has no flox
// (and installs deps via `npm ci`), so run the dev server directly there.
const rawDevCommand = `npm run dev -- --port ${webServerPort} --strictPort`;
const devServerCommand = process.env.CI ? rawDevCommand : `flox activate -c "${rawDevCommand}"`;

/**
 * @see https://playwright.dev/docs/test-configuration
 */
export default defineConfig({
  testDir: "./tests/e2e",
  /* Each worker connects as a distinct Armadietto user (testuser0, testuser1, …),
   * so parallel workers are fully isolated and can run concurrently. */
  fullyParallel: true,
  /* Fail the build on CI if you accidentally left test.only in the source code. */
  forbidOnly: !!process.env.CI,
  /* Retry on CI only */
  retries: process.env.CI ? 2 : 0,
  /* Locally: half the cores, 2 to 6. Six keeps the suite at ~2.5 min on a
   * 16-core machine without flaking; beyond that the single dev server and
   * the CPU-throttled scroll specs become the limit. */
  workers: process.env.CI ? 2 : Math.max(2, Math.min(6, Math.floor(os.availableParallelism() / 2))),
  /* Reporter to use. See https://playwright.dev/docs/test-reporters */
  reporter: [["html", { open: "never" }], ["list"]],
  /* Global setup and teardown for test servers */
  globalSetup: "./tests/e2e/global-setup.ts",
  globalTeardown: "./tests/e2e/global-teardown.ts",
  /* Shared settings for all the projects below. See https://playwright.dev/docs/api/class-testoptions. */
  use: {
    /* Base URL to use in actions like `await page.goto('/')`. */
    baseURL: process.env.PLAYWRIGHT_BASE_URL || defaultBaseURL,

    /* Pin the browser language so the UI locale is deterministic: the app
       falls back to navigator.language when no savr-language cookie is set,
       and the specs assert English strings. spanish.spec.ts opts into es. */
    locale: "en-US",

    /* Collect trace when retrying the failed test. See https://playwright.dev/docs/trace-viewer */
    trace: "on-first-retry",

    /* Take screenshot on failure */
    screenshot: "only-on-failure",

    /* Record video on failure, in CI: recording every context costs CPU on
       every test. Locally, rerun a failure with --video=on (or use the trace). */
    video: process.env.CI ? "retain-on-failure" : "off",
  },

  /* Configure projects for major browsers */
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        connectOptions,
        // Launch args for headless containerized environments
        launchOptions: {
          args: [
            "--no-sandbox",
            "--disable-setuid-sandbox",
            "--disable-dev-shm-usage",
            "--disable-gpu",
          ],
        },
      },
    },

    // {
    //   name: "firefox",
    //   use: { ...devices["Desktop Firefox"] },
    // },

    // {
    //   name: "webkit",
    //   use: { ...devices["Desktop Safari"] },
    // },

    /* Test against mobile viewports. */
    // {
    //   name: 'Mobile Chrome',
    //   use: { ...devices['Pixel 5'] },
    // },
    // {
    //   name: 'Mobile Safari',
    //   use: { ...devices['iPhone 12'] },
    // },

    /* Test against branded browsers. */
    // {
    //   name: 'Microsoft Edge',
    //   use: { ...devices['Desktop Edge'], channel: 'msedge' },
    // },
    // {
    //   name: 'Google Chrome',
    //   use: { ...devices['Desktop Chrome'], channel: 'chrome' },
    // },
  ],

  /* Run your local dev server before starting the tests */
  webServer: {
    command: devServerCommand,
    url: `http://localhost:${webServerPort}`,
    reuseExistingServer: !process.env.CI,
    timeout: 120 * 1000,
    stdout: "pipe",
    stderr: "pipe",
    env: {
      ...process.env,
      FLOX_DISABLE_METRICS: "true",
      VITE_CORS_PROXY: "", // Disable CORS proxy for tests to allow direct localhost fetches
      // Enable the failure-report dialog so tests can exercise it. Points at a
      // placeholder repo; the popup is stubbed, so nothing is ever filed.
      VITE_FAILURE_REPORT_REPO: "jonocodes/savr-failure-reports",
    },
  },
});
