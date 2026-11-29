// The built app must carry its Content-Security-Policy (#149): vite.config.ts
// injects it into index.html from lib/src/csp.ts, shaped by the build's VITE_*
// env. Jest covers the policy text; this runs a real build to prove the
// shipped page has it, ahead of every resource, with telemetry's origin.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

function buildIndexHtml(env) {
  const outDir = mkdtempSync(path.join(tmpdir(), "savr-csp-build-"));
  try {
    execFileSync("npx", ["vite", "build", "--outDir", outDir, "--logLevel", "error"], {
      env: { ...process.env, ...env },
      stdio: ["ignore", "ignore", "inherit"],
    });
    return readFileSync(path.join(outDir, "index.html"), "utf8");
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
}

test("the built page enforces the policy before it loads anything", () => {
  const html = buildIndexHtml({ VITE_GOATCOUNTER_URL: "https://savr.goatcounter.com/count" });

  const meta = /<meta http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(html);
  assert.ok(meta, "index.html has no Content-Security-Policy meta tag");
  const head = html.slice(html.indexOf("<head>"));
  assert.ok(
    head.indexOf(meta[0]) < head.search(/<(script|link)\b/),
    "the policy must come before the first script or stylesheet"
  );

  const scriptSrc = meta[1].split(";").map((d) => d.trim()).find((d) => d.startsWith("script-src "));
  assert.equal(scriptSrc, "script-src 'self' https://gc.zgo.at");
});
