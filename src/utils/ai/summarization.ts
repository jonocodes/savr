// Summarization via any OpenAI-compatible chat-completions endpoint.
//
// Groq, OpenAI, Gemini (via its OpenAI-compat endpoint), OpenRouter, and local
// servers such as llama.cpp's llama-server, Ollama, LM Studio and vLLM all speak
// the same POST /chat/completions shape. That means a single call path plus a
// table of endpoints covers all of them — adding a provider is a data edit here,
// not new code. The "custom" provider lets the user point at any base URL and
// type a model name by hand (e.g. a local llama-server or a self-hosted model).
import { getSummaryModelForProvider, getSummarySettingsFromCookie } from "../cookies";
import { getAppLanguage } from "../../i18n";
import type { SummaryMeta } from "../../../lib/src/models";
import type { TFunction } from "i18next";

// Provider ids are open-ended now that providers are just data, so this is a
// plain string alias rather than a closed union.
export type SummaryProvider = string;

export type SummaryProviderConfig = {
  id: SummaryProvider;
  name: string;
  // Full OpenAI-compatible chat-completions URL. Empty for custom providers,
  // where the user supplies the base URL at runtime.
  baseUrl: string;
  // Whether an API key is mandatory. Local servers usually don't need one.
  requiresApiKey: boolean;
  // Custom providers let the user type a base URL and model name freely instead
  // of picking from the model dropdown.
  isCustom?: boolean;
  // Hint shown under the API key field in preferences.
  apiKeyHint?: string;
  // Output-token cap sent as max_tokens, when the default doesn't suit the
  // provider (see MAX_OUTPUT_TOKENS).
  maxOutputTokens?: number;
  // Good summarization models, best first. Only used when the provider's live
  // model list actually contains them (see pickDefaultModel), so a retired
  // entry here is skipped rather than breaking anything.
  preferredModels?: string[];
};

export const PROVIDERS: SummaryProviderConfig[] = [
  {
    id: "groq",
    name: "Groq",
    baseUrl: "https://api.groq.com/openai/v1/chat/completions",
    requiresApiKey: true,
    apiKeyHint: "Get a free key at console.groq.com",
    // Groq counts the requested max_tokens against its per-minute token limit
    // (6k–8k TPM on the free tier), so the default 4096 plus a ~10k-char article
    // is rejected before the model runs. Summaries are capped at 800 words
    // (~1,100 tokens), so 2048 still leaves room.
    maxOutputTokens: 2048,
    preferredModels: ["qwen/qwen3-32b", "llama-3.3-70b-versatile", "llama-3.1-8b-instant"],
  },
  {
    id: "openai",
    name: "OpenAI",
    baseUrl: "https://api.openai.com/v1/chat/completions",
    requiresApiKey: true,
    apiKeyHint: "Get a key at platform.openai.com",
    preferredModels: ["gpt-5-mini", "gpt-4.1-mini", "gpt-4o-mini"],
  },
  {
    id: "gemini",
    name: "Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    requiresApiKey: true,
    apiKeyHint: "Get a key at aistudio.google.com/apikey",
    preferredModels: ["gemini-flash-latest", "gemini-2.5-flash", "gemini-2.0-flash"],
  },
  {
    id: "custom",
    name: "Local / Custom",
    baseUrl: "",
    requiresApiKey: false,
    isCustom: true,
    apiKeyHint: "Optional — most local servers don't need a key",
  },
];

export function getProviderConfig(provider: SummaryProvider): SummaryProviderConfig | undefined {
  return PROVIDERS.find((p) => p.id === provider);
}

/**
 * Resolve the chat-completions endpoint for a provider. For custom providers the
 * URL comes from the caller (user-supplied); for built-ins it comes from the
 * provider table.
 */
function resolveEndpoint(provider: SummaryProvider, baseUrlOverride?: string): string {
  const config = getProviderConfig(provider);
  const url = (config?.isCustom ? baseUrlOverride : config?.baseUrl)?.trim();
  if (!url) {
    throw new Error(`No API endpoint configured for provider "${provider}"`);
  }
  return url;
}

// Detail level options (0-4)
export const DETAIL_LEVELS = ["Brief", "Concise", "Moderate", "Detailed", "Comprehensive"] as const;
export type DetailLevel = 0 | 1 | 2 | 3 | 4;

// Tone options
export const TONE_OPTIONS = [
  { value: "neutral", label: "Neutral" },
  { value: "formal", label: "Formal" },
  { value: "casual", label: "Casual" },
  { value: "technical", label: "Technical" },
] as const;
export type ToneOption = (typeof TONE_OPTIONS)[number]["value"];

// Focus options
export const FOCUS_OPTIONS = [
  { value: "general", label: "General" },
  { value: "key-facts", label: "Key Facts" },
  { value: "action-items", label: "Action Items" },
  { value: "themes", label: "Main Themes" },
  { value: "arguments", label: "Arguments" },
] as const;
export type FocusOption = (typeof FOCUS_OPTIONS)[number]["value"];

// Format options
export const FORMAT_OPTIONS = [
  { value: "paragraphs", label: "Paragraphs" },
  { value: "bullets", label: "Bullet Points" },
] as const;
export type FormatOption = (typeof FORMAT_OPTIONS)[number]["value"];

// Summary settings
export interface SummarySettings {
  detailLevel: DetailLevel;
  tone: ToneOption;
  focus: FocusOption;
  format: FormatOption;
  customPrompt: string;
}

export const DEFAULT_SUMMARY_SETTINGS: SummarySettings = {
  detailLevel: 2,
  tone: "neutral",
  focus: "general",
  format: "paragraphs",
  customPrompt: "",
};

export function buildSummarySettings(): SummarySettings {
  const cookieSettings = getSummarySettingsFromCookie();
  return {
    ...DEFAULT_SUMMARY_SETTINGS,
    detailLevel: cookieSettings.detailLevel as SummarySettings["detailLevel"],
    tone: cookieSettings.tone as SummarySettings["tone"],
    focus: cookieSettings.focus as SummarySettings["focus"],
    format: cookieSettings.format as SummarySettings["format"],
    customPrompt: cookieSettings.customPrompt,
  };
}

// Long text takes several model calls (one per chunk, then one to combine);
// `pass` counts them, 1-based, out of `totalPasses`.
// While rate-limited, `waiting` gives the seconds until the pass is retried.
export type SummarizationProgress =
  | { status: "summarizing"; pass: number; totalPasses: number }
  | { status: "waiting"; seconds: number; pass: number; totalPasses: number }
  | { status: "ready" };

export type ProgressCallback = (progress: SummarizationProgress) => void;

// Shared by the single-pass, part and combine prompts, so the part summaries
// keep what the final summary will focus on.
const FOCUS_INSTRUCTIONS: Record<FocusOption, string> = {
  general: "",
  "key-facts": "Focus on extracting key facts and data points.",
  "action-items": "Focus on identifying action items and next steps.",
  themes: "Focus on identifying main themes and patterns.",
  arguments: "Focus on the main arguments and supporting evidence.",
};

/**
 * Build the single-pass summarization prompt based on settings
 */
export function buildPrompt(text: string, settings: SummarySettings): string {
  // If custom prompt is provided, use it (with {text} placeholder)
  if (settings.customPrompt.trim()) {
    return applyCustomPrompt(settings.customPrompt, text);
  }

  const parts = ["Summarize the following text.", ...styleInstructions(settings)];
  return `${parts.join(" ")}\n\nText:\n${text}\n\nSummary:`;
}

/**
 * Insert text into a custom prompt's {text} placeholder. Uses a replacer
 * function, not a string, which would interpret `$&`, `$1`, ... in the article
 * text as substitution patterns.
 */
function applyCustomPrompt(customPrompt: string, text: string): string {
  return customPrompt.replace("{text}", () => text);
}

/**
 * The detail/tone/focus/format/length/language instructions that shape the
 * final summary, shared by the single-pass prompt and the combine step.
 */
function styleInstructions(settings: SummarySettings): string[] {
  const detailInstructions: Record<DetailLevel, string> = {
    0: "Provide a very brief 1-2 sentence summary capturing only the core message.",
    1: "Provide a concise summary in 3-4 sentences covering the main points.",
    2: "Provide a moderate summary covering key points and some supporting details.",
    3: "Provide a detailed summary with main points, supporting details, and examples.",
    4: "Provide a comprehensive summary capturing all significant points, details, nuances, and examples.",
  };

  const toneInstructions: Record<ToneOption, string> = {
    neutral: "",
    formal: "Use formal, professional language.",
    casual: "Use casual, conversational language.",
    technical: "Use precise technical terminology.",
  };

  const formatInstruction =
    settings.format === "bullets"
      ? "Use bullet points to organize the information."
      : "Write in flowing paragraphs.";

  // A single flat ceiling, not a per-level target: detailInstructions above
  // already shapes length ("1-2 sentences" vs "comprehensive"). This just
  // stops the open-ended top end (Comprehensive) from running unbounded.
  const lengthCeiling = "Regardless of detail level, keep the summary under 800 words.";

  const languageInstruction = getAppLanguage() === "es" ? "Write the summary in Spanish." : "";

  return [
    detailInstructions[settings.detailLevel],
    toneInstructions[settings.tone],
    FOCUS_INSTRUCTIONS[settings.focus],
    formatInstruction,
    lengthCeiling,
    languageInstruction,
  ].filter(Boolean);
}

// --- Long text: chunk-and-reduce -------------------------------------------
//
// Text up to SINGLE_PASS_MAX_CHARS is summarized in one call. Longer text is
// split into chunks (map: summarize each part), then the part summaries are
// combined into one summary (reduce). This works with any OpenAI-compatible
// endpoint, whatever its context window, as long as it fits ~12k chars.

/** Longest text summarized in a single call (~3,000 tokens of English). */
const SINGLE_PASS_MAX_CHARS = 12000;
/** Largest chunk sent in one map call. */
const CHUNK_MAX_CHARS = 9000;
/** Text repeated from the end of one chunk at the start of the next, for context. */
const CHUNK_OVERLAP_CHARS = 400;
/**
 * Cap on map calls, so a huge input can't fan out without bound: at most
 * MAX_CHUNKS + 1 calls per summary (~70k chars, ~12k words, of source).
 */
const MAX_CHUNKS = 8;
/** Per-part word target given to the model (~1,200 chars). */
const PART_SUMMARY_MAX_WORDS = 200;
/**
 * Hard per-part limit, enforced by clipping, for models that ignore the word
 * target: MAX_CHUNKS of these keep the combine prompt within the single-pass
 * budget.
 */
const PART_SUMMARY_MAX_CHARS = 1400;

/** A run of source text, and the whitespace that joins it to the run before. */
type Piece = { text: string; separatorBefore: string };

/** Split an over-long run of text at whitespace (or hard, if there is none). */
function hardSplit(text: string, maxChars: number): string[] {
  const out: string[] = [];
  let rest = text.trim();
  while (rest.length > maxChars) {
    let cut = rest.lastIndexOf(" ", maxChars);
    if (cut <= 0) cut = maxChars;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}

/**
 * Break text into pieces no longer than maxChars: whole paragraphs where they
 * fit, else sentences, else whitespace-split runs. Paragraph breaks survive
 * reassembly via each piece's separatorBefore.
 */
function toPieces(text: string, maxChars: number): Piece[] {
  const pieces: Piece[] = [];
  for (const raw of text.split(/\n\s*\n/)) {
    const para = raw.trim();
    if (!para) continue;
    if (para.length <= maxChars) {
      pieces.push({ text: para, separatorBefore: "\n\n" });
      continue;
    }
    let separatorBefore = "\n\n";
    for (const sentence of para.split(/(?<=[.!?…])\s+/)) {
      for (const part of hardSplit(sentence, maxChars)) {
        pieces.push({ text: part, separatorBefore });
        separatorBefore = " ";
      }
    }
  }
  return pieces;
}

function joinPieces(pieces: Piece[]): string {
  return pieces.map((p, i) => (i === 0 ? p.text : p.separatorBefore + p.text)).join("");
}

/** The last maxChars (at most) of text, starting on a word boundary. */
function textTail(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const start = text.length - maxChars;
  if (/\s/.test(text[start - 1])) return text.slice(start);
  const nextSpace = text.slice(start).search(/\s/);
  return nextSpace === -1 ? "" : text.slice(start + nextSpace).trim();
}

/** Clip text to maxChars at a word boundary, marking the cut. */
function clipText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const cut = text.lastIndexOf(" ", maxChars - 1);
  return `${text.slice(0, cut > 0 ? cut : maxChars - 1).trimEnd()}…`;
}

/**
 * The pieces to repeat at the start of the next chunk: as many whole trailing
 * pieces as fit in overlapChars, or else the end of the last piece. Never the
 * whole previous chunk.
 */
function overlapPieces(previous: Piece[], overlapChars: number): Piece[] {
  const tail: Piece[] = [];
  for (let i = previous.length - 1; i > 0; i--) {
    if (joinPieces([previous[i], ...tail]).length > overlapChars) break;
    tail.unshift(previous[i]);
  }
  if (tail.length > 0) return tail;

  const last = previous[previous.length - 1];
  const fragment = textTail(last.text, overlapChars);
  return fragment && fragment !== last.text
    ? [{ text: fragment, separatorBefore: last.separatorBefore }]
    : [];
}

/**
 * Split text into chunks of at most maxChars, breaking on paragraph, then
 * sentence, then word boundaries. Each chunk after the first starts with up to
 * overlapChars of the previous chunk's end, for context. Empty or
 * whitespace-only text yields no chunks.
 */
export function chunkText(text: string, maxChars: number, overlapChars: number): string[] {
  const chunks: string[] = [];
  let current: Piece[] = [];

  for (const piece of toPieces(text, maxChars)) {
    if (current.length > 0 && joinPieces([...current, piece]).length > maxChars) {
      chunks.push(joinPieces(current));
      const overlap = overlapChars > 0 ? overlapPieces(current, overlapChars) : [];
      // Drop overlap, oldest first, until the new piece still fits beside it.
      while (overlap.length > 0 && joinPieces([...overlap, piece]).length > maxChars) {
        overlap.shift();
      }
      current = overlap;
    }
    current.push(piece);
  }
  if (current.length > 0) chunks.push(joinPieces(current));
  return chunks;
}

/** Map step: summarize one part of a longer text, to be combined later. */
function buildPartPrompt(
  chunk: string,
  index: number,
  total: number,
  settings: SummarySettings
): string {
  const parts = [
    `The following is part ${index + 1} of ${total} of a longer text.`,
    "Summarize this part so it can later be combined with summaries of the other parts.",
    "Keep its key points, facts, names and figures; do not add an introduction or conclusion.",
    FOCUS_INSTRUCTIONS[settings.focus],
    `Keep it under ${PART_SUMMARY_MAX_WORDS} words.`,
  ].filter(Boolean);
  return `${parts.join(" ")}\n\nText:\n${chunk}\n\nSummary of part ${index + 1}:`;
}

/**
 * Reduce step: combine the part summaries into one summary, applying the
 * user's settings (or their custom prompt, with {text} as the part summaries).
 */
function buildCombinePrompt(partSummaries: string[], settings: SummarySettings): string {
  const combined = partSummaries
    .map((s, i) => `Part ${i + 1}:\n${clipText(s, PART_SUMMARY_MAX_CHARS)}`)
    .join("\n\n");
  if (settings.customPrompt.trim()) {
    return applyCustomPrompt(settings.customPrompt, combined);
  }
  const parts = [
    "The following are summaries of consecutive parts of one longer text, in order.",
    "Combine them into a single summary of the whole text. Do not refer to the parts.",
    ...styleInstructions(settings),
  ];
  return `${parts.join(" ")}\n\nPart summaries:\n${combined}\n\nSummary:`;
}

/**
 * Flat output-token safety net for the /chat/completions call. This is not
 * meant to shape summary length — buildPrompt's word-count ceiling does that —
 * it only guards against a model ignoring that instruction and generating
 * without bound. Generous enough to leave headroom for "thinking" models
 * (e.g. Gemini 2.5) that spend part of the budget on reasoning before the
 * visible answer, but still well under common per-request output limits.
 */
const MAX_OUTPUT_TOKENS = 4096;

/**
 * Strip chain-of-thought that reasoning models (e.g. Qwen3 on Groq, DeepSeek-R1)
 * emit inline in the message content wrapped in <think>...</think> tags. Without
 * this the reasoning leaks into the summary. Handles multiple/multiline blocks
 * and cleans up any stray unpaired tags.
 */
function stripReasoning(content: string): string {
  return content
    .replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, "")
    .replace(/<\/?think(?:ing)?>/gi, "")
    .trim();
}

/** HTTP 429 from the provider, with how long it asked us to wait (if it said). */
class RateLimitError extends Error {
  constructor(
    message: string,
    readonly retryAfterSeconds: number | undefined
  ) {
    super(message);
    this.name = "RateLimitError";
  }
}

/** Longest rate-limit wait sat through; longer means a daily/monthly cap, so fail. */
const MAX_RATE_LIMIT_WAIT_SECONDS = 90;
/** Retries of one call after rate limits, before giving up. */
const MAX_RATE_LIMIT_RETRIES = 4;
/** Wait used when a 429 doesn't say how long to wait. */
const DEFAULT_RATE_LIMIT_WAIT_SECONDS = 10;

/**
 * Seconds to wait after a 429: the Retry-After header (seconds or HTTP date),
 * else a "try again in 1m2.5s" (Groq) or "retry in 41.5s" (Gemini) hint in the
 * message, else unknown.
 */
function retryAfterSeconds(header: string | null | undefined, message: string): number | undefined {
  if (header) {
    const seconds = Number(header);
    if (Number.isFinite(seconds)) return Math.max(0, seconds);
    const date = Date.parse(header);
    if (!Number.isNaN(date)) return Math.max(0, (date - Date.now()) / 1000);
  }
  const hint = /(?:try again|retry) in\s+((?:\d+h)?(?:\d+m)?(?:[\d.]+s)?)/i.exec(message)?.[1];
  if (hint) {
    const [, h = "0", m = "0", sec = "0"] = /^(?:(\d+)h)?(?:(\d+)m)?(?:([\d.]+)s)?$/.exec(hint) ?? [];
    const total = Number(h) * 3600 + Number(m) * 60 + Number(sec);
    if (total > 0) return total;
  }
  return undefined;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Run a model call, sitting through short rate-limit waits. Free tiers cap
 * tokens per minute, so a chunked summary's back-to-back calls can trip the
 * limit partway; waiting it out beats failing the whole summary. A wait over
 * MAX_RATE_LIMIT_WAIT_SECONDS (a daily cap) or too many retries rethrows.
 */
async function withRateLimitRetry<T>(
  call: () => Promise<T>,
  onWait: (seconds: number) => void,
  onResume: () => void
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await call();
    } catch (err) {
      if (!(err instanceof RateLimitError) || attempt >= MAX_RATE_LIMIT_RETRIES) throw err;
      const seconds = Math.ceil(err.retryAfterSeconds ?? DEFAULT_RATE_LIMIT_WAIT_SECONDS);
      if (seconds > MAX_RATE_LIMIT_WAIT_SECONDS) throw err;
      onWait(seconds);
      await sleep(seconds * 1000);
      onResume();
    }
  }
}

/** A model reply, and whether the model stopped early at its output limit. */
type ChatReply = { content: string; cutOff: boolean };

// finish_reason values meaning "stopped at max_tokens": "length" is the
// OpenAI-compatible value (OpenAI, Groq, Gemini's compat layer, llama.cpp,
// Ollama, vLLM); "max_tokens" is used by a few proxies.
const CUT_OFF_FINISH_REASONS = new Set(["length", "max_tokens"]);

/**
 * Call any OpenAI-compatible /chat/completions endpoint. The Authorization
 * header is omitted when no key is provided so local servers that don't require
 * auth (llama-server, Ollama, LM Studio, ...) work out of the box.
 */
async function callChatApi(
  endpoint: string,
  apiKey: string,
  model: string,
  prompt: string,
  maxTokens: number
): Promise<ChatReply> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  const res = await fetch(endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model,
      messages: [{ role: "user", content: prompt }],
      // `max_tokens` is the widely-supported field across OpenAI-compatible
      // endpoints (Groq, Gemini's compat layer, llama.cpp, Ollama, ...). Note
      // this caps *output* tokens, and "thinking" models such as Gemini 2.5
      // spend part of that budget on internal reasoning before the answer — so
      // it needs headroom or the visible summary gets truncated.
      max_tokens: maxTokens,
    }),
  });

  if (!res.ok) {
    const error = await res.json().catch(() => ({ error: { message: res.statusText } }));
    const message: string = error.error?.message || res.statusText;
    if (res.status === 429) {
      throw new RateLimitError(message, retryAfterSeconds(res.headers?.get("retry-after"), message));
    }
    throw new Error(message);
  }

  const data = await res.json();
  const choice = data.choices[0];
  return {
    content: stripReasoning(choice?.message?.content || ""),
    cutOff: CUT_OFF_FINISH_REASONS.has(choice?.finish_reason),
  };
}

/**
 * The outcome of summarizing, with what callers must tell the user about it,
 * since the summary itself won't say:
 * - `coverage`: 1 when the whole text was read, else the fraction read (from
 *   the start) because the text was too long to read in full.
 * - `cutOff`: the model hit its output limit on the final summary or on a part
 *   summary, so the summary may stop mid-way or be missing content.
 */
export type SummaryResult = {
  summary: string;
  coverage: number;
  cutOff: boolean;
};

/**
 * Coverage as a whole percentage for display: rounded down, so a partial
 * summary is never shown as covering more than it does, and at least 1.
 */
export function coveragePercent(coverage: number): number {
  return Math.max(1, Math.floor(coverage * 100));
}

/** What a summary may be missing: the subset of SummaryMeta/SummaryResult that matters here. */
export type SummaryCompleteness = { coverage?: number; cutOff?: boolean };

/**
 * The user-facing warnings for a summary that doesn't reflect the whole
 * article: based on only its start (text too long to read in full), and/or cut
 * off at the model's output limit. Empty when the summary is complete.
 */
/**
 * The status line shown while summarizing: the rate-limit wait, the step of a
 * multi-pass summary, or `fallback` for a single pass.
 */
export function summaryProgressLabel(
  t: TFunction,
  progress: SummarizationProgress | null,
  fallback: string
): string {
  if (progress?.status === "waiting") {
    return t("common.summaryRateLimited", { seconds: progress.seconds });
  }
  if (progress?.status === "summarizing" && progress.totalPasses > 1) {
    return t("common.summaryStep", { pass: progress.pass, total: progress.totalPasses });
  }
  return fallback;
}

export function summaryWarnings(t: TFunction, { coverage, cutOff }: SummaryCompleteness): string[] {
  const warnings: string[] = [];
  if (coverage !== undefined && coverage < 1) {
    warnings.push(t("common.summaryPartialCoverage", { percent: coveragePercent(coverage) }));
  }
  if (cutOff) {
    warnings.push(t("common.summaryCutOff"));
  }
  return warnings;
}

/**
 * Provenance to store alongside a summary. Partial coverage and cut-off output
 * are kept so the article screen can warn about them whenever it's shown.
 */
export function buildSummaryMeta(
  {
    model,
    provider,
    detailLevel,
    coverage,
    cutOff,
  }: {
    model: string;
    provider: SummaryProvider;
    detailLevel: DetailLevel;
    coverage: number;
    cutOff: boolean;
  },
  now: Date = new Date()
): SummaryMeta {
  return {
    model,
    provider,
    generatedAt: now.toISOString(),
    detailLevel,
    ...(coverage < 1 ? { coverage } : {}),
    ...(cutOff ? { cutOff } : {}),
  };
}

/**
 * Summarize article text using an OpenAI-compatible LLM API.
 *
 * @param baseUrl Endpoint override for custom providers (ignored for built-ins).
 */
export async function summarizeText(
  text: string,
  settings: SummarySettings,
  provider: SummaryProvider,
  apiKey: string,
  model: string,
  onProgress?: ProgressCallback,
  baseUrl?: string
): Promise<SummaryResult> {
  const source = text.trim();
  if (!source) {
    throw new Error("No text to summarize");
  }

  const endpoint = resolveEndpoint(provider, baseUrl);
  const maxTokens = getProviderConfig(provider)?.maxOutputTokens ?? MAX_OUTPUT_TOKENS;
  let cutOff = false;
  let pass = 1;
  let totalPasses = 1;
  const step = (n: number) => {
    pass = n;
    onProgress?.({ status: "summarizing", pass, totalPasses });
  };
  const askModel = async (prompt: string) => {
    const reply = await withRateLimitRetry(
      () => callChatApi(endpoint, apiKey, model, prompt, maxTokens),
      (seconds) => onProgress?.({ status: "waiting", seconds, pass, totalPasses }),
      () => step(pass)
    );
    cutOff ||= reply.cutOff;
    return reply.content;
  };

  let summary: string;
  let coverage = 1;
  if (source.length <= SINGLE_PASS_MAX_CHARS) {
    step(1);
    summary = await askModel(buildPrompt(source, settings));
  } else {
    const allChunks = chunkText(source, CHUNK_MAX_CHARS, CHUNK_OVERLAP_CHARS);
    const chunks = allChunks.slice(0, MAX_CHUNKS);
    if (chunks.length < allChunks.length) {
      const length = (list: string[]) => list.reduce((sum, c) => sum + c.length, 0);
      coverage = length(chunks) / length(allChunks);
    }
    totalPasses = chunks.length + 1;
    // Sequential, not parallel: free tiers (e.g. Groq) rate-limit bursts.
    const partSummaries: string[] = [];
    for (const [i, chunk] of chunks.entries()) {
      step(i + 1);
      partSummaries.push(await askModel(buildPartPrompt(chunk, i, chunks.length, settings)));
    }
    step(totalPasses);
    summary = await askModel(buildCombinePrompt(partSummaries, settings));
  }

  onProgress?.({ status: "ready" });

  return { summary: summary.trim(), coverage, cutOff };
}

/**
 * Test the API connection with a simple request.
 *
 * @param baseUrl Endpoint override for custom providers (ignored for built-ins).
 */
export async function testApiConnection(
  provider: SummaryProvider,
  apiKey: string,
  model: string,
  baseUrl?: string
): Promise<{ success: boolean; error?: string }> {
  try {
    const endpoint = resolveEndpoint(provider, baseUrl);
    const testPrompt = "Say 'API connection successful' in exactly those words.";
    // Give reasoning models headroom so the short reply isn't eaten by thinking.
    await callChatApi(endpoint, apiKey, model, testPrompt, 512);
    return { success: true };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : "Unknown error" };
  }
}

// Optional per-model estimate published by a provider under a non-standard
// `x_savr` extension (our self-hosted Cloudflare worker does this). Generic
// OpenAI-compatible providers omit it.
export interface ModelSummaryEstimate {
  neuronsPerSummary: number;
  summariesPerDay: number;
}

export interface AvailableModel {
  id: string;
  estimate?: ModelSummaryEstimate;
}

function parseModelEstimate(raw: unknown): ModelSummaryEstimate | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const e = raw as { neurons_per_summary?: unknown; summaries_per_day?: unknown };
  if (typeof e.neurons_per_summary !== "number" || typeof e.summaries_per_day !== "number") {
    return undefined;
  }
  return { neuronsPerSummary: e.neurons_per_summary, summariesPerDay: e.summaries_per_day };
}

/**
 * Fetch the models a provider currently offers via its OpenAI-compatible
 * `GET /v1/models` endpoint (derived from the chat-completions URL by swapping
 * the path). Works for Groq, OpenAI, Gemini's compat layer and local servers.
 * Returns a sorted, de-duplicated list; models that publish an `x_savr`
 * extension also carry an estimate.
 *
 * @param baseUrl Endpoint override for custom providers (ignored for built-ins).
 */
export async function fetchAvailableModels(
  provider: SummaryProvider,
  apiKey: string,
  baseUrl?: string
): Promise<AvailableModel[]> {
  const endpoint = resolveEndpoint(provider, baseUrl);
  const modelsUrl = endpoint.replace(/\/chat\/completions\/?$/, "/models");
  if (modelsUrl === endpoint) {
    throw new Error(
      "Could not derive a models URL — the endpoint should end with /chat/completions"
    );
  }

  const headers: Record<string, string> = {};
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  const res = await fetch(modelsUrl, { headers });
  if (!res.ok) {
    const error = await res.json().catch(() => ({ error: { message: res.statusText } }));
    throw new Error(error.error?.message || res.statusText);
  }

  const data = await res.json();
  const list: unknown[] = Array.isArray(data?.data) ? data.data : [];

  const models = new Map<string, AvailableModel>();
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const rawId = (item as { id?: unknown }).id;
    if (typeof rawId !== "string") continue;
    // Gemini's compat endpoint prefixes ids with "models/"; strip it so the id
    // matches what the chat-completions call expects.
    const id = rawId.replace(/^models\//, "");
    if (!id) continue;
    const estimate = parseModelEstimate((item as { x_savr?: unknown }).x_savr);
    const existing = models.get(id);
    if (!existing) {
      models.set(id, estimate ? { id, estimate } : { id });
    } else if (!existing.estimate && estimate) {
      existing.estimate = estimate;
    }
  }

  return [...models.values()].sort((a, b) => a.id.localeCompare(b.id));
}

// Ids of models that can't do chat completions (audio, images, embeddings,
// moderation). Used only when guessing a default from an unfamiliar list.
const NON_CHAT_MODEL = /whisper|tts|dall-e|image|embed|moderation|guard|audio|transcribe|aqa/i;

/**
 * Choose the model to use from a provider's live model list:
 * keep `current` if still listed, else the provider's first listed preferred
 * model, else the one with the most summaries/day, else the first chat-capable
 * looking id. An empty list (nothing fetched) leaves `current` unchanged.
 */
export function pickDefaultModel(
  provider: SummaryProvider,
  models: AvailableModel[],
  current: string,
): string {
  if (models.length === 0) return current;
  const listed = new Set(models.map((m) => m.id));
  if (current && listed.has(current)) return current;

  const preferred = getProviderConfig(provider)?.preferredModels?.find((id) => listed.has(id));
  if (preferred) return preferred;

  const withEstimates = models.filter((m) => m.estimate);
  if (withEstimates.length > 0) {
    return withEstimates.reduce((best, m) =>
      m.estimate!.summariesPerDay > best.estimate!.summariesPerDay ? m : best,
    ).id;
  }

  return (models.find((m) => !NON_CHAT_MODEL.test(m.id)) ?? models[0]).id;
}

/**
 * The model to summarize with: the user's saved choice for this provider, or
 * the provider's first preferred model if they never picked one (e.g. the
 * model list couldn't be fetched).
 */
export function getEffectiveSummaryModel(provider: SummaryProvider): string {
  return (
    getSummaryModelForProvider(provider) || getProviderConfig(provider)?.preferredModels?.[0] || ""
  );
}
