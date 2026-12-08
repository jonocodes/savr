/**
 * The weekly preset check (#170): for each preset with a key, the model list
 * loads, a suggested model is still listed, and a tiny chat request works.
 */
import { checkPreset, formatReport } from "./presetCheck";
import { getPreset } from "./connection";

type Reply = { status: number; body: unknown };

// Fake fetch answering GET .../models and POST .../chat/completions.
function fakeFetch(
  models: Reply,
  chat: Reply = {
    status: 200,
    body: { choices: [{ message: { content: "ok" } }] },
  },
) {
  const calls: Array<{
    url: string;
    method: string;
    auth?: string;
    body?: unknown;
  }> = [];
  const impl = (async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({
      url,
      method,
      auth: headers.Authorization,
      body: init?.body && JSON.parse(String(init.body)),
    });
    const reply = url.endsWith("/models") ? models : chat;
    return {
      ok: reply.status < 300,
      status: reply.status,
      json: async () => reply.body,
    } as Response;
  }) as typeof fetch;
  return { impl, calls };
}

const list = (...ids: string[]) => ({
  status: 200,
  body: { data: ids.map((id) => ({ id })) },
});

describe("checkPreset", () => {
  it("passes when the list loads, a suggestion is listed, and chat answers", async () => {
    const { impl, calls } = fakeFetch(
      list("gemini-2.5-pro", "gemini-flash-lite-latest"),
    );

    const result = await checkPreset(getPreset("gemini"), "AIza", impl);

    expect(result).toEqual({
      preset: "gemini",
      status: "ok",
      model: "gemini-flash-lite-latest",
      models: 2,
    });
    expect(calls[0]).toMatchObject({
      url: "https://generativelanguage.googleapis.com/v1beta/openai/models",
      auth: "Bearer AIza",
    });
    expect(calls[1]).toMatchObject({
      url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
      method: "POST",
      body: { model: "gemini-flash-lite-latest" },
    });
  });

  it("uses a model matching the preset's pattern (OpenRouter :free)", async () => {
    const { impl } = fakeFetch(
      list("vendor/paid", "google/gemma-4-31b-it:free"),
    );
    expect(await checkPreset(getPreset("openrouter"), "k", impl)).toMatchObject(
      {
        status: "ok",
        model: "google/gemma-4-31b-it:free",
      },
    );
  });

  it("is skipped without a key, calling nothing", async () => {
    const { impl, calls } = fakeFetch(list("x"));
    expect(await checkPreset(getPreset("openai"), "", impl)).toEqual({
      preset: "openai",
      status: "skipped",
      detail: "no key",
    });
    expect(calls).toHaveLength(0);
  });

  it("fails when the model list doesn't load (a moved URL)", async () => {
    const { impl, calls } = fakeFetch({
      status: 404,
      body: { error: { message: "Not Found" } },
    });
    expect(await checkPreset(getPreset("gemini"), "k", impl)).toEqual({
      preset: "gemini",
      status: "failed",
      detail: "GET /models: HTTP 404 Not Found",
    });
    expect(calls).toHaveLength(1);
  });

  it("fails when none of the suggested models is listed any more", async () => {
    const { impl } = fakeFetch(list("gemini-9-ultra"));
    expect(await checkPreset(getPreset("gemini"), "k", impl)).toMatchObject({
      status: "failed",
      detail: expect.stringMatching(/no suggested model is listed/),
    });
  });

  it("fails when the chat request is refused (e.g. free tier gone)", async () => {
    const { impl } = fakeFetch(list("google/gemma:free"), {
      status: 429,
      body: { error: { message: "Free usage limit reached" } },
    });
    expect(await checkPreset(getPreset("openrouter"), "k", impl)).toMatchObject(
      {
        status: "failed",
        detail:
          "POST /chat/completions (google/gemma:free): HTTP 429 Free usage limit reached",
      },
    );
  });

  it("reports a network error instead of throwing", async () => {
    const impl = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    expect(await checkPreset(getPreset("gemini"), "k", impl)).toMatchObject({
      status: "failed",
      detail: "GET /models: fetch failed",
    });
  });
});

describe("formatReport", () => {
  it("renders a Markdown table, one row per preset", () => {
    const report = formatReport([
      {
        preset: "gemini",
        status: "ok",
        model: "gemini-flash-lite-latest",
        models: 31,
      },
      { preset: "openai", status: "skipped", detail: "no key" },
      {
        preset: "openrouter",
        status: "failed",
        detail: "GET /models: HTTP 404 Not Found",
      },
    ]);
    expect(report).toBe(
      [
        "| Preset | Result | Details |",
        "|---|---|---|",
        "| gemini | ✅ ok | `gemini-flash-lite-latest` answered (31 models listed) |",
        "| openai | ⏭️ skipped | no key |",
        "| openrouter | ❌ failed | GET /models: HTTP 404 Not Found |",
      ].join("\n"),
    );
  });
});
