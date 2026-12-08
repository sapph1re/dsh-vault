# Architecture & Security Model

## Why Zero-Fork?

Empirical commit analysis of `deepseek-ai/deepseek-harness` (`0.1.7` → `0.2.3-alpha.4`, 100+ commits/week, 1–2 releases/week) shows a sharp stability split:

- **Stable / Zero-Churn Boundaries (where `dsh-vault` lives):**
  - OS & Process environment: `$DSH_HOME` (`@deepseek-ai/dsh-home-paths`), `--user-data-dir`, `TMPDIR`, APFS sparsebundle, Darwin `libproc` (`rguard`).
  - Standard protocols: **MCP** (Model Context Protocol), loopback HTTP Web UI rendered in `dsh`'s built-in right-sidebar `browser` tab (`ui-sidebar-browser`).
  - Narrow Cordis YAML patch layer (`profiles/privacy-hardening.patch.yml`).
- **Volatile Surfaces (deliberately avoided):**
  - `packages/core`, `packages/subagent`, `packages/client/ui-slots`, `packages/client/ui-sidebar-right`, `packages/client/ui-workspace`.

## Encrypted Vault Layout (macOS APFS AES-256 Sparsebundle)

When unlocked via `dsh-vault open <vault-path>`, the encrypted volume mounts at a private `0700` mountpoint (`-nobrowse`, `.metadata_never_index` for Spotlight, `tmutil addexclusion` for Time Machine):

```text
<vault-mount>/
├── .metadata_never_index
├── workspace/            # Project repos & working files
├── dsh_home/             # Passed as DSH_HOME (sessions JSONL, session-query-sqlite FTS, storages, credentials, attachments, spill)
├── electron_userdata/    # Passed as --user-data-dir (Chromium cache, Session Storage, Preferences, .updaterId)
├── sidecar/              # Durable wakeups, Task Charters, Driver↔Navigator logs
└── tmp/                  # Passed as TMPDIR (prevents tool temp/spill leaks to host /tmp)
```

### Auto-Unmount Guarantees
1. Normal `Cmd+Q` of DeepSeek Harness Desktop → `dsh-vault` stops the sidecar, terminates lingering processes holding open FDs inside `<vault-mount>` (`lsof +D` → `SIGTERM` → `SIGKILL`), runs the post-session leak audit, and detaches the APFS volume (`hdiutil detach`, fallback `-force`).
2. `SIGINT` / `SIGTERM` on launcher → runs the exact same cleanup path.
3. Optional macOS Sleep/Lock watcher (`rguard-sleep` / `caffeinate` or Swift `NSWorkspace` observer) locks/unmounts when the lid closes or screen locks.

## Native macOS Resource Guard (`rguard`)

Built in Swift over Darwin `libproc` (`proc_pid_rusage(..., RUSAGE_INFO_V4)` + `proc_listchildpids`):
- Spawns each command in its own process group (`setpgid(0, 0)`).
- Polls the entire descendant process tree every `250ms` (configurable).
- Sums `ri_phys_footprint` (true macOS physical memory, unlike `ps -o rss`), `ri_diskio_byteswritten` (cumulative disk writes without scanning the filesystem), and CPU time (`ri_user_time + ri_system_time`).
- On violation, sends `SIGTERM` → grace window → `SIGKILL` to `-pgid` and prints a structured `[RESOURCE_GUARD_KILLED]` block to stderr so the LLM immediately adapts.

## Domain-Agnostic `Driver ↔ Navigator` Oversight

Works for **all** autonomous agent tasks (coding, web browsing, API calls, messaging, research):
1. **Immutable Task Charter:** goal, acceptance criteria, non-negotiable constraints, and high-risk action rules.
2. **Zero-Token Deterministic Triggers:** step cadence, repeated URL/endpoint/file loops, consecutive errors, `rguard` kills, **Pre-Action Gate** (before irreversible external side effects), and **Pre-Exit Gate** (before claiming completion).
3. **Symmetrical Actions:** `approve_continue` (silent, zero context noise), `steer`, `interrupt_and_redirect`, `swap_roles` (Navigator takes the wheel, Driver becomes Navigator), and `escalate_to_user`.
