// The summarization connection: one OpenAI-compatible endpoint, as
// {base URL, API key, model}.
//
// Every provider Savr talks to speaks the same POST {base}/chat/completions and
// GET {base}/models, so a "provider" is nothing more than a base URL. Presets
// exist only to fill that URL in (and to say where to get a key); the preset
// shown is derived from the URL, so typing a preset's URL by hand selects it,
// and dropping a preset never breaks anyone — their saved URL keeps working.
//
// Keys and chosen models are stored per base URL, so switching presets brings
// each one back. Everything lives in localStorage; keys are kept in their own
// record, never in the connection record.

export type PresetId = "gemini" | "openrouter" | "openai" | "local" | "other";

export type Preset = {
  id: PresetId;
  // Base URL the preset fills in. Empty for "other" (the user types one).
  baseUrl: string;
  requiresApiKey: boolean;
  // Where to get a key, linked under the key field.
  keyUrl?: string;
  // Good summarization models, best first. Only used when the provider's live
  // model list actually contains them (see pickDefaultModel), so a retired
  // entry here is skipped rather than breaking anything.
  preferredModels?: string[];
  // When no preferred model is listed, prefer the first listed model matching
  // this (e.g. OpenRouter's no-cost ":free" variants).
  preferModel?: RegExp;
};

export const PRESETS: readonly Preset[] = [
  {
    id: "gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    requiresApiKey: true,
    keyUrl: "https://aistudio.google.com/apikey",
    // Flash-Lite first: the free tier allows far more requests a day on it than
    // on Flash, and a long article takes up to 9 requests.
    preferredModels: [
      "gemini-flash-lite-latest",
      "gemini-2.5-flash-lite",
      "gemini-flash-latest",
      "gemini-2.5-flash",
    ],
  },
  {
    id: "openrouter",
    baseUrl: "https://openrouter.ai/api/v1",
    requiresApiKey: true,
    keyUrl: "https://openrouter.ai/keys",
    preferModel: /:free$/,
  },
  {
    id: "openai",
    baseUrl: "https://api.openai.com/v1",
    requiresApiKey: true,
    keyUrl: "https://platform.openai.com/api-keys",
    preferredModels: ["gpt-5-mini", "gpt-4.1-mini", "gpt-4o-mini"],
  },
  {
    id: "local",
    // llama.cpp's llama-server default.
    baseUrl: "http://localhost:8080/v1",
    requiresApiKey: false,
  },
  {
    id: "other",
    baseUrl: "",
    requiresApiKey: false,
  },
];

export const DEFAULT_PRESET: PresetId = "gemini";

export function getPreset(id: PresetId): Preset {
  return PRESETS.find((p) => p.id === id) ?? PRESETS[PRESETS.length - 1];
}

export type SummaryConnection = {
  preset: PresetId;
  baseUrl: string;
  apiKey: string;
  // The saved model for this URL; "" if none chosen yet (see effectiveModel).
  model: string;
};

/**
 * The base URL from whatever the user pasted: trims, drops a trailing slash,
 * and strips a full `/chat/completions` or `/models` endpoint back to its base.
 */
export function normalizeBaseUrl(url: string): string {
  return url
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/(chat\/completions|models)$/, "")
    .replace(/\/+$/, "");
}

export const chatCompletionsUrl = (baseUrl: string) =>
  `${normalizeBaseUrl(baseUrl)}/chat/completions`;
export const modelsUrl = (baseUrl: string) =>
  `${normalizeBaseUrl(baseUrl)}/models`;

// Hosts that can only be the user's own machine or network: loopback, private
// and link-local ranges, 100.64/10 (CGNAT, used by Tailscale), mDNS and tailnet
// names.
function isLocalHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (
    host === "localhost" ||
    /\.(localhost|local|internal|ts\.net)$/.test(host)
  )
    return true;
  if (
    host === "::1" ||
    /^f[cd][0-9a-f]{2}:/.test(host) ||
    host.startsWith("fe80:")
  )
    return true;
  const ip = host.split(".").map(Number);
  if (ip.length !== 4 || ip.some((n) => !Number.isInteger(n))) return false;
  const [a, b] = ip;
  return (
    a === 127 ||
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}

/** Which preset a base URL belongs to: its own preset, a local server, or "other". */
export function presetForUrl(url: string): PresetId {
  const base = normalizeBaseUrl(url);
  if (!base) return "other";
  const match = PRESETS.find(
    (p) => p.baseUrl && p.baseUrl === base && p.id !== "local",
  );
  if (match) return match.id;
  try {
    return isLocalHost(new URL(base).hostname) ? "local" : "other";
  } catch {
    return "other";
  }
}

/** Why the connection can't summarize yet, or null if it can. */
export function connectionProblem(
  connection: SummaryConnection,
): "needsUrl" | "needsKey" | "needsModel" | null {
  if (!connection.baseUrl) return "needsUrl";
  if (getPreset(connection.preset).requiresApiKey && !connection.apiKey)
    return "needsKey";
  if (!effectiveModel(connection)) return "needsModel";
  return null;
}

/**
 * The model to summarize with: the saved choice, or the preset's first
 * suggestion if none was ever picked (e.g. the model list couldn't be fetched).
 */
export function effectiveModel(connection: SummaryConnection): string {
  return (
    connection.model || getPreset(connection.preset).preferredModels?.[0] || ""
  );
}

// --- Storage ----------------------------------------------------------------

export const CONNECTION_STORAGE_KEY = "savr-summary-connection";
const KEYS_STORAGE_KEY = "savr-summary-keys";
const MODELS_STORAGE_KEY = "savr-summary-models-by-url";

type StoredConnection = {
  baseUrl: string;
  // Last URL typed for the local and other categories, so choosing that chip
  // again brings it back.
  recent?: Partial<Record<"local" | "other", string>>;
};

const hasStorage = () => typeof localStorage !== "undefined";

function readJson<T>(key: string, fallback: T): T {
  if (!hasStorage()) return fallback;
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  if (hasStorage()) localStorage.setItem(key, JSON.stringify(value));
}

function readStored(): StoredConnection {
  return (
    readJson<StoredConnection | null>(CONNECTION_STORAGE_KEY, null) ??
    migrateLegacySettings()
  );
}

function toConnection(stored: StoredConnection): SummaryConnection {
  const baseUrl = normalizeBaseUrl(stored.baseUrl);
  return {
    preset: presetForUrl(baseUrl),
    baseUrl,
    apiKey:
      readJson<Record<string, string>>(KEYS_STORAGE_KEY, {})[baseUrl] ?? "",
    model:
      readJson<Record<string, string>>(MODELS_STORAGE_KEY, {})[baseUrl] ?? "",
  };
}

function rememberRecent(
  stored: StoredConnection,
  baseUrl: string,
): StoredConnection {
  const category = presetForUrl(baseUrl);
  if (!baseUrl || (category !== "local" && category !== "other")) return stored;
  return { ...stored, recent: { ...stored.recent, [category]: baseUrl } };
}

function setForCurrentUrl(storageKey: string, value: string): void {
  const { baseUrl } = toConnection(readStored());
  if (!baseUrl) return;
  const record = readJson<Record<string, string>>(storageKey, {});
  if (value) record[baseUrl] = value;
  else delete record[baseUrl];
  writeJson(storageKey, record);
}

/** The saved connection (migrating the old per-provider settings on first use). */
export function getSummaryConnection(): SummaryConnection {
  return toConnection(readStored());
}

/** Switch to a preset; returns the connection with that URL's saved key and model. */
export function choosePreset(id: PresetId): SummaryConnection {
  const stored = readStored();
  const baseUrl =
    id === "local" || id === "other"
      ? (stored.recent?.[id] ?? getPreset(id).baseUrl)
      : getPreset(id).baseUrl;
  const next = { ...stored, baseUrl };
  writeJson(CONNECTION_STORAGE_KEY, next);
  return toConnection(next);
}

const originOf = (url: string) => {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
};

/**
 * Set a typed URL (base or full endpoint); the preset follows from it. When the
 * new URL is on the same host as the old one (a corrected path) and has no key
 * of its own, the old key comes along; a key is never carried to another host.
 */
export function setSummaryBaseUrl(url: string): SummaryConnection {
  const previous = toConnection(readStored());
  const baseUrl = normalizeBaseUrl(url);
  const next = rememberRecent({ ...readStored(), baseUrl }, baseUrl);
  writeJson(CONNECTION_STORAGE_KEY, next);
  const connection = toConnection(next);
  if (
    !connection.apiKey &&
    previous.apiKey &&
    originOf(baseUrl) &&
    originOf(baseUrl) === originOf(previous.baseUrl)
  ) {
    setSummaryApiKey(previous.apiKey);
    return { ...connection, apiKey: previous.apiKey };
  }
  return connection;
}

/** Save the API key for the current URL ("" removes it). */
export function setSummaryApiKey(key: string): void {
  setForCurrentUrl(KEYS_STORAGE_KEY, key.trim());
}

/** Save the model for the current URL ("" removes it). */
export function setSummaryModel(model: string): void {
  setForCurrentUrl(MODELS_STORAGE_KEY, model.trim());
}

// --- Migration from per-provider settings (before #170) ----------------------

const LEGACY_PROVIDER_URLS: Record<string, string> = {
  groq: "https://api.groq.com/openai/v1",
  openai: "https://api.openai.com/v1",
  gemini: "https://generativelanguage.googleapis.com/v1beta/openai",
};
const LEGACY_PROVIDER_COOKIE = "savr-summary-provider";
const LEGACY_MODEL_COOKIE = "savr-summary-model";
const LEGACY_CUSTOM_URL_COOKIE = "savr-summary-custom-base-url";
const LEGACY_KEYS_STORAGE_KEY = "savr-summary-api-keys";
const LEGACY_MODELS_STORAGE_KEY = "savr-summary-models";

function readCookie(name: string): string {
  if (typeof document === "undefined") return "";
  const entry = document.cookie
    .split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${name}=`));
  if (!entry) return "";
  try {
    return decodeURIComponent(entry.slice(name.length + 1)).trim();
  } catch {
    return "";
  }
}

function deleteCookie(name: string): void {
  if (typeof document === "undefined") return;
  document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
}

/**
 * One-time move from the old settings — a provider id (groq / openai / gemini /
 * custom) in a cookie, keys and models keyed by provider id, and a custom URL
 * cookie — to a base URL with keys and models keyed by URL. Every provider's key
 * comes along, not only the selected one's. The old records are then deleted,
 * so no second copy of a key is left behind.
 */
function migrateLegacySettings(): StoredConnection {
  const legacyKeys = readJson<Record<string, string>>(
    LEGACY_KEYS_STORAGE_KEY,
    {},
  );
  const legacyModels = readJson<Record<string, string>>(
    LEGACY_MODELS_STORAGE_KEY,
    {},
  );
  const customUrl = normalizeBaseUrl(readCookie(LEGACY_CUSTOM_URL_COOKIE));
  const hadAnything =
    Object.keys(legacyKeys).length > 0 ||
    Object.keys(legacyModels).length > 0 ||
    customUrl !== "";
  // "groq" was the old default when no provider had been chosen explicitly.
  const provider =
    readCookie(LEGACY_PROVIDER_COOKIE) || (hadAnything ? "groq" : "");

  const urlFor = (id: string) =>
    id === "custom" ? customUrl : (LEGACY_PROVIDER_URLS[id] ?? "");

  const keys = readJson<Record<string, string>>(KEYS_STORAGE_KEY, {});
  const models = readJson<Record<string, string>>(MODELS_STORAGE_KEY, {});
  for (const [id, key] of Object.entries(legacyKeys))
    if (key && urlFor(id)) keys[urlFor(id)] ??= key;
  for (const [id, model] of Object.entries(legacyModels))
    if (model && urlFor(id)) models[urlFor(id)] ??= model;
  // Before per-provider models there was one model cookie, for whichever
  // provider was selected at the time.
  const legacyModelCookie = readCookie(LEGACY_MODEL_COOKIE);
  if (legacyModelCookie && provider && urlFor(provider))
    models[urlFor(provider)] ??= legacyModelCookie;

  let stored: StoredConnection = {
    baseUrl: provider ? urlFor(provider) : getPreset(DEFAULT_PRESET).baseUrl,
  };
  // Remember typed URLs so their chips bring them back, the selected one last
  // so it wins.
  for (const url of [
    keys[LEGACY_PROVIDER_URLS.groq] ? LEGACY_PROVIDER_URLS.groq : "",
    customUrl,
    stored.baseUrl,
  ]) {
    stored = rememberRecent(stored, url);
  }

  writeJson(KEYS_STORAGE_KEY, keys);
  writeJson(MODELS_STORAGE_KEY, models);
  writeJson(CONNECTION_STORAGE_KEY, stored);
  if (hasStorage()) {
    localStorage.removeItem(LEGACY_KEYS_STORAGE_KEY);
    localStorage.removeItem(LEGACY_MODELS_STORAGE_KEY);
  }
  for (const name of [
    LEGACY_PROVIDER_COOKIE,
    LEGACY_MODEL_COOKIE,
    LEGACY_CUSTOM_URL_COOKIE,
  ]) {
    deleteCookie(name);
  }
  return stored;
}
