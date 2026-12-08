// `just check-presets`: run the preset check (src/utils/ai/presetCheck.ts)
// against every preset that has a key in the environment, print a Markdown
// table (also to $GITHUB_STEP_SUMMARY in CI), and exit 1 if any preset failed.
//
// Keys: GEMINI_API_KEY, OPENROUTER_API_KEY, OPENAI_API_KEY. A preset without a
// key is skipped. --require-any fails the run if every preset was skipped, so a
// CI job with no secrets configured can't pass silently.
import { appendFileSync } from "node:fs";
import { PRESETS } from "../src/utils/ai/connection";
import { checkPreset, formatReport } from "../src/utils/ai/presetCheck";

const KEY_ENV: Partial<Record<string, string>> = {
  gemini: "GEMINI_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  openai: "OPENAI_API_KEY",
};

const results = [];
for (const preset of PRESETS) {
  const envName = KEY_ENV[preset.id];
  if (!envName) continue; // local / other: nothing fixed to check
  results.push(await checkPreset(preset, process.env[envName]?.trim() ?? ""));
}

const report = formatReport(results);
console.log(report);
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Summarization preset check\n\n${report}\n`);
}

const failed = results.some((r) => r.status === "failed");
const noneChecked = results.every((r) => r.status === "skipped");
if (noneChecked && process.argv.includes("--require-any")) {
  console.error("No preset was checked: set at least one of " + Object.values(KEY_ENV).join(", "));
  process.exit(1);
}
process.exit(failed ? 1 : 0);
