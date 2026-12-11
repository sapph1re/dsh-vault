/**
 * Minimal, zero-dependency async MCP JSON-RPC 2.0 handler (Streamable HTTP POST /mcp).
 * Compatible with DeepSeek Harness (dsh-mcp-manager) and TessynDesktop.
 */
export function createMcpHandler({ wakeups, copilot, sessions, rguardMetrics, navigatorLlm, bridge }) {
  const tools = [
    {
      name: 'wakeup_schedule',
      description:
        'Register a durable wakeup so the runtime re-invokes you after a delay, when a background PID exits, or when a file changes. Always use this instead of raw shell sleep/nohup loops; end your turn after scheduling.',
      inputSchema: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['timer', 'job_pid', 'file_change'], default: 'timer' },
          delay_seconds: { type: 'number', description: 'Seconds until wakeup (for kind=timer)' },
          pid: { type: 'number', description: 'OS PID to watch until exit (for kind=job_pid)' },
          watch_path: { type: 'string', description: 'File path to watch for change (for kind=file_change)' },
          prompt: { type: 'string', description: 'Instruction to deliver when woken up' },
          session_id: { type: 'string', description: 'Target session id' },
        },
        required: ['prompt'],
      },
    },
    {
      name: 'wakeup_list',
      description: 'List pending or fired durable wakeups.',
      inputSchema: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['pending', 'fired', 'cancelled'] },
        },
      },
    },
    {
      name: 'wakeup_cancel',
      description: 'Cancel a pending wakeup by id.',
      inputSchema: {
        type: 'object',
        properties: { id: { type: 'string' } },
        required: ['id'],
      },
    },
    {
      name: 'charter_create',
      description:
        'Pin an immutable Task Charter (goal, acceptance criteria, non-negotiable constraints, and high-risk action gates) shared between Driver and Navigator models, scoped to the current session_id.',
      inputSchema: {
        type: 'object',
        properties: {
          session_id: { type: 'string', description: 'Current DeepSeek Harness session id' },
          workspace_id: { type: 'string' },
          title: { type: 'string' },
          goal: { type: 'string' },
          acceptance_criteria: { type: 'array', items: { type: 'string' } },
          constraints: { type: 'array', items: { type: 'string' } },
          driver_model: { type: 'string' },
          navigator_model: { type: 'string' },
          cadence_steps: { type: 'number' },
        },
        required: ['goal'],
      },
    },
    {
      name: 'copilot_report_step',
      description:
        'Report a completed tool step (coding, web browsing, API call, messaging, research) to the domain-agnostic Driver↔Navigator engine. Automatically invokes the Navigator LLM if a loop/error/cadence trigger fires and Navigator LLM is configured.',
      inputSchema: {
        type: 'object',
        properties: {
          charter_id: { type: 'string' },
          session_id: { type: 'string' },
          tool: { type: 'string' },
          target: { type: 'string' },
          summary: { type: 'string' },
          status: { type: 'string', enum: ['ok', 'error', 'resource_killed'] },
          is_external_side_effect: { type: 'boolean' },
          auto_evaluate: { type: 'boolean', default: true },
        },
        required: ['tool', 'summary'],
      },
    },
    {
      name: 'copilot_pre_action_gate',
      description:
        'Request Navigator sanity check BEFORE performing an irreversible external side effect (sending email/message, submitting web form, mutating API call, deleting data).',
      inputSchema: {
        type: 'object',
        properties: {
          charter_id: { type: 'string' },
          session_id: { type: 'string' },
          action: { type: 'string' },
          target: { type: 'string' },
          payload_preview: { type: 'string' },
          rationale: { type: 'string' },
          auto_evaluate: { type: 'boolean', default: true },
        },
        required: ['action', 'target'],
      },
    },
    {
      name: 'copilot_run_navigator_review',
      description:
        'Immediately invoke the configured Navigator LLM to inspect the active Task Charter + recent trajectory digest and emit a symmetrical verdict (approve_continue, steer, interrupt_and_redirect, swap_roles, or escalate_to_user).',
      inputSchema: {
        type: 'object',
        properties: {
          charter_id: { type: 'string' },
          session_id: { type: 'string' },
          reason: { type: 'string' },
        },
      },
    },
    {
      name: 'copilot_navigator_verdict',
      description:
        'Submit a symmetrical Navigator verdict: approve_continue (silent), steer, interrupt_and_redirect, swap_roles (Navigator becomes Driver!), or escalate_to_user.',
      inputSchema: {
        type: 'object',
        properties: {
          charter_id: { type: 'string' },
          session_id: { type: 'string' },
          gate_id: { type: 'string' },
          decision: {
            type: 'string',
            enum: ['approve_continue', 'steer', 'interrupt_and_redirect', 'swap_roles', 'escalate_to_user'],
          },
          note: { type: 'string' },
          new_plan: { type: 'string' },
        },
        required: ['decision'],
      },
    },
    {
      name: 'copilot_pre_exit_gate',
      description:
        'Check whether every Task Charter acceptance criterion has verified evidence before declaring task completion.',
      inputSchema: {
        type: 'object',
        properties: {
          charter_id: { type: 'string' },
          session_id: { type: 'string' },
        },
      },
    },
    {
      name: 'copilot_poll_directives',
      description:
        'Retrieve and acknowledge any pending Navigator directives (steer, interrupt_and_redirect, swap_roles) or fired wakeups queued for this session.',
      inputSchema: {
        type: 'object',
        properties: {
          session_id: { type: 'string' },
          acknowledge: { type: 'boolean', default: true },
        },
      },
    },
    {
      name: 'rguard_status',
      description:
        'Inspect live whole-tree RAM watchdog status (phys_footprint, macOS memory pressure, top processes, active ram-allow units), per-command rguard samples, warnings, and kill events.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'session_spawn_nested',
      description:
        'Create a first-class nested child session (or root session if parent_id is omitted) with its own isolated context, role, and model inside the persistent session tree.',
      inputSchema: {
        type: 'object',
        properties: {
          parent_id: { type: 'string', description: 'Parent session id (omit to create a root session)' },
          title: { type: 'string' },
          goal: { type: 'string' },
          role: { type: 'string', default: 'worker' },
          model: { type: 'string' },
          workspace: { type: 'string' },
          run_now: { type: 'boolean', default: false },
        },
        required: ['title', 'goal'],
      },
    },
    {
      name: 'session_tree_list',
      description: 'Inspect the full nested session hierarchy (root -> children -> grandchildren) and recent inter-session messages.',
      inputSchema: {
        type: 'object',
        properties: {
          root_id: { type: 'string' },
        },
      },
    },
    {
      name: 'session_message',
      description: 'Send a message between any two sessions in the nested session tree (parent, child, sibling, or peer).',
      inputSchema: {
        type: 'object',
        properties: {
          from_session_id: { type: 'string' },
          to_session_id: { type: 'string' },
          message: { type: 'string' },
        },
        required: ['to_session_id', 'message'],
      },
    },
    {
      name: 'session_update_status',
      description: 'Update a nested session status (idle, running, blocked, done, failed) with a concise summary delivered to its parent.',
      inputSchema: {
        type: 'object',
        properties: {
          session_id: { type: 'string' },
          status: { type: 'string', enum: ['idle', 'running', 'blocked', 'done', 'failed'] },
          summary: { type: 'string' },
        },
        required: ['session_id', 'status'],
      },
    },
  ];

  async function maybeRunNavigator({ charterId, reason, pendingGate = null }) {
    if (!navigatorLlm || !navigatorLlm.getInfo().configured) return null;
    const digest = copilot.buildNavigatorDigest(charterId);
    const llmResult = await navigatorLlm.evaluate({ reason, digest, pendingGate });
    if (llmResult.skipped) return null;
    const applied = copilot.submitVerdict({
      charterId,
      gateId: pendingGate?.id || null,
      decision: llmResult.decision,
      note: llmResult.note,
      newPlan: llmResult.newPlan,
    });
    return { llmResult, applied };
  }

  async function callTool(name, args = {}) {
    switch (name) {
      case 'wakeup_schedule':
        return wakeups.schedule({
          sessionId: args.session_id,
          kind: args.kind || 'timer',
          delaySeconds: args.delay_seconds,
          pid: args.pid,
          watchPath: args.watch_path,
          prompt: args.prompt,
        });
      case 'wakeup_list':
        return wakeups.list(args.status);
      case 'wakeup_cancel':
        return wakeups.cancel(args.id);
      case 'charter_create':
        return copilot.createCharter({
          sessionId: args.session_id || null,
          workspaceId: args.workspace_id || null,
          title: args.title,
          goal: args.goal,
          acceptanceCriteria: args.acceptance_criteria,
          constraints: args.constraints,
          driverModel: args.driver_model,
          navigatorModel: args.navigator_model,
          cadenceSteps: args.cadence_steps,
        });
      case 'copilot_report_step': {
        const stepResult = copilot.reportStep({
          charterId: args.charter_id,
          sessionId: args.session_id || null,
          tool: args.tool,
          target: args.target,
          summary: args.summary,
          status: args.status || 'ok',
          isExternalSideEffect: Boolean(args.is_external_side_effect),
        });
        if (stepResult.needsNavigatorReview && args.auto_evaluate !== false) {
          try {
            const autoReview = await maybeRunNavigator({
              charterId: stepResult.charterId,
              reason: `Triggers: ${stepResult.triggers.join(', ')}`,
            });
            if (autoReview) {
              stepResult.navigatorVerdict = autoReview.applied;
            }
          } catch (err) {
            stepResult.navigatorError = err.message;
          }
        }
        return stepResult;
      }
      case 'copilot_pre_action_gate': {
        const opened = copilot.requestPreActionGate({
          charterId: args.charter_id,
          sessionId: args.session_id || null,
          action: args.action,
          target: args.target,
          payloadPreview: args.payload_preview,
          rationale: args.rationale,
        });
        if (args.auto_evaluate !== false) {
          try {
            const autoReview = await maybeRunNavigator({
              charterId: opened.gate.charterId,
              reason: `Pre-Action Gate for irreversible action '${opened.gate.action}' on '${opened.gate.target}'`,
              pendingGate: opened.gate,
            });
            if (autoReview) {
              opened.navigatorVerdict = autoReview.applied;
            }
          } catch (err) {
            opened.navigatorError = err.message;
          }
        }
        return opened;
      }
      case 'copilot_run_navigator_review': {
        const res = await maybeRunNavigator({
          charterId: args.charter_id,
          sessionId: args.session_id || null,
          reason: args.reason || 'Explicit Navigator review requested',
        });
        if (!res) {
          return { skipped: true, info: navigatorLlm?.getInfo() || { configured: false } };
        }
        return res.applied;
      }
      case 'copilot_navigator_verdict':
        return copilot.submitVerdict({
          charterId: args.charter_id,
          sessionId: args.session_id || null,
          gateId: args.gate_id,
          decision: args.decision,
          note: args.note,
          newPlan: args.new_plan,
        });
      case 'copilot_pre_exit_gate':
        return copilot.evaluatePreExitGate(args.charter_id || null, args.session_id || null);
      case 'copilot_poll_directives':
        return {
          directives: bridge.pollPending({
            sessionId: args.session_id || null,
            acknowledge: args.acknowledge !== false,
          }),
        };
      case 'rguard_status':
        return rguardMetrics.getSnapshot();
      case 'session_spawn_nested':
        return sessions.spawnSession({
          parentId: args.parent_id || null,
          title: args.title,
          goal: args.goal,
          role: args.role || 'worker',
          model: args.model || null,
          workspace: args.workspace || null,
          runNow: Boolean(args.run_now),
        });
      case 'session_tree_list':
        return sessions.getState(args.root_id || null);
      case 'session_message':
        return sessions.sendMessage({
          fromSessionId: args.from_session_id || 'agent',
          toSessionId: args.to_session_id,
          message: args.message,
        });
      case 'session_update_status':
        return sessions.updateStatus({
          sessionId: args.session_id,
          status: args.status,
          summary: args.summary ?? null,
        });
      default:
        throw new Error(`Unknown MCP tool: ${name}`);
    }
  }

  return async function handleJsonRpc(msg) {
    const id = msg.id ?? null;
    try {
      if (msg.method === 'initialize') {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: '2025-03-26',
            capabilities: { tools: {} },
            serverInfo: { name: 'dsh-vault-sidecar', version: '0.2.0' },
          },
        };
      }
      if (msg.method === 'notifications/initialized') {
        return null;
      }
      if (msg.method === 'tools/list') {
        return { jsonrpc: '2.0', id, result: { tools } };
      }
      if (msg.method === 'tools/call') {
        const result = await callTool(msg.params?.name, msg.params?.arguments || {});
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          },
        };
      }
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not found: ${msg.method}` },
      };
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32000, message: err.message },
      };
    }
  };
}
