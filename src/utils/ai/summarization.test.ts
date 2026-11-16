import {
  chunkText,
  DEFAULT_SUMMARY_SETTINGS,
  fetchAvailableModels,
  pickDefaultModel,
  summarizeText,
  type SummarizationProgress,
  type SummarySettings,
} from "./summarization";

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

describe("summarizeText", () => {
  const ENDPOINT = "https://x/v1/chat/completions";

  // Fake chat endpoint: records every prompt and answers each call with
  // "reply N" (1-based), so tests can see which call produced the result.
  function mockChat() {
    const prompts: string[] = [];
    global.fetch = jest.fn(async (_url: unknown, init?: { body?: string }) => {
      const body = JSON.parse(init?.body ?? "{}");
      prompts.push(body.messages[0].content);
      return {
        ok: true,
        status: 200,
        statusText: "OK",
        json: async () => ({ choices: [{ message: { content: `reply ${prompts.length}` } }] }),
      };
    }) as unknown as typeof fetch;
    return prompts;
  }

  // A paragraph of roughly `chars` characters, tagged so tests can tell where
  // in the source a prompt's text came from.
  function paragraph(tag: string, chars: number): string {
    const sentence = `Sentence about ${tag}. `;
    return sentence.repeat(Math.ceil(chars / sentence.length)).trim();
  }

  const summarize = (
    text: string,
    settings: SummarySettings = DEFAULT_SUMMARY_SETTINGS,
    onProgress?: (p: SummarizationProgress) => void,
  ) => summarizeText(text, settings, "custom", "", "m", onProgress, ENDPOINT);

  it("summarizes short text in a single call containing the whole text", async () => {
    const prompts = mockChat();
    const text = [paragraph("alpha", 2000), paragraph("omega", 2000)].join("\n\n");

    const summary = await summarize(text);

    expect(summary).toBe("reply 1");
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain(text);
  });

  it("summarizes long text across its full length, then combines the parts", async () => {
    const prompts = mockChat();
    const text = [
      paragraph("alpha", 6000),
      paragraph("middle", 6000),
      paragraph("omega", 6000),
    ].join("\n\n");

    const summary = await summarize(text);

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

  const longText = () =>
    [paragraph("alpha", 6000), paragraph("middle", 6000), paragraph("omega", 6000)].join("\n\n");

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

  it("caps the number of calls for very large input", async () => {
    const prompts = mockChat();
    const huge = Array.from({ length: 40 }, (_, i) => paragraph(`p${i}`, 5000)).join("\n\n");

    await summarize(huge);

    // 8 parts + 1 combine, however long the input.
    expect(prompts).toHaveLength(9);
    // The combine step is told the source was cut short, so the summary can say so.
    expect(prompts[8]).toMatch(/only the first part of the text/i);
  });

  it("rejects empty or whitespace-only text without calling the provider", async () => {
    const prompts = mockChat();

    await expect(summarize("")).rejects.toThrow(/no text/i);
    await expect(summarize("  \n\n \t ")).rejects.toThrow(/no text/i);
    expect(prompts).toHaveLength(0);
  });
});

describe("chunkText", () => {
  const para = (tag: string, chars: number) => {
    const sentence = `Words of ${tag}. `;
    return sentence.repeat(Math.ceil(chars / sentence.length)).trim();
  };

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
    const paras = ["a", "b", "c", "d"].map((t) => para(t, 40));
    const chunks = chunkText(paras.join("\n\n"), 100, 0);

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

  it("repeats the previous chunk's tail at the start of the next", () => {
    const paras = ["a", "b", "c"].map((t) => para(t, 30));
    const chunks = chunkText(paras.join("\n\n"), 75, 35);

    expect(chunks).toEqual([
      `${paras[0]}\n\n${paras[1]}`,
      `${paras[1]}\n\n${paras[2]}`,
    ]);
  });

  it("keeps every chunk within the limit and loses no text", () => {
    const text = Array.from({ length: 30 }, (_, i) => para(`t${i}`, 50 + ((i * 37) % 300))).join(
      "\n\n",
    );
    const chunks = chunkText(text, 400, 80);

    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(400);
    for (let i = 0; i < 30; i++) {
      expect(chunks.some((c) => c.includes(`Words of t${i}.`))).toBe(true);
    }
    expect(chunks[chunks.length - 1]).toContain("Words of t29.");
  });
});
