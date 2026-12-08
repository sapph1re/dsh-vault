# AGENTS.md — Maintenance & Upgrade Contract for AI Agents (Google Antigravity / CI)

This repository (`dsh-vault`) is a zero-fork companion toolkit around `deepseek-ai/deepseek-harness` (`dsh`).
Its primary design rule is **zero/minimal coupling to volatile `dsh` internals**.

## Architectural Boundaries (DO NOT VIOLATE)

1. **Never fork `deepseek-harness`.** All `dsh` customization lives in:
   - `profiles/privacy-hardening.patch.yml` (Cordis YAML patch overlay),
   - OS/process boundaries (`DSH_HOME`, `--user-data-dir`, `TMPDIR`, `rguard`),
   - standard MCP tools (`packages/sidecar/src/mcp-server.mjs`),
   - embedded loopback Web UI (`packages/sidecar/src/dashboard.html`) opened via `dsh`'s built-in `browser` sidebar tab.
2. **Privacy Invariant (Zero Telemetry):**
   - Running `node packages/upgrade-audit/src/audit-config.mjs` MUST report **0 enabled plugins** matching telemetry, analytics, otel, deepseek-account, deepseek session logs, or package-inventory reporting.
   - If an upstream `dsh` release introduces a new telemetry/analytics/phone-home plugin ID, add `disabled: true` for it in `profiles/privacy-hardening.patch.yml` and update `BLOCKED_PLUGIN_PATTERNS` in `packages/upgrade-audit/src/audit-config.mjs` if needed.
3. **Zero External Dependencies in Core:**
   - `packages/vault`, `packages/sidecar`, and `packages/upgrade-audit` use Node.js 22+ standard library only (`ESM` `.mjs`). Do not add npm dependencies unless strictly justified.
   - `packages/rguard` is a standalone macOS Swift binary using only `Foundation` and `Darwin`.

## Verification Commands

- Full automated suite (Linux & macOS; macOS-only tests auto-run on `darwin`):
  ```bash
  node tests/run-tests.mjs
  ```
- Build native `rguard` (macOS):
  ```bash
  ./scripts/build-rguard.sh
  ```
- Audit upstream `dsh` compatibility & upgrade guides:
  ```bash
  node packages/upgrade-audit/src/audit-upstream.mjs
  ```
- Audit installed `dsh` composed config against privacy patch:
  ```bash
  node packages/upgrade-audit/src/audit-config.mjs
  ```

## When Resolving an Upstream `dsh` Upgrade Issue

1. Read the linked `docs/upgrade-guide/<version>/` entries from `deepseek-ai/deepseek-harness`.
2. Check if any plugin `id` in `profiles/privacy-hardening.patch.yml` was renamed, retired, or newly added for telemetry/analytics/account reporting.
3. Update `profiles/privacy-hardening.patch.yml` and `pinned-dsh-version.json`.
4. Ensure `node tests/run-tests.mjs` passes completely before opening the Pull Request.
