# RFC: First-Class Nested Session Trees (`parentSessionId` + `session_spawn_child` + `ui-workspace` Tree)

*(Ready to post in `deepseek-ai/deepseek-harness` GitHub Discussions)*

## Summary

DeepSeek Harness already has strong primitives for delegation and cross-session communication:
- Continuable subagent trees (`@deepseek-ai/dsh-subagent`, `@deepseek-ai/dsh-tool-subagent-control`, `2026-07-28-continuable-subagent-conversations.md`)
- Independent session messaging (`@deepseek-ai/dsh-tool-session-control` / `session_send_message`)
- A proposed read-only fork workflow (`.agents/notes/proposed/feature/2026-07-08-interactive-side-sessions.md`)

However, complex multi-domain workflows (like in Claude Code / Codex orchestrators) frequently need **first-class nested sessions**: persistent, interactive child sessions that each keep their own context window, compaction lifecycle, independent subagent tree, and workspace/model choice, while remaining visibly grouped under a parent orchestrator session in the sidebar.

## Gap Today

1. **Subagents vs. Nested Sessions:** Subagents live as secondary children inside a single root session's tree (`subagentchat`), rather than appearing as first-class navigable sessions in `ui-workspace` with their own full UI lifecycle and subagent capacity.
2. **Existing `tool-session-control`:** Can message an *existing* ordinary session (`session_send_message`), but an orchestrator session cannot spawn a *new* child ordinary session attached to itself.
3. **Existing `interactive-side-sessions` proposal:** Scopes the forked child specifically to a read-only advisor that merges one note back, rather than an autonomous worker/orchestrator child session.

## Proposed Design (Minimal Surface on Existing Seams)

1. **Session Metadata (`SessionHeader`):** Add optional `parentSessionId?: SessionId` (extending the lineage already tracked for independent forks in `2026-10-23-independent-session-forks.md`).
2. **Model-Facing Tool (`@deepseek-ai/dsh-tool-session-control`):** Add `session_spawn_child({ title, prompt, preset?, model?, cwd?, mode: 'fresh' | 'fork' })` beside `session_send_message`, returning `{ session_id }` and delivering concise completion/status summaries back to the parent without bloating the parent's context window.
3. **Client UI (`ui-workspace`):** Render sessions with `parentSessionId` as collapsible nested items under their parent session in the left sidebar (with live running/idle/blocked badges and 1-click navigation).

## Questions for Maintainers

- Does adding `parentSessionId` + `session_spawn_child` align with the roadmap around `2026-07-08-interactive-side-sessions.md` and `tool-session-control`?
- If yes, would you prefer this as a single PR extending `tool-session-control` + `ui-workspace`, or split into (1) persistence/controller lineage, (2) model tool, (3) sidebar tree UI?
