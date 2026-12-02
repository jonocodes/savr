# Archived work

Superseded or abandoned work is kept as `archive/*` git tags rather than
branches. Restore one with `git checkout -b <name> <tag>`.

| Tag | What | Why archived |
|---|---|---|
| `archive/failure-report-v1` | First implementation of the "Report this failed article" dialog (#71), formerly branch `feature/app-failure-log` (`ec4a07e`) | Superseded by #73, which shipped a different implementation |
| `archive/v0.2.0` | The only app release tag ever cut, formerly `v0.2.0` (`ebe7cde`, 2024-11-14, "remove article dir at delete"); from when the repo still had the Android app and a `web/` subdirectory | The app has no version numbers (#68); builds are identified by build timestamp |
| `archive/proxy-failure-logs-v1` | Early CORS-proxy failure diagnostics (proxy URL, hidden-status probe), the last commit on `feature/app-failure-log` (`6cf4f5f`); builds on `archive/failure-report-v1` | Superseded by the proxy-health work in #86 |
| `archive/text-browser-tui-v1` | The original local-folder Savr (`4614603`): data in `$SAVR_DATA`, synced by Syncthing; `web/src/server.ts` served pages built for text browsers and `npm run ui` opened them in lynx (`web/tui.sh` lists browsh, carbonyl, links2 as alternatives). A later `cli/` port with a `--ui` lynx launcher lived until `7547705` (last at `03c15b3`); README TUI section and screenshots until `db581c4` | Replaced by the remoteStorage/Dropbox/Google Drive design (no local server). Prior art for #128 / #129 |
| `archive/summarize-rate-limits-v1` | Wait-and-retry on HTTP 429 for summaries (`Retry-After` header or "try again in / retry in Ns" hints, ≤90s waits, ≤4 retries), a "waiting" progress state with a "retrying in Ns" label shared by the article and submit screens, and a Groq-only `max_tokens: 2048` cap; formerly local branch `fix/summarize-rate-limits` (`ef4743f`, WIP, never merged) | Built for Groq's ~6–8k tokens-per-minute free tier; Groq stopped being a preset in #170, and the remaining free presets (Gemini Flash-Lite, OpenRouter `:free`) run out of requests per day, which waiting can't fix. #67 continues without it |
