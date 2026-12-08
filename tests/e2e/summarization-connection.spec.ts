import { type Page, type Route } from "@playwright/test";
import { test, expect } from "./fixtures";

// Summarization connection (#170): one OpenAI-compatible endpoint; presets only
// fill in the URL; keys and models are kept per URL; old per-provider settings
// migrate. Providers' /models endpoints are faked, so nothing leaves the test.

const GEMINI = "https://generativelanguage.googleapis.com/v1beta/openai";

function models(ids: string[]) {
  return (route: Route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: { "access-control-allow-origin": "*" },
      body: JSON.stringify({ data: ids.map((id) => ({ id })) }),
    });
}

async function openPrefs(page: Page) {
  await page.route(
    `${GEMINI}/models`,
    models([
      "gemini-2.5-pro",
      "gemini-flash-latest",
      "gemini-flash-lite-latest",
    ]),
  );
  await page.route(
    "https://openrouter.ai/api/v1/models",
    models(["vendor/big-model", "google/gemma-4-31b-it:free"]),
  );
  await page.route(
    "https://api.groq.com/openai/v1/models",
    models(["openai/gpt-oss-120b", "qwen/qwen3-32b"]),
  );
  await page.goto("/prefs", { waitUntil: "networkidle" });
  await page
    .context()
    .addCookies([
      { name: "savr-summarization-enabled", value: "true", url: page.url() },
    ]);
  await page.reload({ waitUntil: "networkidle" });
  await expect(page.getByText("LLM Provider", { exact: true })).toBeVisible();
}

const urlField = (page: Page) => page.getByLabel("Endpoint URL");
const keyField = (page: Page) => page.getByLabel("API Key", { exact: true });
const status = (page: Page) =>
  page.getByRole("status").filter({ hasText: /Connected|⚠/ });
const modelSelect = (page: Page) =>
  page
    .locator("li", { has: page.getByText("Model", { exact: true }) })
    .getByRole("combobox");
const chip = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });

test.describe("summarization connection", () => {
  test("a new user starts on Gemini and gets Flash-Lite once a key is entered", async ({
    page,
  }) => {
    await openPrefs(page);

    await expect(urlField(page)).toHaveValue(GEMINI);
    await keyField(page).fill("AIza-test");

    await expect(status(page)).toHaveText("✓ Connected · 3 models");
    await expect(modelSelect(page)).toHaveText("gemini-flash-lite-latest");
  });

  test("switching presets keeps each URL's key and model", async ({ page }) => {
    await openPrefs(page);
    await keyField(page).fill("AIza-test");
    await expect(modelSelect(page)).toHaveText("gemini-flash-lite-latest");

    await chip(page, "OpenRouter").click();
    await expect(urlField(page)).toHaveValue("https://openrouter.ai/api/v1");
    await expect(keyField(page)).toHaveValue("");
    await keyField(page).fill("sk-or-test");
    // No suggested model is listed, so OpenRouter's no-cost ":free" one is picked.
    await expect(modelSelect(page)).toHaveText("google/gemma-4-31b-it:free");

    await chip(page, "Gemini").click();
    await expect(keyField(page)).toHaveValue("AIza-test");
    await expect(modelSelect(page)).toHaveText("gemini-flash-lite-latest");

    await page.reload({ waitUntil: "networkidle" });
    await expect(urlField(page)).toHaveValue(GEMINI);
    await expect(keyField(page)).toHaveValue("AIza-test");
  });

  test("'Other…' takes a typed URL, accepting a full endpoint and trimming it to the base", async ({
    page,
  }) => {
    await openPrefs(page);

    await chip(page, "Other…").click();
    await expect(urlField(page)).toHaveValue("");

    await urlField(page).fill(
      "https://api.groq.com/openai/v1/chat/completions",
    );
    await urlField(page).press("Enter");
    await expect(urlField(page)).toHaveValue("https://api.groq.com/openai/v1");
    await keyField(page).fill("gsk-test");
    await expect(status(page)).toHaveText("✓ Connected · 2 models");

    // Typing a preset's own URL selects that preset.
    await urlField(page).fill(`${GEMINI}/`);
    await urlField(page).blur();
    await expect(chip(page, "Gemini")).toHaveClass(/MuiChip-filled/);
  });

  test("an existing Groq setup moves to 'Other…' with its key and model", async ({
    page,
    baseURL,
  }) => {
    // The old settings exist before the app first loads, as for an upgrading user.
    await page
      .context()
      .addCookies([
        { name: "savr-summary-provider", value: "groq", url: baseURL! },
      ]);
    await page.addInitScript(() => {
      if (localStorage.getItem("savr-summary-connection")) return;
      localStorage.setItem(
        "savr-summary-api-keys",
        JSON.stringify({ groq: "gsk-legacy" }),
      );
      localStorage.setItem(
        "savr-summary-models",
        JSON.stringify({ groq: "qwen/qwen3-32b" }),
      );
    });
    await openPrefs(page);

    await expect(chip(page, "Other…")).toHaveClass(/MuiChip-filled/);
    await expect(urlField(page)).toHaveValue("https://api.groq.com/openai/v1");
    await expect(keyField(page)).toHaveValue("gsk-legacy");
    await expect(modelSelect(page)).toHaveText("qwen/qwen3-32b");
    // The old per-provider key record is gone, so no second copy of the key remains.
    expect(
      await page.evaluate(() => localStorage.getItem("savr-summary-api-keys")),
    ).toBeNull();
  });
});
