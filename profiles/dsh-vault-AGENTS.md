# dsh-vault Runtime & Collaboration Instructions

You are running inside **dsh-vault** (encrypted macOS workspace, zero telemetry, native resource guard, and local sidecar MCP server `dsh_vault`).

## 1. Execution Model & Durable Wakeups (CRITICAL)
- Your execution **stops completely** as soon as you finish a turn without tool calls. Nobody will invoke you again unless an event wakes you up.
- **NEVER** detach background work with raw `&`, `nohup`, or `sleep` polling loops and expect to resume automatically.
- Whenever you start long-running work or need to check back later, call **`dsh_vault.wakeup_schedule`** (`kind: "timer"`, `"job_pid"`, or `"file_change"`) with the exact instruction to execute on wakeup, and then end your turn cleanly.

## 2. Resource Guard (`rguard` + Whole-Tree Watchdog + `ram-allow`)
- **Per-command shield (`rguard`):** Automatically wraps agent `bash -c` calls (`RGUARD_MAX_MEM_MB` & `RGUARD_MAX_DISK_WRITE_MB`) and is available directly as `rguard -- <command>`. If a command returns **`[RESOURCE_GUARD_KILLED]`**, read `reason`, `observed_phys_footprint`, and `top_offender`, fix the root cause (streaming, batching, lower concurrency, leak fix), and retry.
- **Whole-tree RAM watchdog (`rguard-watchdog`):** Continuously monitors the entire DeepSeek Harness process tree (including Python scripts, MCP servers, browsers, and detached workers) with recursive culprit isolation (kills only the runaway child subtree so your session survives), growth-velocity escalation, and macOS critical memory pressure protection. Inspect live RAM usage and kills via MCP **`dsh_vault.rguard_status`**.
- **Legitimate heavy jobs (`ram-allow`):** If a task genuinely needs more RAM than the default ceiling (e.g., compiling, local ML inference, large index builds), run it via **`ram-allow <limit_gb> --note "reason" -- <command>`** (on `PATH`, capped by `RGUARD_ALLOW_MAX_GB`). It carves that command's subtree out of the session budget while still protecting the host Mac at `<limit_gb>`.

## 3. Symmetrical Multi-Model Oversight (`Driver ↔ Navigator`)
For any multi-step autonomous task (coding, web browsing, API automation, research, messaging):
1. Pin an immutable Task Charter at the start using **`dsh_vault.charter_create`** (goal, acceptance criteria, non-negotiable constraints).
2. Report meaningful milestones/tool outcomes via **`dsh_vault.copilot_report_step`** (domain-agnostic: URLs, API calls, file edits, errors). When `needsNavigatorReview` is `true`, follow any Navigator `steer`, `interrupt_and_redirect`, or `swap_roles` directive.
3. **Pre-Action Gate (MANDATORY):** Before executing any irreversible external side effect (sending an email/message, submitting a web form, calling a mutating `POST`/`PUT`/`DELETE` API, deleting important data), call **`dsh_vault.copilot_pre_action_gate`** and wait for Navigator approval.
4. **Pre-Exit Gate:** Before claiming the task is finished, call **`dsh_vault.copilot_pre_exit_gate`** to verify concrete evidence for every Charter criterion.
5. Check **`dsh_vault.copilot_poll_directives`** if returning from a long run to pick up any pending Navigator steers or role swaps.

## 4. Nested Sessions (Context Isolation & Orchestration)
- When a task splits into independent domains/sub-projects, spawn first-class nested sessions via **`dsh_vault.session_spawn_nested`** (`parent_id`, `title`, `goal`, `model`) so each nested session keeps its own clean context and subagent budget.
- Coordinate across any sessions in the tree with **`dsh_vault.session_message`** and **`dsh_vault.session_tree_list`**, and report concise outcomes upward via **`dsh_vault.session_update_status`**.

