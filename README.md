# dsh-vault

Privacy-first, resource-guarded, encrypted, multi-model companion toolkit for **[DeepSeek Harness (`dsh`)](https://github.com/deepseek-ai/deepseek-harness)** on macOS — designed to stay **always-up-to-date** with fast-moving upstream `dsh` releases without maintaining a fork.

## What It Provides

1. **Encrypted macOS Vault Launcher (`packages/vault`)**
   - Creates and manages AES-256 encrypted **APFS Sparsebundles** (`hdiutil`, `-nobrowse`, Spotlight & Time Machine excluded).
   - Redirects **all** `dsh` and Electron state inside the unlocked vault: `DSH_HOME`, `TMPDIR`, `--user-data-dir`, `HISTFILE=/dev/null`, and project `workspace/`.
   - **Guaranteed auto-unmount** on app exit, signals, or macOS sleep/lock (terminates lingering open-FD children so detach never fails with *Resource busy*).
   - **Post-session leak audit** checking `~/.dsh`, `~/Library/Application Support/@deepseek-ai`, and `/tmp` for unexpected writes outside the vault.

2. **Native macOS Resource Guard (`packages/rguard`)**
   - Standalone native Swift binary using Darwin `proc_pid_rusage` (`RUSAGE_INFO_V4`) + `proc_listchildpids` across isolated process groups (`PGID`) — **no VM/container required**.
   - Enforces hard caps on real physical memory (`ri_phys_footprint`), cumulative disk writes (`ri_diskio_byteswritten`), CPU time, and wall-clock timeout.
   - On breach, terminates the entire descendant tree (`SIGTERM` → `SIGKILL`) and emits a structured `[RESOURCE_GUARD_KILLED]` diagnostic so the AI agent understands *why* its command stopped and self-corrects.

3. **Sidecar: Wakeups + Domain-Agnostic `Driver ↔ Navigator` + Dashboard (`packages/sidecar`)**
   - **Durable Wakeup & Event Scheduler:** persistent one-shot timers, job-exit triggers, file-change watchers, and cron schedules — exposed as MCP tools so models never stall after starting background work.
   - **Symmetrical Multi-Model Oversight (`Driver ↔ Navigator`):** pinned immutable **Task Charter**, domain-agnostic progress/loop checkpoints, **Pre-Action Gate** for irreversible external actions (emails, forms, mutating APIs, deletes), **Pre-Exit Gate**, `steer`, `interrupt_and_redirect`, and **symmetrical role swaps** between two equal models.
   - **Zero-Churn Embedded Dashboard:** served on `http://127.0.0.1:<port>` so it docks natively inside DeepSeek Harness Desktop's built-in right-sidebar `browser` tab without coupling to volatile React `ui-slots`.

4. **Automated Upgrade & Telemetry Gate (`packages/upgrade-audit` + GitHub Actions / Jules)**
   - Inspects composed `dsh` configs (`--dump-config`), verifies **0 enabled telemetry/analytics/account plugins**, diffs upstream `docs/upgrade-guide/`, and runs isolated FS/smoke canary checks.
   - Includes a GitHub Actions workflow (`.github/workflows/dsh-upstream-audit.yml`) that checks new `deepseek-harness` releases daily and opens a `jules`-labeled issue if anything breaks or new telemetry appears.

## Quick Start (macOS)

```bash
# 1. Build native macOS rguard, Menu Bar Sleep/Lock Watchdog, and DSH Vault.app
./scripts/build-macos-app.sh

# 2. Run the full end-to-end test suite (10 tests: Sidecar, Navigator LLM, rguard, APFS vault, privacy audit)
node tests/run-tests.mjs

# 3. Audit your currently installed DeepSeek Harness.app
node packages/upgrade-audit/src/audit-config.mjs

# 4. Initialize an encrypted vault (asks for passphrase interactively; imports ~/.dsh profile & keys)
./packages/vault/bin/dsh-vault.mjs init ~/Vaults/my-work --size 50g --import-existing

# 5. Launch via CLI OR double-click dist/DSH Vault.app (auto-locks on quit, sleep, or screen lock!)
./packages/vault/bin/dsh-vault.mjs open ~/Vaults/my-work
```

### Enabling Autonomous Second-Model Navigator (`Driver ↔ Navigator`)

The sidecar automatically reads `<vault>/dsh_home/.env` (or environment variables) and activates live second-model reviews on loops, repeated errors, Pre-Action Gates, and manual dashboard checks:

```bash
# Works automatically with your existing VENICE_API_KEY (defaults to z-ai-glm-5-3),
# or point to any OpenAI-compatible endpoint (OpenRouter, Ollama, DeepSeek, etc.):
NAVIGATOR_BASE_URL=https://api.venice.ai/api/v1
NAVIGATOR_API_KEY=...
NAVIGATOR_MODEL=z-ai-glm-5-3
```

## Architecture

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the full design and threat model.
