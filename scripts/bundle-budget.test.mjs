// The startup bundle stays small (see "Performance" in docs/DEVELOPMENT.md).
// Runs a real build and checks the entry chunk — what every visit downloads
// and runs before the list can paint:
//   - stays under a gzipped size budget,
//   - doesn't pull in code that's only needed later (ingestion, remoteStorage),
//   - still carries the UI strings (a side-effect import that tree-shaking can
//     silently drop: package.json "sideEffects" must list src/i18n.ts),
// and that the service worker doesn't precache the README screenshots.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";

// Raise deliberately (and say why in the commit) rather than to make this pass.
const ENTRY_BUDGET_GZIP_KIB = 300;

function build() {
  const outDir = mkdtempSync(path.join(tmpdir(), "savr-bundle-budget-"));
  execFileSync("npx", ["vite", "build", "--outDir", outDir, "--logLevel", "error"], {
    stdio: ["ignore", "ignore", "inherit"],
  });
  return outDir;
}

test("the entry chunk is small and holds only what the list needs", (t) => {
  const outDir = build();
  t.after(() => rmSync(outDir, { recursive: true, force: true }));

  const html = readFileSync(path.join(outDir, "index.html"), "utf8");
  const entrySrc = /<script type="module"[^>]*src="([^"]+)"/.exec(html)?.[1];
  assert.ok(entrySrc, "no module entry script in index.html");
  const entry = readFileSync(path.join(outDir, entrySrc), "utf8");

  const gzipKib = gzipSync(entry).length / 1024;
  assert.ok(
    gzipKib <= ENTRY_BUDGET_GZIP_KIB,
    `entry chunk is ${gzipKib.toFixed(0)} KiB gzipped, over the ${ENTRY_BUDGET_GZIP_KIB} KiB budget`
  );

  assert.ok(!entry.includes("_readability"), "Readability (ingestion) is in the entry chunk");
  assert.ok(!entry.includes("WireClient"), "remotestoragejs is in the entry chunk");
  assert.ok(
    entry.includes("Start saving articles to see them here"),
    "the English UI strings are missing from the entry chunk (was the i18n import tree-shaken?)"
  );

  const sw = readFileSync(path.join(outDir, "sw.js"), "utf8");
  assert.ok(!sw.includes("screenshots/"), "the service worker precaches README screenshots");
});
