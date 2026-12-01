import {
  buildSummaryMeta,
  chunkText,
  coveragePercent,
  DEFAULT_SUMMARY_SETTINGS,
  fetchAvailableModels,
  pickDefaultModel,
  summarizeText,
  summaryProgressLabel,
  summaryWarnings,
  type SummarizationProgress,
  type SummarySettings,
} from "./summarization";
import type { TFunction } from "i18next";

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
  jest.clearAllMocks();
});

function mockFetch(payload: unknown, ok = true, status = 200) {
  const response = {
    ok,
    status,
    statusText: ok ? "OK" : "Bad Request",
    json: async () => payload,
  };
  global.fetch = jest.fn().mockResolvedValue(response) as unknown as typeof fetch;
  return global.fetch as unknown as jest.Mock;
}

describe("fetchAvailableModels", () => {
  it("returns sorted, de-duplicated models and parses x_savr estimates", async () => {
    mockFetch({
      data: [
        { id: "b", x_savr: { neurons_per_summary: 28.3, summaries_per_day: 353 } },
        { id: "a" },
        { id: "a" },
        { id: "models/c" },
        { id: 42 },
        null,
      ],
    });

    const models = await fetchAvailableModels("custom", "key", "https://x/v1/chat/completions");

    expect(models).toEqual([
      { id: "a" },
      { id: "b", estimate: { neuronsPerSummary: 28.3, summariesPerDay: 353 } },
      { id: "c" },
    ]);
  });

  it("omits the estimate when the extension is malformed", async () => {
    mockFetch({ data: [{ id: "a", x_savr: { summaries_per_day: "lots" } }] });
    const models = await fetchAvailableModels("custom", "key", "https://x/v1/chat/completions");
    expect(models).toEqual([{ id: "a" }]);
  });

  it("derives the /models URL and sends the bearer key", async () => {
    const spy = mockFetch({ data: [] });
    await fetchAvailableModels("custom", "secret", "https://x/v1/chat/completions");
    expect(spy).toHaveBeenCalledWith("https://x/v1/models", {
      headers: { Authorization: "Bearer secret" },
    });
  });

  it("surfaces the provider error message on a failed response", async () => {
    mockFetch({ error: { message: "nope" } }, false, 400);
    await expect(
      fetchAvailableModels("custom", "k", "https://x/v1/chat/completions")
    ).rejects.toThrow("nope");
  });

  it("rejects an endpoint that cannot be mapped to /models", async () => {
    await expect(fetchAvailableModels("custom", "k", "https://x/not-chat")).rejects.toThrow(
      /chat\/completions/
    );
  });
});

describe("pickDefaultModel", () => {
  const ids = (...list: string[]) => list.map((id) => ({ id }));

  it("keeps the current model when the provider still lists it", () => {
    expect(pickDefaultModel("groq", ids("a", "llama-3.1-8b-instant"), "a")).toBe("a");
  });

  it("prefers the provider's recommended models, in order, over list order", () => {
    expect(
      pickDefaultModel("openai", ids("babbage-002", "dall-e-2", "gpt-4o-mini", "gpt-5-mini"), ""),
    ).toBe("gpt-5-mini");
  });

  it("replaces a saved model the provider no longer lists", () => {
    expect(pickDefaultModel("openai", ids("gpt-4o-mini"), "retired-model")).toBe("gpt-4o-mini");
  });

  it("falls back to the highest summaries/day estimate", () => {
    expect(
      pickDefaultModel(
        "custom",
        [
          { id: "big", estimate: { neuronsPerSummary: 90, summariesPerDay: 100 } },
          { id: "small", estimate: { neuronsPerSummary: 10, summariesPerDay: 900 } },
          { id: "unknown" },
        ],
        "",
      ),
    ).toBe("small");
  });

  it("skips models that can't do chat when nothing better is known", () => {
    expect(
      pickDefaultModel(
        "custom",
        ids("dall-e-3", "nomic-embed-text", "whisper-large-v3", "tts-1", "llama3"),
        "",
      ),
    ).toBe("llama3");
  });

  it("returns empty for an empty list, and the first model as a last resort", () => {
    expect(pickDefaultModel("custom", [], "")).toBe("");
    expect(pickDefaultModel("custom", ids("whisper-1"), "")).toBe("whisper-1");
  });
});

// A paragraph of roughly `chars` characters ("Sentence about <tag>." repeated),
// tagged so tests can tell where in the source a piece of text came from.
function paragraph(tag: string, chars: number): string {
  const sentence = `Sentence about ${tag}. `;
  return sentence.repeat(Math.ceil(chars / sentence.length)).trim();
}

describe("summarizeText", () => {
  const ENDPOINT = "https://x/v1/chat/completions";

  // Fake chat endpoint: records every prompt and answers call N (1-based) with
  // reply(N) — "reply N" by default. A reply may also give a finish_reason
  // (default "stop"; "length" means the model hit its output limit), or be a
  // rate-limit rejection (HTTP 429) with an optional retry-after header.
  type Reply =
    | string
    | { content: string; finishReason: string }
    | { rateLimited: { message: string; retryAfter?: string } };
  function mockChat(reply: (n: number) => Reply = (n) => `reply ${n}`) {
    const prompts: string[] = [];
    global.fetch = jest.fn(async (_url: unknown, init?: { body?: string }) => {
      const body = JSON.parse(init?.body ?? "{}");
      prompts.push(body.messages[0].content);
      const r = reply(prompts.length);
      if (typeof r !== "string" && "rateLimited" in r) {
        const { message, retryAfter } = r.rateLimited;
        return {
          ok: false,
          status: 429,
          statusText: "Too Many Requests",
          headers: { get: (name: string) => (name.toLowerCase() === "retry-after" ? retryAfter ?? null : null) },
          json: async () => ({ error: { message } }),
        };
      }
      const { content, finishReason } = typeof r === "string" ? { content: r, finishReason: "stop" } : r;
      return {
        ok: true,
        status: 200,
        statusText: "OK",
        headers: { get: () => null },
        json: async () => ({ choices: [{ message: { content }, finish_reason: finishReason }] }),
      };
    }) as unknown as typeof fetch;
    return prompts;
  }

  const summarize = (
    text: string,
    settings: SummarySettings = DEFAULT_SUMMARY_SETTINGS,
    onProgress?: (p: SummarizationProgress) => void
  ) => summarizeText(text, settings, "custom", "", "m", onProgress, ENDPOINT);

  // ~18k chars: over the single-pass limit, three 9k-char chunks.
  const longText = () =>
    [paragraph("alpha", 6000), paragraph("middle", 6000), paragraph("omega", 6000)].join("\n\n");

  // ~200k chars: far past the chunk cap.
  const hugeText = () =>
    Array.from({ length: 40 }, (_, i) => paragraph(`p${i}`, 5000)).join("\n\n");

  it("summarizes short text in a single call containing the whole text", async () => {
    const prompts = mockChat();
    const text = [paragraph("alpha", 2000), paragraph("omega", 2000)].join("\n\n");

    const { summary } = await summarize(text);

    expect(summary).toBe("reply 1");
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain(text);
  });

  it("summarizes long text across its full length, then combines the parts", async () => {
    const prompts = mockChat();

    const { summary } = await summarize(longText());

    // Every part of the source reaches the model, including the tail that the
    // old 12k-char truncation dropped.
    const mapPrompts = prompts.slice(0, -1);
    expect(mapPrompts.length).toBeGreaterThan(1);
    for (const tag of ["alpha", "middle", "omega"]) {
      expect(mapPrompts.some((p) => p.includes(`Sentence about ${tag}.`))).toBe(true);
    }
    // The final call combines every partial summary, and its reply is returned.
    const reducePrompt = prompts[prompts.length - 1];
    mapPrompts.forEach((_, i) => expect(reducePrompt).toContain(`reply ${i + 1}`));
    expect(summary).toBe(`reply ${prompts.length}`);
  });

  it("applies tone/focus/format to the combined summary and focus to each part", async () => {
    const prompts = mockChat();
    const settings: SummarySettings = {
      ...DEFAULT_SUMMARY_SETTINGS,
      detailLevel: 0,
      tone: "formal",
      focus: "key-facts",
      format: "bullets",
    };

    await summarize(longText(), settings);

    const reducePrompt = prompts[prompts.length - 1];
    expect(reducePrompt).toContain("very brief 1-2 sentence summary");
    expect(reducePrompt).toContain("Use formal, professional language.");
    expect(reducePrompt).toContain("Use bullet points");
    for (const p of prompts) {
      expect(p).toContain("Focus on extracting key facts and data points.");
    }
  });

  it("applies a custom prompt to the combined part summaries", async () => {
    const prompts = mockChat();
    const settings = { ...DEFAULT_SUMMARY_SETTINGS, customPrompt: "TL;DR this: {text} END" };

    await summarize(longText(), settings);

    const reducePrompt = prompts[prompts.length - 1];
    expect(reducePrompt.startsWith("TL;DR this: ")).toBe(true);
    expect(reducePrompt.endsWith(" END")).toBe(true);
    expect(reducePrompt).toContain("reply 1");
  });

  it("inserts text containing $ patterns into a custom prompt verbatim", async () => {
    const prompts = mockChat();
    const text = "Prices rose $& fell $1 and then $$ ".repeat(10).trim();

    await summarize(text, { ...DEFAULT_SUMMARY_SETTINGS, customPrompt: "Sum: {text}" });

    expect(prompts[0]).toBe(`Sum: ${text}`);
  });

  it("reports one progress step per pass, then ready", async () => {
    mockChat();
    const single: SummarizationProgress[] = [];
    const multi: SummarizationProgress[] = [];

    await summarize(paragraph("short", 500), DEFAULT_SUMMARY_SETTINGS, (p) => single.push(p));
    await summarize(longText(), DEFAULT_SUMMARY_SETTINGS, (p) => multi.push(p));

    expect(single).toEqual([
      { status: "summarizing", pass: 1, totalPasses: 1 },
      { status: "ready" },
    ]);
    // 18k chars in 9k chunks with overlap → 3 parts + 1 combine.
    expect(multi).toEqual([
      { status: "summarizing", pass: 1, totalPasses: 4 },
      { status: "summarizing", pass: 2, totalPasses: 4 },
      { status: "summarizing", pass: 3, totalPasses: 4 },
      { status: "summarizing", pass: 4, totalPasses: 4 },
      { status: "ready" },
    ]);
  });

  it("caps the number of calls for very large input and reports partial coverage", async () => {
    const prompts = mockChat();

    // 40 paragraphs of ~5k chars, one per chunk; only the first 8 are read.
    const { coverage } = await summarize(hugeText());

    // 8 parts + 1 combine, however long the input.
    expect(prompts).toHaveLength(9);
    expect(prompts.some((p) => p.includes("Sentence about p7."))).toBe(true);
    expect(prompts.some((p) => p.includes("Sentence about p8."))).toBe(false);
    // So the caller can tell the user the summary covers only ~8/40 of the text.
    expect(coverage).toBeCloseTo(0.2, 2);
  });

  it("reports full coverage whenever all of the text was read", async () => {
    mockChat();

    expect((await summarize(paragraph("short", 500))).coverage).toBe(1);
    expect((await summarize(longText())).coverage).toBe(1);
  });

  it("keeps the combine prompt within the single-pass budget when parts run long", async () => {
    // A model that ignores the per-part word limit and rambles.
    const prompts = mockChat((n) => `part ${n} `.repeat(3000));

    await summarize(hugeText());

    expect(prompts).toHaveLength(9);
    expect(prompts[8].length).toBeLessThan(13000);
    for (let n = 1; n <= 8; n++) expect(prompts[8]).toContain(`part ${n} `);
  });

  it("flags a summary the model cut off at its output limit", async () => {
    mockChat(() => ({ content: "The article argues that", finishReason: "length" }));

    const result = await summarize(paragraph("short", 500));

    expect(result).toEqual({ summary: "The article argues that", coverage: 1, cutOff: true });
  });

  it("flags the summary when any part summary was cut off", async () => {
    // Call 2 is the second part; the combine call finishes normally.
    mockChat((n) => (n === 2 ? { content: `reply ${n}`, finishReason: "length" } : `reply ${n}`));

    const { cutOff } = await summarize(longText());

    expect(cutOff).toBe(true);
  });

  it("does not flag summaries that finished normally", async () => {
    mockChat();

    expect((await summarize(paragraph("short", 500))).cutOff).toBe(false);
    expect((await summarize(longText())).cutOff).toBe(false);
  });

  it("rejects empty or whitespace-only text without calling the provider", async () => {
    const prompts = mockChat();

    await expect(summarize("")).rejects.toThrow(/no text/i);
    await expect(summarize("  \n\n \t ")).rejects.toThrow(/no text/i);
    expect(prompts).toHaveLength(0);
  });
});

describe("summarizeText rate limits", () => {
  const ENDPOINT = "https://x/v1/chat/completions";
  const groqLimit = (seconds: string) => ({
    rateLimited: {
      message: `Rate limit reached for model \`qwen/qwen3-32b\` on tokens per minute (TPM): Limit 6000, Used 5800, Requested 2400. Please try again in ${seconds}.`,
    },
  });

  // Fake endpoint answering call N with replies[N-1] (a string is a normal
  // reply, an object a 429). Records each request's time and max_tokens.
  function mockSequence(replies: Array<string | { rateLimited: { message: string; retryAfter?: string } }>) {
    const calls: Array<{ at: number; maxTokens: number }> = [];
    global.fetch = jest.fn(async (_url: unknown, init?: { body?: string }) => {
      const body = JSON.parse(init?.body ?? "{}");
      calls.push({ at: Date.now(), maxTokens: body.max_tokens });
      const r = replies[calls.length - 1] ?? `reply ${calls.length}`;
      if (typeof r !== "string") {
        return {
          ok: false,
          status: 429,
          statusText: "Too Many Requests",
          headers: { get: (n: string) => (n.toLowerCase() === "retry-after" ? r.rateLimited.retryAfter ?? null : null) },
          json: async () => ({ error: { message: r.rateLimited.message } }),
        };
      }
      return {
        ok: true,
        status: 200,
        statusText: "OK",
        headers: { get: () => null },
        json: async () => ({ choices: [{ message: { content: r }, finish_reason: "stop" }] }),
      };
    }) as unknown as typeof fetch;
    return calls;
  }

  // Run a summary to completion under fake timers, so waits take no real time
  // but are still observable through Date.now().
  async function run(promise: Promise<unknown>) {
    const settled = promise.then(
      (value) => ({ value }),
      (error: unknown) => ({ error })
    );
    await jest.runAllTimersAsync();
    const result = await settled;
    if ("error" in result) throw result.error;
    return result.value;
  }

  const summarize = (text: string, onProgress?: (p: SummarizationProgress) => void) =>
    summarizeText(text, DEFAULT_SUMMARY_SETTINGS, "custom", "", "m", onProgress, ENDPOINT);

  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("waits for the provider's retry-after header, then retries", async () => {
    const calls = mockSequence([{ rateLimited: { message: "slow down", retryAfter: "7" } }, "the summary"]);

    const result = await run(summarize("Some short article text."));

    expect(result).toMatchObject({ summary: "the summary" });
    expect(calls).toHaveLength(2);
    expect(calls[1].at - calls[0].at).toBeGreaterThanOrEqual(7000);
  });

  it("reads the wait from Groq's 'try again in' message when there is no header", async () => {
    const calls = mockSequence([groqLimit("1m2.5s"), "the summary"]);

    await run(summarize("Some short article text."));

    expect(calls[1].at - calls[0].at).toBeGreaterThanOrEqual(62500);
  });

  it("reads Gemini's 'retry in' hint", async () => {
    const calls = mockSequence([
      { rateLimited: { message: "You exceeded your current quota. Please retry in 41.5s." } },
      "the summary",
    ]);

    await run(summarize("Some short article text."));

    expect(calls[1].at - calls[0].at).toBeGreaterThanOrEqual(41500);
  });

  it("retries a part of a long article without restarting the parts already done", async () => {
    const text = [paragraph("alpha", 6000), paragraph("middle", 6000), paragraph("omega", 6000)].join("\n\n");
    // Call 2 (the second part) is rejected once; everything else succeeds.
    const calls = mockSequence(["part one", groqLimit("12.3s"), "part two", "part three", "combined"]);

    const result = await run(summarize(text));

    expect(result).toMatchObject({ summary: "combined" });
    expect(calls).toHaveLength(5);
  });

  it("reports the wait as progress, then resumes summarizing", async () => {
    mockSequence([groqLimit("4s"), "the summary"]);
    const progress: SummarizationProgress[] = [];

    await run(summarize("Some short article text.", (p) => progress.push(p)));

    expect(progress).toEqual([
      { status: "summarizing", pass: 1, totalPasses: 1 },
      { status: "waiting", seconds: 4, pass: 1, totalPasses: 1 },
      { status: "summarizing", pass: 1, totalPasses: 1 },
      { status: "ready" },
    ]);
  });

  it("gives up at once when the wait is too long to sit through (e.g. a daily cap)", async () => {
    const calls = mockSequence([groqLimit("2h0m10s")]);

    await expect(run(summarize("Some short article text."))).rejects.toThrow(/try again in 2h0m10s/);
    expect(calls).toHaveLength(1);
  });

  it("gives up after repeated rate limits on the same call", async () => {
    const calls = mockSequence(Array.from({ length: 10 }, () => groqLimit("5s")));

    await expect(run(summarize("Some short article text."))).rejects.toThrow(/rate limit/i);
    expect(calls.length).toBeLessThan(10);
  });

  it("does not retry other errors", async () => {
    global.fetch = jest.fn(async () => ({
      ok: false,
      status: 400,
      statusText: "Bad Request",
      headers: { get: () => null },
      json: async () => ({ error: { message: "bad model" } }),
    })) as unknown as typeof fetch;

    await expect(run(summarize("Some short article text."))).rejects.toThrow("bad model");
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });
});

describe("summarizeText output-token cap", () => {
  it("asks Groq for a smaller output budget, since Groq counts it against the per-minute limit", async () => {
    const maxTokens: Record<string, number> = {};
    global.fetch = jest.fn(async (url: string, init?: { body?: string }) => {
      maxTokens[url] = JSON.parse(init?.body ?? "{}").max_tokens;
      return {
        ok: true,
        status: 200,
        statusText: "OK",
        headers: { get: () => null },
        json: async () => ({ choices: [{ message: { content: "s" }, finish_reason: "stop" }] }),
      };
    }) as unknown as typeof fetch;

    await summarizeText("text", DEFAULT_SUMMARY_SETTINGS, "groq", "k", "m");
    await summarizeText("text", DEFAULT_SUMMARY_SETTINGS, "gemini", "k", "m");

    const groq = maxTokens["https://api.groq.com/openai/v1/chat/completions"];
    const gemini = maxTokens["https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"];
    expect(groq).toBeLessThanOrEqual(2048);
    expect(gemini).toBeGreaterThan(groq);
  });
});

describe("summaryProgressLabel", () => {
  const t = ((key: string, params?: object) =>
    params ? `${key} ${JSON.stringify(params)}` : key) as unknown as TFunction;

  it("shows the fallback for a single pass or no progress yet", () => {
    expect(summaryProgressLabel(t, null, "fallback")).toBe("fallback");
    expect(summaryProgressLabel(t, { status: "summarizing", pass: 1, totalPasses: 1 }, "fallback")).toBe(
      "fallback"
    );
  });

  it("shows the step for multi-pass summaries", () => {
    expect(summaryProgressLabel(t, { status: "summarizing", pass: 2, totalPasses: 4 }, "fallback")).toBe(
      'common.summaryStep {"pass":2,"total":4}'
    );
  });

  it("shows the rate-limit wait", () => {
    expect(
      summaryProgressLabel(t, { status: "waiting", seconds: 12, pass: 2, totalPasses: 4 }, "fallback")
    ).toBe('common.summaryRateLimited {"seconds":12}');
  });
});

describe("chunkText", () => {
  it("returns no chunks for empty or whitespace-only text", () => {
    expect(chunkText("", 100, 10)).toEqual([]);
    expect(chunkText(" \n\n\t ", 100, 10)).toEqual([]);
  });

  it("returns short text as a single chunk", () => {
    expect(chunkText("  One paragraph.\n\nTwo paragraph.  ", 100, 10)).toEqual([
      "One paragraph.\n\nTwo paragraph.",
    ]);
  });

  it("breaks between paragraphs, never inside one that fits", () => {
    const paras = ["a", "b", "c", "d"].map((t) => paragraph(t, 40)); // 53 chars each
    const chunks = chunkText(paras.join("\n\n"), 110, 0);

    expect(chunks).toEqual([`${paras[0]}\n\n${paras[1]}`, `${paras[2]}\n\n${paras[3]}`]);
  });

  it("splits an over-long paragraph at sentence boundaries", () => {
    const sentences = ["First sentence here.", "Second one follows!", "Third is a question?"];
    const chunks = chunkText(sentences.join(" "), 45, 0);

    expect(chunks).toEqual(["First sentence here. Second one follows!", "Third is a question?"]);
  });

  it("splits an over-long sentence at word boundaries", () => {
    const chunks = chunkText("aaaa bbbb cccc dddd eeee", 10, 0);
    expect(chunks).toEqual(["aaaa bbbb", "cccc dddd", "eeee"]);
  });

  it("repeats the previous chunk's last paragraph when it fits the overlap", () => {
    const paras = ["a", "b", "c"].map((t) => paragraph(t, 30)); // 35 chars each
    const chunks = chunkText(paras.join("\n\n"), 75, 35);

    expect(chunks).toEqual([`${paras[0]}\n\n${paras[1]}`, `${paras[1]}\n\n${paras[2]}`]);
  });

  it("repeats the end of a paragraph too long to overlap whole", () => {
    const paras = ["a", "b", "c"].map((t) => paragraph(t, 40)); // 53 chars each
    const chunks = chunkText(paras.join("\n\n"), 110, 20);

    expect(chunks).toEqual([
      `${paras[0]}\n\n${paras[1]}`,
      // Up to 20 chars of b's end, starting on a word boundary.
      `b. Sentence about b.\n\n${paras[2]}`,
    ]);
  });

  it("keeps every chunk within the limit and loses no text", () => {
    const text = Array.from({ length: 30 }, (_, i) =>
      paragraph(`t${i}`, 50 + ((i * 37) % 300))
    ).join("\n\n");
    const chunks = chunkText(text, 400, 80);

    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(400);
    for (let i = 0; i < 30; i++) {
      expect(chunks.some((c) => c.includes(`Sentence about t${i}.`))).toBe(true);
    }
    expect(chunks[chunks.length - 1]).toContain("Sentence about t29.");
  });
});

describe("coveragePercent", () => {
  it("rounds down so partial coverage is never overstated, but is at least 1", () => {
    expect(coveragePercent(1)).toBe(100);
    expect(coveragePercent(0.999)).toBe(99);
    expect(coveragePercent(0.345)).toBe(34);
    expect(coveragePercent(0.001)).toBe(1);
  });
});

describe("buildSummaryMeta", () => {
  const base = { model: "m", provider: "groq", detailLevel: 3 as const, cutOff: false };

  it("records partial coverage so the summary can be flagged when viewed later", () => {
    const meta = buildSummaryMeta({ ...base, coverage: 0.2 }, new Date("2026-01-02T03:04:05Z"));
    expect(meta).toEqual({
      model: "m",
      provider: "groq",
      generatedAt: "2026-01-02T03:04:05.000Z",
      detailLevel: 3,
      coverage: 0.2,
    });
  });

  it("records a cut-off summary, and omits the flag otherwise", () => {
    const at = new Date("2026-01-02T03:04:05Z");
    expect(buildSummaryMeta({ ...base, coverage: 1, cutOff: true }, at)).toMatchObject({
      cutOff: true,
    });
    expect(buildSummaryMeta({ ...base, coverage: 1 }, at)).not.toHaveProperty("cutOff");
  });

  it("omits coverage when the summary covers the whole text", () => {
    const meta = buildSummaryMeta({ ...base, coverage: 1 }, new Date("2026-01-02T03:04:05Z"));
    expect(meta).not.toHaveProperty("coverage");
  });
});

describe("summaryWarnings", () => {
  // Stub translator: echoes the key and its params, so tests see which
  // warnings were chosen without depending on the English wording.
  const t = ((key: string, params?: object) =>
    params ? `${key} ${JSON.stringify(params)}` : key) as unknown as TFunction;

  it("is empty for a complete summary, or one with no recorded completeness", () => {
    expect(summaryWarnings(t, { coverage: 1, cutOff: false })).toEqual([]);
    expect(summaryWarnings(t, {})).toEqual([]);
  });

  it("warns with the covered percentage when only the start was read", () => {
    expect(summaryWarnings(t, { coverage: 0.2 })).toEqual([
      'common.summaryPartialCoverage {"percent":20}',
    ]);
  });

  it("warns when the model was cut off, alongside partial coverage", () => {
    expect(summaryWarnings(t, { cutOff: true })).toEqual(["common.summaryCutOff"]);
    expect(summaryWarnings(t, { coverage: 0.5, cutOff: true })).toEqual([
      'common.summaryPartialCoverage {"percent":50}',
      "common.summaryCutOff",
    ]);
  });
});
