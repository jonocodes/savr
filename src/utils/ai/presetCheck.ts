// The weekly preset check (#170, `just check-presets`): presets are a few
// hard-coded URLs and model suggestions, which providers can move or retire.
// For each preset with a key this confirms the model list still loads, at
// least one suggested model is still listed, and a tiny chat request is
// answered (which also catches a free tier that has dried up).
//
// Self-contained (only ./connection, no app imports) so a Node script can run it.
import {
  chatCompletionsUrl,
  modelsUrl,
  type Preset,
  type PresetId,
} from "./connection";

export type PresetCheckResult =
  | { preset: PresetId; status: "ok"; model: string; models: number }
  | { preset: PresetId; status: "skipped" | "failed"; detail: string };

async function errorDetail(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as {
    error?: { message?: string };
  } | null;
  const message = body?.error?.message;
  return `HTTP ${res.status}${message ? ` ${message}` : ""}`;
}

function chooseModel(preset: Preset, ids: string[]): string | undefined {
  const listed = new Set(ids);
  return (
    preset.preferredModels?.find((id) => listed.has(id)) ??
    (preset.preferModel && ids.find((id) => preset.preferModel!.test(id)))
  );
}

export async function checkPreset(
  preset: Preset,
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<PresetCheckResult> {
  const id = preset.id;
  if (!apiKey) return { preset: id, status: "skipped", detail: "no key" };
  const auth = { Authorization: `Bearer ${apiKey}` };

  let ids: string[];
  try {
    const res = await fetchImpl(modelsUrl(preset.baseUrl), { headers: auth });
    if (!res.ok)
      return {
        preset: id,
        status: "failed",
        detail: `GET /models: ${await errorDetail(res)}`,
      };
    const data =
      ((await res.json()) as { data?: Array<{ id?: unknown }> }).data ?? [];
    ids = data
      .map((m) => String(m.id ?? "").replace(/^models\//, ""))
      .filter(Boolean);
  } catch (error) {
    return {
      preset: id,
      status: "failed",
      detail: `GET /models: ${(error as Error).message}`,
    };
  }

  const model = chooseModel(preset, ids);
  if (!model) {
    return {
      preset: id,
      status: "failed",
      detail: `no suggested model is listed (${ids.length} models listed)`,
    };
  }

  try {
    const res = await fetchImpl(chatCompletionsUrl(preset.baseUrl), {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: "Reply with: ok" }],
        // Room for reasoning models to think before the one-word answer.
        max_tokens: 256,
      }),
    });
    if (!res.ok) {
      return {
        preset: id,
        status: "failed",
        detail: `POST /chat/completions (${model}): ${await errorDetail(res)}`,
      };
    }
  } catch (error) {
    return {
      preset: id,
      status: "failed",
      detail: `POST /chat/completions (${model}): ${(error as Error).message}`,
    };
  }
  return { preset: id, status: "ok", model, models: ids.length };
}

export function formatReport(results: PresetCheckResult[]): string {
  const rows = results.map((r) =>
    r.status === "ok"
      ? `| ${r.preset} | ✅ ok | \`${r.model}\` answered (${r.models} models listed) |`
      : `| ${r.preset} | ${r.status === "skipped" ? "⏭️ skipped" : "❌ failed"} | ${r.detail} |`,
  );
  return ["| Preset | Result | Details |", "|---|---|---|", ...rows].join("\n");
}
