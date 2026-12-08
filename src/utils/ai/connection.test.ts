/**
 * Tests for the summarization connection (#170): one OpenAI-compatible
 * {base URL, key, model}, presets that only fill in the URL, keys and models
 * stored per URL, and migration from the old per-provider settings.
 */
import {
  CONNECTION_STORAGE_KEY,
  choosePreset,
  chatCompletionsUrl,
  connectionProblem,
  effectiveModel,
  getPreset,
  getSummaryConnection,
  modelsUrl,
  normalizeBaseUrl,
  presetForUrl,
  setSummaryApiKey,
  setSummaryBaseUrl,
  setSummaryModel,
} from "./connection";

const GEMINI = "https://generativelanguage.googleapis.com/v1beta/openai";
const OPENAI = "https://api.openai.com/v1";
const OPENROUTER = "https://openrouter.ai/api/v1";
const GROQ = "https://api.groq.com/openai/v1";
const LOCAL = "http://localhost:8080/v1";

function installLocalStorage(initial: Record<string, string> = {}) {
  const store = new Map(Object.entries(initial));
  (globalThis as { localStorage?: Storage }).localStorage = {
    get length() {
      return store.size;
    },
    key: (i: number) => [...store.keys()][i] ?? null,
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
  } as unknown as Storage;
  return store;
}

// A cookie jar that behaves like document.cookie: reads return every live
// cookie, writes set one cookie, and an `expires` in the past deletes it.
function installCookies(initial: Record<string, string> = {}) {
  const jar = new Map(Object.entries(initial));
  (globalThis as { document?: unknown }).document = {
    get cookie() {
      return [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
    },
    set cookie(raw: string) {
      const [pair, ...attrs] = raw.split(";");
      const [name, ...rest] = pair.split("=");
      const expired = attrs.some(
        (a) =>
          a.trim().toLowerCase().startsWith("expires=") &&
          new Date(a.split("=")[1]) < new Date(),
      );
      if (expired) jar.delete(name.trim());
      else jar.set(name.trim(), rest.join("="));
    },
  };
  return jar;
}

afterEach(() => {
  delete (globalThis as { localStorage?: Storage }).localStorage;
  delete (globalThis as { document?: unknown }).document;
});

describe("normalizeBaseUrl", () => {
  it("accepts a base URL or a full endpoint URL and returns the base", () => {
    expect(normalizeBaseUrl(" https://x.example/v1/ ")).toBe(
      "https://x.example/v1",
    );
    expect(normalizeBaseUrl("https://x.example/v1/chat/completions")).toBe(
      "https://x.example/v1",
    );
    expect(normalizeBaseUrl("https://x.example/v1/chat/completions/")).toBe(
      "https://x.example/v1",
    );
    expect(normalizeBaseUrl("https://x.example/v1/models")).toBe(
      "https://x.example/v1",
    );
    expect(normalizeBaseUrl("")).toBe("");
  });

  it("builds the chat-completions and models URLs from the base", () => {
    expect(chatCompletionsUrl(GROQ)).toBe(`${GROQ}/chat/completions`);
    expect(modelsUrl(GROQ)).toBe(`${GROQ}/models`);
  });
});

describe("presetForUrl", () => {
  it("matches a preset's own URL", () => {
    expect(presetForUrl(GEMINI)).toBe("gemini");
    expect(presetForUrl(`${OPENROUTER}/`)).toBe("openrouter");
    expect(presetForUrl(`${OPENAI}/chat/completions`)).toBe("openai");
  });

  it("treats loopback, private-network and tailnet hosts as a local server", () => {
    for (const url of [
      LOCAL,
      "http://127.0.0.1:11434/v1",
      "http://192.168.1.20:8080/v1",
      "http://10.0.0.5/v1",
      "http://172.20.1.1/v1",
      "http://box.local:8080/v1",
      "https://lute.wolf-typhon.ts.net/v1",
      "http://[::1]:8080/v1",
    ]) {
      expect(presetForUrl(url)).toBe("local");
    }
  });

  it("is 'other' for any other URL, or none", () => {
    expect(presetForUrl(GROQ)).toBe("other");
    expect(presetForUrl("https://my-worker.workers.dev/v1")).toBe("other");
    expect(presetForUrl("")).toBe("other");
    expect(presetForUrl("not a url")).toBe("other");
  });
});

describe("getSummaryConnection", () => {
  it("defaults a new user to the Gemini preset", () => {
    installLocalStorage();
    installCookies();

    expect(getSummaryConnection()).toEqual({
      preset: "gemini",
      baseUrl: GEMINI,
      apiKey: "",
      model: "",
    });
  });

  it("migrates a Groq user to a typed Groq URL, keeping key and model", () => {
    const store = installLocalStorage({
      "savr-summary-api-keys": JSON.stringify({
        groq: "gsk_1",
        gemini: "AIza_2",
      }),
      "savr-summary-models": JSON.stringify({ groq: "qwen/qwen3-32b" }),
    });
    const jar = installCookies({ "savr-summary-provider": "groq" });

    expect(getSummaryConnection()).toEqual({
      preset: "other",
      baseUrl: GROQ,
      apiKey: "gsk_1",
      model: "qwen/qwen3-32b",
    });
    // Keys for the providers they weren't using come along too.
    expect(choosePreset("gemini").apiKey).toBe("AIza_2");
    // The old per-provider records (one of them holding keys) are gone.
    expect(store.has("savr-summary-api-keys")).toBe(false);
    expect(store.has("savr-summary-models")).toBe(false);
    expect(jar.has("savr-summary-provider")).toBe(false);
  });

  it("migrates a custom provider's full endpoint URL and its legacy model cookie", () => {
    installLocalStorage();
    const jar = installCookies({
      "savr-summary-provider": "custom",
      "savr-summary-custom-base-url": encodeURIComponent(
        "http://localhost:11434/v1/chat/completions",
      ),
      "savr-summary-model": "llama3.2",
    });

    expect(getSummaryConnection()).toEqual({
      preset: "local",
      baseUrl: "http://localhost:11434/v1",
      apiKey: "",
      model: "llama3.2",
    });
    expect(jar.has("savr-summary-custom-base-url")).toBe(false);
    expect(jar.has("savr-summary-model")).toBe(false);
  });

  it("migrates only once", () => {
    installLocalStorage();
    const jar = installCookies({ "savr-summary-provider": "openai" });
    expect(getSummaryConnection().baseUrl).toBe(OPENAI);

    jar.set("savr-summary-provider", "groq");
    expect(getSummaryConnection().baseUrl).toBe(OPENAI);
  });
});

describe("editing the connection", () => {
  beforeEach(() => {
    installLocalStorage();
    installCookies();
  });

  it("keeps a key and model per URL, so switching presets restores them", () => {
    setSummaryApiKey("AIza_gem");
    setSummaryModel("gemini-flash-lite-latest");

    const openai = choosePreset("openai");
    expect(openai).toEqual({
      preset: "openai",
      baseUrl: OPENAI,
      apiKey: "",
      model: "",
    });
    setSummaryApiKey("sk_oai");

    expect(choosePreset("gemini")).toEqual({
      preset: "gemini",
      baseUrl: GEMINI,
      apiKey: "AIza_gem",
      model: "gemini-flash-lite-latest",
    });
    expect(choosePreset("openai").apiKey).toBe("sk_oai");
  });

  it("persists the chosen connection across reloads", () => {
    choosePreset("openrouter");
    setSummaryApiKey("sk-or");
    expect(getSummaryConnection()).toMatchObject({
      preset: "openrouter",
      baseUrl: OPENROUTER,
      apiKey: "sk-or",
    });
  });

  it("derives the preset from a typed URL", () => {
    expect(setSummaryBaseUrl(`${OPENAI}/chat/completions`)).toMatchObject({
      preset: "openai",
      baseUrl: OPENAI,
    });
    expect(setSummaryBaseUrl(GROQ)).toMatchObject({
      preset: "other",
      baseUrl: GROQ,
    });
    expect(setSummaryBaseUrl("http://localhost:11434/v1")).toMatchObject({
      preset: "local",
    });
  });

  it("keeps the key when a typed URL is corrected on the same host, never across hosts", () => {
    setSummaryBaseUrl("https://api.groq.com/v1");
    setSummaryApiKey("gsk");

    expect(setSummaryBaseUrl(GROQ).apiKey).toBe("gsk");
    expect(setSummaryBaseUrl("https://elsewhere.example/v1").apiKey).toBe("");
  });

  it("brings back the last typed URL when 'Other' or 'Local server' is chosen again", () => {
    setSummaryBaseUrl(GROQ);
    setSummaryApiKey("gsk");
    setSummaryBaseUrl("http://localhost:11434/v1");
    choosePreset("gemini");

    expect(choosePreset("other")).toMatchObject({
      baseUrl: GROQ,
      apiKey: "gsk",
    });
    expect(choosePreset("local")).toMatchObject({
      baseUrl: "http://localhost:11434/v1",
    });
  });

  it("starts 'Other' empty and 'Local server' at llama-server's default when nothing was typed", () => {
    expect(choosePreset("other")).toMatchObject({
      preset: "other",
      baseUrl: "",
    });
    expect(choosePreset("local")).toMatchObject({
      preset: "local",
      baseUrl: LOCAL,
    });
  });

  it("clears a key when it is emptied", () => {
    setSummaryApiKey("AIza");
    setSummaryApiKey("");
    expect(getSummaryConnection().apiKey).toBe("");
  });

  it("stores nothing secret under the connection record itself", () => {
    setSummaryApiKey("AIza_secret");
    expect(localStorage.getItem(CONNECTION_STORAGE_KEY)).not.toContain(
      "AIza_secret",
    );
  });
});

describe("connectionProblem", () => {
  it("needs a URL, then a key for presets that require one", () => {
    expect(
      connectionProblem({
        preset: "other",
        baseUrl: "",
        apiKey: "",
        model: "m",
      }),
    ).toBe("needsUrl");
    expect(
      connectionProblem({
        preset: "gemini",
        baseUrl: GEMINI,
        apiKey: "",
        model: "m",
      }),
    ).toBe("needsKey");
    expect(
      connectionProblem({
        preset: "gemini",
        baseUrl: GEMINI,
        apiKey: "k",
        model: "m",
      }),
    ).toBeNull();
  });

  it("needs a model when there's no saved one and no preset suggestion", () => {
    expect(
      connectionProblem({
        preset: "other",
        baseUrl: GROQ,
        apiKey: "k",
        model: "",
      }),
    ).toBe("needsModel");
    // Gemini suggests a model even before the list is fetched.
    expect(
      connectionProblem({
        preset: "gemini",
        baseUrl: GEMINI,
        apiKey: "k",
        model: "",
      }),
    ).toBeNull();
  });

  it("lets local servers and typed URLs run without a key", () => {
    expect(
      connectionProblem({
        preset: "local",
        baseUrl: LOCAL,
        apiKey: "",
        model: "m",
      }),
    ).toBeNull();
    expect(
      connectionProblem({
        preset: "other",
        baseUrl: GROQ,
        apiKey: "",
        model: "m",
      }),
    ).toBeNull();
  });
});

describe("effectiveModel", () => {
  it("uses the saved model, else the preset's first suggestion", () => {
    expect(
      effectiveModel({
        preset: "gemini",
        baseUrl: GEMINI,
        apiKey: "",
        model: "mine",
      }),
    ).toBe("mine");
    expect(
      effectiveModel({
        preset: "gemini",
        baseUrl: GEMINI,
        apiKey: "",
        model: "",
      }),
    ).toBe(getPreset("gemini").preferredModels?.[0]);
    expect(
      effectiveModel({ preset: "other", baseUrl: GROQ, apiKey: "", model: "" }),
    ).toBe("");
  });
});
