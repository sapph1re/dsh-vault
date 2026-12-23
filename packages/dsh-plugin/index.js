import { randomUUID } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';

/**
 * Native DeepSeek Harness Host Plugin (`@dsh-vault/dsh-plugin`).
 *
 * Runs directly inside `dsh-desktop-host` (and `dsh --profile web`):
 * 1. Injects concise native behavioral instructions via `ctx.systemPrompt.section`
 *    into EVERY session (turn/wakeup lifecycle, nested sessions, Pair Mode, `ram-allow`).
 * 2. Registers native host-plane tools via `ctx.tools.register` (`dsh_wakeup_*`,
 *    `dsh_nested_*`, `dsh_pair_*`, `dsh_rguard_status`) that automatically bind
 *    `exec.agent.id` (calling sessionId) and `exec.agent.cwd` (workspace path).
 * 3. Automatically observes Driver tool calls in Pair Mode via `ctx.on('tools/post-execute')`,
 *    running zero-token loop/error heuristics, invoking the peer Navigator LLM when triggered,
 *    switching live models on `swap_roles`, and injecting Navigator steers via `additionalContexts`.
 * 4. Places newly spawned nested child sessions physically underneath their parent in the
 *    Left Sidebar via `workspace.insertSessionBefore(...)`.
 * 5. Serves same-origin authenticated `/dsh-vault-api/*` routes on `ctx.webServer`
 *    (fail-closed via `ctx.connection.requestRejection`).
 */

export const name = 'dsh-vault-plugin';

const ROUTE_PREFIX = '/dsh-vault-api';
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_SSE_BUF_CHARS = 512 * 1024;

const SELF_TOOL_PREFIX = 'dsh_';

const GENERIC_TOOL_OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    ok: { type: 'boolean' },
    summary: { type: 'string' },
    data: { type: 'string' },
  },
  required: ['ok', 'summary'],
};

function makeTool({ name: toolName, description, properties = {}, required = [], execute, presentCall }) {
  const parameters = {
    type: 'object',
    properties,
    ...(required.length > 0 ? { required } : {}),
  };
  return {
    name: toolName,
    description,
    parameters,
    output: {
      schema: GENERIC_TOOL_OUTPUT_SCHEMA,
      render: (_args, value) => [{
        type: 'text',
        text: value?.data ? `${value.summary}\n${value.data}` : String(value?.summary ?? ''),
      }],
    },
    execute: async (args, exec) => {
      try {
        const res = await execute(args || {}, exec);
        return {
          ok: true,
          summary: String(res?.summary ?? 'OK'),
          ...(res?.data !== undefined ? { data: typeof res.data === 'string' ? res.data : JSON.stringify(res.data) } : {}),
        };
      } catch (err) {
        return {
          ok: false,
          summary: `Error: ${err?.message || String(err)}`,
        };
      }
    },
    ...(presentCall ? { presentCall } : {}),
  };
}

function getSidecarBaseUrl() {
  return (process.env.DSH_VAULT_SIDECAR_URL || 'http://127.0.0.1:43118').replace(/\/$/, '');
}

function getSidecarToken() {
  return process.env.DSH_VAULT_SIDECAR_TOKEN || '';
}

function sidecarAuthHeaders(extra = {}) {
  const token = getSidecarToken();
  return token ? { ...extra, authorization: `Bearer ${token}` } : { ...extra };
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    req.on('data', (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > MAX_BODY_BYTES) {
        req.destroy();
        fail(Object.assign(new Error('Body too large'), { status: 413 }));
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (err) { reject(Object.assign(err, { status: 400 })); }
    });
    req.on('error', fail);
  });
}

function sendJson(res, status, data) {
  if (res.headersSent || res.writableEnded) return;
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

async function sidecarFetch(pathname, { method = 'GET', body = null, timeoutMs = 15000 } = {}) {
  const url = `${getSidecarBaseUrl()}${pathname}`;
  const headers = sidecarAuthHeaders();
  const init = {
    method,
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  };
  if (body !== null) {
    headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const resp = await fetch(url, init);
  const text = await resp.text();
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : {}; } catch { parsed = { raw: text }; }
  if (!resp.ok) {
    const err = new Error(parsed?.error || `Sidecar HTTP ${resp.status}`);
    err.status = resp.status;
    throw err;
  }
  return parsed;
}

async function listAvailableModels(ctx) {
  const models = [];
  const seen = new Set();
  const add = (provider, model, displayName = null) => {
    if (!provider || !model) return;
    const key = `${provider}/${model}`;
    if (seen.has(key)) return;
    seen.add(key);
    models.push({ provider, model, key, label: displayName ? `${displayName} · ${model}` : key });
  };

  try {
    const sc = ctx.get('sessionController');
    if (sc && typeof sc.modelCatalog === 'function') {
      const cat = await sc.modelCatalog();
      const groups = Array.isArray(cat?.groups) ? cat.groups : Array.isArray(cat?.providers) ? cat.providers : [];
      for (const g of groups) {
        const pId = g.id || g.provider;
        const pName = g.name || g.displayName || pId;
        for (const m of g.models || []) {
          add(pId, typeof m === 'string' ? m : (m.id || m.model), pName);
        }
      }
    }
  } catch {}

  if (models.length === 0) {
    try {
      const llm = ctx.get('llm');
      if (llm && typeof llm.listProviders === 'function') {
        for (const p of llm.listProviders() || []) {
          const pId = typeof p === 'string' ? p : (p.id || p.provider);
          const pName = typeof p === 'string' ? p : (p.name || p.displayName || pId);
          if (!pId || typeof llm.listModels !== 'function') continue;
          try {
            const list = (await llm.listModels(pId)) || [];
            for (const m of list) {
              add(pId, typeof m === 'string' ? m : (m.id || m.model), pName);
            }
          } catch {
            // Skip failing/unconfigured provider without aborting remaining providers!
          }
        }
      }
    } catch {}
  }

  return models;
}

/**
 * Resolve the TRUE active provider/model of a DSH session whether it is streaming,
 * idle in memory, cold on disk, or a brand-new blank session.
 */
async function getSessionCurrentModel(ctx, sessionId) {
  const fmt = (sel) => (sel?.provider && sel?.model ? `${sel.provider}/${sel.model}` : null);
  if (sessionId) {
    // 1. Live mounted agent in memory
    try {
      const agent = ctx.get('agents')?.get?.(sessionId);
      const cur = fmt(agent?.model?.current?.());
      if (cur) return cur;
    } catch {}

    // 2. Live session projections in memory (works for idle open sessions!)
    try {
      const liveSession = ctx.get('sessions')?.get?.(sessionId);
      if (liveSession) {
        const proj = ctx.get('sessionProjections')?.getProjections?.(liveSession);
        const ms = proj?.values?.modelSelection;
        const cur = fmt(ms?.next || ms?.pending || ms?.lastUsed);
        if (cur) return cur;
      }
    } catch {}

    // 3. SessionController projections (works even for cold on-disk sessions!)
    try {
      const sc = ctx.get('sessionController');
      if (sc && typeof sc.projections === 'function') {
        const res = await sc.projections({ sessionId }, new AbortController().signal);
        const ms = res?.values?.modelSelection;
        const cur = fmt(ms?.next || ms?.pending || ms?.lastUsed);
        if (cur) return cur;
      }
    } catch {}
  }

  // 4. Workspace/global default model (for brand-new blank sessions!)
  try {
    const adm = ctx.get('agentDefaultModel');
    const def = typeof adm?.currentSelection === 'function' ? adm.currentSelection() : null;
    const cur = fmt(def);
    if (cur) return cur;
  } catch {}

  return null;
}

async function resolveProviderAndModel(ctx, rawModel) {
  if (!rawModel || rawModel === 'default') return null;
  const trimmed = String(rawModel).trim();
  const catalog = await listAvailableModels(ctx);
  const exact = catalog.find((m) => m.key === trimmed || m.model === trimmed);
  if (exact) return { provider: exact.provider, model: exact.model };
  // Also match case-insensitively on model suffix
  const lower = trimmed.toLowerCase();
  const ci = catalog.find((m) => m.key.toLowerCase() === lower || m.model.toLowerCase() === lower);
  if (ci) return { provider: ci.provider, model: ci.model };
  const slash = trimmed.indexOf('/');
  if (slash > 0) {
    return { provider: trimmed.slice(0, slash), model: trimmed.slice(slash + 1) };
  }
  return null;
}

async function selectLiveModel(ctx, sessionId, rawModel) {
  if (!sessionId || !rawModel) return { switched: false, error: 'Missing sessionId or model' };
  const sc = ctx.get('sessionController');
  const cmds = sc?.commands || sc;
  if (!cmds || typeof cmds.selectModel !== 'function') {
    return { switched: false, error: 'sessionController.selectModel unavailable' };
  }
  const resolved = await resolveProviderAndModel(ctx, rawModel);
  if (!resolved) return { switched: false, error: `Model not found in catalog: ${rawModel}` };
  try {
    await cmds.selectModel({ sessionId, ...resolved });
    return { switched: true, error: null, resolved };
  } catch (err) {
    ctx.logger?.warn?.(`[dsh-vault-plugin] selectLiveModel(${sessionId}, ${resolved.provider}/${resolved.model}) failed: ${err?.message || err}`);
    return { switched: false, error: err?.message || String(err), resolved };
  }
}

async function promptLiveSession(ctx, sessionId, text, { mode = 'steer' } = {}) {
  if (!sessionId || !text) return { delivered: false, reason: 'missing_session_or_text' };
  const sc = ctx.get('sessionController');
  const cmds = sc?.commands || sc;
  if (!cmds || typeof cmds.prompt !== 'function') {
    return { delivered: false, reason: 'sessionController_unavailable' };
  }
  const request = {
    sessionId,
    requestId: randomUUID(),
    content: [{ type: 'text', text }],
    mode,
  };
  try {
    if (sc?.commands && typeof sc.commands.prompt === 'function') {
      await sc.commands.prompt(request, { kind: 'user' });
    } else {
      await sc.prompt(request);
    }
    return { delivered: true, mode };
  } catch (err) {
    ctx.logger?.warn?.(`[dsh-vault-plugin] promptLiveSession(${sessionId}, ${mode}) failed: ${err.message}`);
    return { delivered: false, reason: err.message };
  }
}

function findWorkspaceForSession(ctx, sessionId, cwd = null) {
  try {
    const reg = ctx.get('workspaceRegistry');
    if (!reg || typeof reg.list !== 'function') return null;
    const all = reg.list() || [];
    if (sessionId) {
      const bySession = all.find((w) => Array.isArray(w.sessionIds) && w.sessionIds.includes(sessionId));
      if (bySession) return bySession;
    }
    if (cwd) {
      const clean = String(cwd).replace(/\/+$/, '');
      const byPath = all.find((w) => String(w.path || '').replace(/\/+$/, '') === clean);
      if (byPath) return byPath;
    }
  } catch {}
  return null;
}

/**
 * Physically place `childDshId` directly underneath `parentDshId` (after any existing
 * nested descendants of `parentDshId`) in the Left Sidebar workspace list!
 */
async function placeChildUnderParent(ctx, parentDshId, childDshId, workspaceId, parentByChild) {
  if (!parentDshId || !childDshId || parentDshId === childDshId) return false;
  try {
    const reg = ctx.get('workspaceRegistry');
    if (!reg) return false;
    const ws = (workspaceId && typeof reg.get === 'function' ? reg.get(workspaceId) : null)
      || findWorkspaceForSession(ctx, parentDshId)
      || findWorkspaceForSession(ctx, childDshId);
    if (!ws || typeof ws.insertSessionBefore !== 'function') return false;

    const ids = Array.isArray(ws.sessionIds) ? ws.sessionIds : [];
    const parentIdx = ids.indexOf(parentDshId);
    if (parentIdx === -1 || !ids.includes(childDshId)) return false;

    // Helper: is `candidateId` a descendant of `parentDshId`?
    const isDescendant = (candidateId) => {
      let cur = parentByChild.get(candidateId);
      const seen = new Set([candidateId]);
      while (cur && !seen.has(cur)) {
        if (cur === parentDshId) return true;
        seen.add(cur);
        cur = parentByChild.get(cur);
      }
      return false;
    };

    // Find the first session after parent that is NOT already a descendant of parent (and not childDshId)
    let anchorId = undefined;
    for (let i = parentIdx + 1; i < ids.length; i += 1) {
      const id = ids[i];
      if (id === childDshId) continue;
      if (!isDescendant(id)) {
        anchorId = id;
        break;
      }
    }

    await ws.insertSessionBefore(childDshId, anchorId);
    return true;
  } catch (err) {
    ctx.logger?.warn?.(`[dsh-vault-plugin] placeChildUnderParent(${parentDshId} -> ${childDshId}) skipped: ${err.message}`);
    return false;
  }
}

function openSidecarRequest(pathname, headers = {}) {
  const parsedUrl = new URL(`${getSidecarBaseUrl()}${pathname}`);
  const transport = parsedUrl.protocol === 'https:' ? https : http;
  const defaultPort = parsedUrl.protocol === 'https:' ? 443 : 80;
  return transport.request({
    hostname: parsedUrl.hostname,
    port: parsedUrl.port || defaultPort,
    path: `${parsedUrl.pathname}${parsedUrl.search}`,
    method: 'GET',
    headers: sidecarAuthHeaders(headers),
  });
}

function extractStepTarget(args) {
  if (!args || typeof args !== 'object') return '';
  for (const key of ['path', 'file_path', 'file', 'url', 'command', 'cmd', 'query', 'pattern', 'target', 'to_session_id']) {
    if (typeof args[key] === 'string' && args[key].trim()) {
      return args[key].trim().slice(0, 140);
    }
  }
  return '';
}

function extractResultInfo(result) {
  if (!result) return { status: 'ok', summary: '' };
  const isErr = Boolean(result.isError || result.error || result.status === 'error');
  let text = '';
  if (typeof result.error === 'string') text = result.error;
  else if (result.error?.message) text = result.error.message;
  else if (typeof result.output === 'string') text = result.output;
  else if (Array.isArray(result.content)) {
    text = result.content.map((b) => (typeof b?.text === 'string' ? b.text : '')).filter(Boolean).join(' ');
  } else if (typeof result.text === 'string') {
    text = result.text;
  }
  const clean = text.replace(/\s+/g, ' ').trim().slice(0, 260);
  const isRguardKill = /RESOURCE_GUARD|rguard.*killed|OOM|memory limit exceeded/i.test(clean);
  return {
    status: isRguardKill ? 'resource_killed' : isErr ? 'error' : 'ok',
    summary: clean,
  };
}

function formatNavigatorChatSteer(verdict, { modelSwitched = false, newDriver = null } = {}) {
  const decision = verdict?.decision || 'steer';
  const vid = verdict?.id ? ` · ${verdict.id}` : '';
  const nav = verdict?.byNavigator ? ` (${verdict.byNavigator})` : '';
  const prevDriver = verdict?.againstDriver || 'previous Driver';
  const lines = [
    `[NAVIGATOR · ${decision}${vid}]${nav}`,
    decision === 'swap_roles' && modelSwitched && newDriver
      ? `LIVE ROLE HANDOFF: You (${newDriver}) are now the active Driver; ${prevDriver} is now watching as Navigator. Stop the previous unproductive pattern and execute the new plan immediately.`
      : '',
    verdict?.note ? String(verdict.note).trim() : '',
    verdict?.newPlan ? `New plan: ${String(verdict.newPlan).trim()}` : '',
  ].filter(Boolean);
  return lines.join('\n');
}

async function archiveNestedDshSessions(ctx, dshSessionIds, { skipCancelFor = null } = {}) {
  const archived = [];
  const errors = [];
  const reg = ctx.get('workspaceRegistry');
  const wc = ctx.get('workspaceController');
  const agents = ctx.get('agents');

  for (const sid of dshSessionIds || []) {
    if (!sid) continue;
    try {
      // Stop any live agent activity cleanly before archiving (skip cancelling the calling child itself mid-return)
      if (sid !== skipCancelFor) {
        const liveAgent = agents?.get?.(sid);
        if (liveAgent && typeof liveAgent.cancel === 'function') {
          try { liveAgent.cancel({ kind: 'archived', reason: 'Closed by parent session' }); } catch {}
        }
      }
      if (reg && typeof reg.archiveSession === 'function') {
        await reg.archiveSession(sid, { stopActivity: true });
      } else if (wc && typeof wc.archiveSession === 'function') {
        await wc.archiveSession({ sessionId: sid, stopActivity: true });
      }
      archived.push(sid);
    } catch (err) {
      // Ignore already-unknown/already-archived sessions gracefully
      if (/UnknownSession|not found|already archived/i.test(err?.message || '')) {
        archived.push(sid);
      } else {
        errors.push({ sessionId: sid, error: err?.message || String(err) });
      }
    }
  }
  return { archived, errors };
}

const RUNTIME_PROMPT_TEXT = [
  '## Autonomous Runtime Capabilities (DSH Vault)',
  '',
  '1. **Turn & Wakeup Model**: Ending your turn without calling a tool stops execution completely — nobody will resume you automatically. Whenever you start a background job, long build, server, or async wait that you must check later, ALWAYS call `dsh_wakeup_schedule` (`timer`, `job_pid`, or `file_change`) BEFORE ending your turn.',
  '2. **Nested Sessions**: For independent sub-tasks that deserve clean isolated context or parallel execution, call `dsh_nested_spawn` to create a real nested child session (it appears directly under your session in the Left Sidebar and has its own context & subagents). Check existing children with `dsh_nested_list` and **reuse** an active child via `dsh_nested_message` for follow-up work instead of spawning duplicates. For one-shot tasks, set `auto_close: true` on `dsh_nested_spawn`, or call `dsh_nested_close(session_ids=[...])` once you have finished using a child session so the sidebar stays tidy (transcripts remain safely archived). After spawning nested children, either call `dsh_nested_wait` to wait for their results OR end your turn cleanly (children automatically steer/wake you as soon as they call `dsh_nested_status`). Do NOT pass `dsh_nested_spawn` session IDs to `wait_agent` (that is only for built-in subagents). If you are a nested child session, always report completion or blockers upward via `dsh_nested_status`.',
  '3. **Pair Mode (`Driver ↔ Navigator`)**: Two equal peer models oversee this session together. When Pair Mode is active (or requested by the user), call `dsh_pair_charter` once to set a concise goal, acceptance criteria, and constraints. Your tool steps are monitored automatically in the background by the peer Navigator — you do NOT need to report every step manually. Treat incoming `[NAVIGATOR · steer]` and `[NAVIGATOR · interrupt_and_redirect]` messages as high-priority peer directives that you MUST address immediately; if you ignore repeated interventions, the Navigator will trigger `swap_roles` and take over the live Driver seat. Before irreversible external side effects (emails, messages, public posts, destructive deletes/APIs), call `dsh_pair_pre_action_gate`; before finishing a paired task, call `dsh_pair_pre_exit_gate`.',
  '4. **Resource Guard (`rguard`)**: Whole-tree RAM protection is active on this machine. For legitimately memory-heavy commands (builds, compilers, ML, large test suites), wrap them with `ram-allow <GB> --note "<reason>" -- <command>`. Use `dsh_rguard_status` to check current memory or recent OOM stops.',
].join('\n');

export function apply(ctx) {
  // Fast in-memory caches synced atomically from Sidecar (zero overhead on idle/non-paired sessions!)
  let activePairSessions = new Set();
  let parentByChild = new Map();
  let dshIdByNodeId = new Map();
  let preferredNavigatorCache = null;
  const nestedStatusWaiters = new Set();
  const activeNestedWaitParents = new Set();

  // Venice.ai subscription/credits cache (60s TTL, zero secrets ever exposed to browser)
  const VENICE_CACHE_TTL_MS = 60_000;
  let veniceCache = null;
  let veniceCacheAt = 0;
  let veniceInFlight = null;
  let veniceBillingDenied = false;

  const resolveVeniceCredentials = async () => {
    const baseUrl = (process.env.VENICE_BASE_URL || 'https://api.venice.ai/api/v1').replace(/\/$/, '');
    let apiKey = null;
    let adminKey = null;
    try {
      const creds = ctx.get('credentials');
      if (creds && typeof creds.resolve === 'function') {
        const rAdmin = await creds.resolve('VENICE_ADMIN_API_KEY');
        if (rAdmin?.value) adminKey = String(rAdmin.value).trim();
        const rKey = await creds.resolve('VENICE_API_KEY');
        if (rKey?.value) apiKey = String(rKey.value).trim();
        if (!apiKey && creds.values instanceof Map) {
          for (const [ref, val] of creds.values.entries()) {
            if (typeof ref === 'string' && /venice/i.test(ref) && typeof val === 'string' && val.trim()) {
              apiKey = val.trim();
              break;
            }
          }
        }
      }
    } catch {}
    if (!adminKey && process.env.VENICE_ADMIN_API_KEY) adminKey = String(process.env.VENICE_ADMIN_API_KEY).trim();
    if (!apiKey && process.env.VENICE_API_KEY) apiKey = String(process.env.VENICE_API_KEY).trim();
    return { baseUrl, apiKey: apiKey || adminKey || null, adminKey: adminKey || null };
  };

  const fetchVeniceQuota = async ({ force = false } = {}) => {
    if (!force && veniceCache && Date.now() - veniceCacheAt < VENICE_CACHE_TTL_MS) {
      return veniceCache;
    }
    if (veniceInFlight) return veniceInFlight;

    veniceInFlight = (async () => {
      try {
        const { baseUrl, apiKey, adminKey } = await resolveVeniceCredentials();
        if (!apiKey) {
          veniceCache = { configured: false };
          veniceCacheAt = Date.now();
          return veniceCache;
        }

        // Load user's saved plan quota & optional monthly renewal day from Sidecar preferences
        let monthlyCredits = 22500;
        let renewalDay = null;
        try {
          const prefRes = await sidecarFetch('/api/preferences', { timeoutMs: 3000 });
          if (Number.isFinite(Number(prefRes?.preferences?.veniceMonthlyCredits))) {
            monthlyCredits = Number(prefRes.preferences.veniceMonthlyCredits);
          }
          const rawDay = prefRes?.preferences?.veniceRenewalDay;
          if (rawDay !== null && rawDay !== undefined && Number.isInteger(Number(rawDay)) && Number(rawDay) >= 1 && Number(rawDay) <= 31) {
            renewalDay = Number(rawDay);
          }
        } catch {}

        const rlRes = await fetch(`${baseUrl}/api_keys/rate_limits`, {
          method: 'GET',
          headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json' },
          signal: AbortSignal.timeout(8000),
        });
        if (!rlRes.ok) {
          const errText = await rlRes.text().catch(() => '');
          const errPayload = {
            configured: true,
            available: false,
            error: `Venice API HTTP ${rlRes.status}${errText ? `: ${errText.slice(0, 120)}` : ''}`,
            monthlyCredits,
            fetchedAt: new Date().toISOString(),
          };
          veniceCache = errPayload;
          veniceCacheAt = Date.now() - Math.floor(VENICE_CACHE_TTL_MS * 0.6); // retry sooner on error
          return errPayload;
        }
        const rlJson = await rlRes.json();
        const data = rlJson?.data || rlJson || {};
        const balances = data.balances || {};

        let billingData = null;
        if (adminKey || !veniceBillingDenied) {
          try {
            const bRes = await fetch(`${baseUrl}/billing/balance`, {
              method: 'GET',
              headers: { authorization: `Bearer ${adminKey || apiKey}`, accept: 'application/json' },
              signal: AbortSignal.timeout(5000),
            });
            if (bRes.ok) {
              billingData = await bRes.json();
            } else if (bRes.status === 401 || bRes.status === 403) {
              if (!adminKey) veniceBillingDenied = true;
            }
          } catch {}
        }

        const bObj = billingData?.balances || {};
        const num = (...vals) => {
          for (const v of vals) {
            if (v !== undefined && v !== null && Number.isFinite(Number(v))) return Number(v);
          }
          return null;
        };

        const bundledUsd = num(bObj.bundledCredits, balances.BUNDLED_CREDITS, balances.bundledCredits);
        const usd = num(bObj.usd, balances.USD, balances.usd) ?? 0;
        const diem = num(bObj.diem, balances.DIEM, balances.diem) ?? 0;
        const earnedUsd = num(bObj.earnedCredits, balances.EARNED_CREDITS, balances.earnedCredits) ?? 0;

        // Venice standard rate: $1 USD = 100 credits
        const hasBundled = bundledUsd !== null;
        const primaryUsd = hasBundled ? bundledUsd : (usd > 0 ? usd : 0);
        const availableCredits = Math.max(0, Math.round(primaryUsd * 100));
        const poolCredits = Math.max(monthlyCredits, availableCredits);
        const usedCredits = Math.max(0, poolCredits - availableCredits);
        const usedPct = poolCredits > 0 ? Math.min(100, Math.max(0, Math.round((usedCredits / poolCredits) * 100))) : 0;

        const result = {
          configured: true,
          available: true,
          source: hasBundled ? 'bundled_credits' : 'usd_balance',
          apiTier: data.apiTier?.id || (data.apiTier?.isCharged ? 'paid' : 'free'),
          accessPermitted: data.accessPermitted !== false,
          consumptionCurrency: billingData?.consumptionCurrency || null,
          bundledUsd: hasBundled ? bundledUsd : null,
          bundledCredits: hasBundled ? Math.round(bundledUsd * 100) : null,
          usd,
          usdCredits: Math.round(usd * 100),
          diem,
          diemEpochAllocation: num(billingData?.diemEpochAllocation),
          earnedCredits: Math.round(earnedUsd * 100),
          monthlyCredits,
          renewalDay,
          poolCredits,
          availableCredits,
          usedCredits,
          usedPct,
          nextEpochBegins: data.nextEpochBegins || null,
          fetchedAt: new Date().toISOString(),
        };
        veniceCache = result;
        veniceCacheAt = Date.now();
        return result;
      } catch (err) {
        return {
          configured: true,
          available: false,
          error: err?.message || 'Failed to reach Venice API',
          fetchedAt: new Date().toISOString(),
        };
      } finally {
        veniceInFlight = null;
      }
    })();

    return veniceInFlight;
  };

  const syncBadgesFromSidecar = async () => {
    try {
      const data = await sidecarFetch('/api/badges', { timeoutMs: 4000 });
      const nextPair = new Set();
      const nextParents = new Map();
      const nextNodeMap = new Map();
      if (data.preferredNavigatorModel) preferredNavigatorCache = data.preferredNavigatorModel;
      for (const [sid, info] of Object.entries(data.badges || {})) {
        if (info?.hasCharter) nextPair.add(sid);
        if (info?.nested?.parentDshSessionId) {
          nextParents.set(sid, info.nested.parentDshSessionId);
        }
        if (info?.nested?.nodeId && info?.nested?.dshSessionId) {
          nextNodeMap.set(info.nested.nodeId, info.nested.dshSessionId);
        }
      }
      activePairSessions = nextPair;
      parentByChild = nextParents;
      dshIdByNodeId = nextNodeMap;
    } catch {}
  };

  // Helper shared by both native `dsh_nested_spawn` tool and `/dsh-vault-api/sessions/spawn`
  const spawnRealChildSession = async ({
    parentId = null,
    parentDshSessionId = null,
    parentTitle = null,
    title,
    goal,
    role = 'worker',
    model = null,
    workspace = null,
    workspaceId = null,
    dshSessionId = null,
    runNow = true,
    autoClose = false,
  }) => {
    // Preflight sidecar reachability BEFORE minting a real DSH session (avoids orphaned sessions!)
    await sidecarFetch('/api/health', { timeoutMs: 4000 });

    const sc = ctx.get('sessionController');
    const cmds = sc?.commands || sc;
    let realDshSessionId = dshSessionId || null;
    let modelSwitchError = null;

    let resolvedWorkspaceId = workspaceId || null;
    let resolvedWorkspacePath = workspace || null;
    if (!resolvedWorkspaceId) {
      const ws = findWorkspaceForSession(ctx, parentDshSessionId, workspace);
      if (ws) {
        resolvedWorkspaceId = ws.workspaceId || ws.id || null;
        if (!resolvedWorkspacePath) resolvedWorkspacePath = ws.path || null;
      }
    }

    if (!realDshSessionId && cmds && typeof cmds.create === 'function') {
      const createReq = {};
      if (resolvedWorkspaceId) createReq.workspaceId = resolvedWorkspaceId;
      else if (resolvedWorkspacePath) createReq.cwd = resolvedWorkspacePath;
      const created = await cmds.create(createReq);
      realDshSessionId = created.sessionId;

      if (title && typeof cmds.rename === 'function') {
        try { await cmds.rename({ sessionId: realDshSessionId, title }); } catch {}
      }
      if (model && model !== 'default') {
        const sw = await selectLiveModel(ctx, realDshSessionId, model);
        if (!sw.switched && sw.error) modelSwitchError = sw.error;
      }
    }

    const node = await sidecarFetch('/api/sessions/spawn', {
      method: 'POST',
      body: {
        parentId,
        parentDshSessionId,
        parentTitle,
        title,
        goal,
        role,
        model: model || 'default',
        workspace: resolvedWorkspacePath,
        workspaceId: resolvedWorkspaceId,
        dshSessionId: realDshSessionId,
        runNow: Boolean(runNow),
        autoClose: Boolean(autoClose),
      },
    });

    if (realDshSessionId && node?.id) {
      dshIdByNodeId.set(node.id, realDshSessionId);
    }
    const authoritativeParentDshId = (node?.parentId && dshIdByNodeId.get(node.parentId))
      || (String(node?.parentId || '').startsWith('session-') ? node.parentId : null)
      || parentDshSessionId;
    if (authoritativeParentDshId && realDshSessionId && authoritativeParentDshId !== realDshSessionId) {
      parentByChild.set(realDshSessionId, authoritativeParentDshId);
      await placeChildUnderParent(ctx, authoritativeParentDshId, realDshSessionId, resolvedWorkspaceId, parentByChild);
    }

    let promptDelivery = null;
    if (runNow !== false && realDshSessionId && goal) {
      const parentLabel = parentTitle || parentDshSessionId || 'Master Session';
      const kickoff = [
        `[NESTED SESSION] Role: ${node.role} | Parent: ${parentLabel}`,
        `Goal: ${node.goal}`,
        `When done or blocked, call dsh_nested_status(status="done"|"blocked"|"failed", summary="<concise result>") so your parent session receives your report.`,
      ].join('\n');
      promptDelivery = await promptLiveSession(ctx, realDshSessionId, kickoff);
    }

    return { node, dshSessionId: realDshSessionId, promptDelivery, modelSwitchError };
  };

  // ── 1. Background SSE listener (wakeups + nested status + activePairSessions sync) ──
  ctx.effect(() => {
    let closed = false;
    let activeReq = null;
    let reconnectTimer = null;

    const scheduleReconnect = (delayMs = 3000) => {
      if (closed) return;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        connectSse();
      }, delayMs);
    };

    const connectSse = () => {
      if (closed) return;
      if (activeReq) {
        try { activeReq.destroy(); } catch {}
        activeReq = null;
      }
      let req;
      try {
        req = openSidecarRequest('/api/events', { accept: 'text/event-stream' });
      } catch {
        scheduleReconnect(4000);
        return;
      }
      activeReq = req;
      req.on('response', (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          scheduleReconnect(3500);
          return;
        }
        syncBadgesFromSidecar();
        let buf = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          buf += chunk;
          if (buf.length > MAX_SSE_BUF_CHARS) {
            buf = buf.slice(-MAX_SSE_BUF_CHARS);
          }
          const frames = buf.split('\n\n');
          buf = frames.pop() || '';
          for (const frame of frames) {
            const line = frame.split('\n').find((l) => l.startsWith('data: '));
            if (!line) continue;
            let evt;
            try { evt = JSON.parse(line.slice(6)); } catch { continue; }

            if (evt.type === 'charter_created' && evt.sessionId) {
              activePairSessions.add(evt.sessionId);
            } else if (evt.type === 'charter_closed' && evt.sessionId) {
              activePairSessions.delete(evt.sessionId);
            } else if (evt.type === 'nested_session_spawned' && evt.session?.dshSessionId && evt.session?.parentId) {
              syncBadgesFromSidecar();
            } else if (evt.type === 'nested_session_closed') {
              syncBadgesFromSidecar();
            } else if (evt.type === 'nested_session_updated' && evt.session) {
              for (const waiter of nestedStatusWaiters) {
                try { waiter(evt.session); } catch {}
              }
            } else if (evt.type === 'preferences_updated') {
              veniceCacheAt = 0;
            } else if (evt.type === 'wakeup_fired' && evt.wakeup?.sessionId && evt.wakeup.sessionId !== 'default') {
              const wk = evt.wakeup;
              const msg = `[WAKEUP:${wk.id}] (${wk.reason})\n${wk.prompt}`;
              promptLiveSession(ctx, wk.sessionId, msg).then((resDel) => {
                if (!resDel.delivered) {
                  ctx.logger?.warn?.(`[dsh-vault-plugin] Wakeup ${wk.id} delivery failed for ${wk.sessionId}: ${resDel.reason}`);
                }
              }).catch(() => {});
            }
          }
        });
        res.on('end', () => scheduleReconnect(2500));
        res.on('close', () => scheduleReconnect(2500));
        res.on('error', () => scheduleReconnect(3000));
      });
      req.on('error', () => scheduleReconnect(3000));
      req.end();
    };

    syncBadgesFromSidecar();
    connectSse();
    return () => {
      closed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      try { activeReq?.destroy(); } catch {}
      activeReq = null;
    };
  }, 'dsh-vault-plugin: sidecar event listener');

  // ── 2. Native System Prompt Section (active in EVERY session automatically) ──
  ctx.inject(['systemPrompt'], (spCtx) => {
    try {
      spCtx.systemPrompt.section({
        name: 'dsh-vault:runtime',
        order: 90,
        text: RUNTIME_PROMPT_TEXT,
      });
    } catch (err) {
      ctx.logger?.warn?.(`[dsh-vault-plugin] systemPrompt.section failed: ${err.message}`);
    }
  });

  // ── 3. Native Host-Plane Agent Tools (`exec.agent.id` auto-bound!) ──────────
  ctx.inject(['tools'], (tCtx) => {
    const registerSafe = (def) => {
      try {
        tCtx.tools.register(def);
      } catch (err) {
        ctx.logger?.warn?.(`[dsh-vault-plugin] Failed to register tool ${def.name}: ${err.message}`);
      }
    };

    registerSafe(makeTool({
      name: 'dsh_wakeup_schedule',
      description: 'Schedule a durable autonomous wakeup that resumes THIS session later. Use before ending your turn whenever a background job, build, server, or async wait must be checked later.',
      properties: {
        kind: { type: 'string', enum: ['timer', 'job_pid', 'file_change', 'process_exit', 'file_exists'], description: 'Trigger type: timer (seconds), job_pid / process_exit (PID exits), or file_change / file_exists (path appears/changes).' },
        prompt: { type: 'string', description: 'Concise instruction delivered to you when the wakeup fires.' },
        delay_seconds: { type: 'number', description: 'Delay in seconds (for kind="timer", e.g. 60).' },
        pid: { type: 'number', description: 'Process ID to watch (for kind="job_pid" / "process_exit").' },
        file_path: { type: 'string', description: 'Absolute file path to watch (for kind="file_change" / "file_exists").' },
      },
      required: ['kind', 'prompt'],
      presentCall: (a) => ({ card: 'generic', title: 'Schedule wakeup', kind: 'other', rawInput: a.kind === 'timer' ? `${a.delay_seconds || 60}s` : a.kind }),
      execute: async (args, exec) => {
        const sessionId = exec?.agent?.id || 'default';
        const out = await sidecarFetch('/api/wakeups/schedule', {
          method: 'POST',
          body: {
            kind: args.kind,
            sessionId,
            prompt: args.prompt,
            delaySeconds: args.delay_seconds,
            pid: args.pid,
            watchPath: args.file_path || args.watch_path,
          },
        });
        return { summary: `Wakeup ${out.id} scheduled (${out.kind}) for session ${sessionId}.`, data: out };
      },
    }));

    registerSafe(makeTool({
      name: 'dsh_wakeup_cancel',
      description: 'Cancel a previously scheduled pending wakeup by its ID.',
      properties: {
        id: { type: 'string', description: 'Wakeup ID returned by dsh_wakeup_schedule.' },
      },
      required: ['id'],
      presentCall: (a) => ({ card: 'generic', title: 'Cancel wakeup', kind: 'other', rawInput: a.id }),
      execute: async (args) => {
        const out = await sidecarFetch('/api/wakeups/cancel', { method: 'POST', body: { id: args.id } });
        return { summary: `Wakeup ${args.id} cancelled.`, data: out };
      },
    }));

    registerSafe(makeTool({
      name: 'dsh_nested_spawn',
      description: 'Spawn a real nested child session directly under THIS session in the Left Sidebar, with its own isolated context, role, optional model, and independent subagent budget. Check dsh_nested_list first to reuse existing active children when possible; pass auto_close=true for one-shot tasks.',
      properties: {
        title: { type: 'string', description: 'Short descriptive title shown in the Left Sidebar under this session.' },
        goal: { type: 'string', description: 'Clear task objective and deliverable for the child session.' },
        role: { type: 'string', description: 'Short role label (e.g. researcher, worker, verifier, implementer).' },
        model: { type: 'string', description: 'Optional provider/model key for the child session (defaults to workspace default).' },
        run_now: { type: 'boolean', description: 'Start the child session immediately with its kickoff prompt (default true).' },
        auto_close: { type: 'boolean', description: 'Automatically archive/close this child session once it reports status="done" (great for one-shot tasks; default false).' },
      },
      required: ['title', 'goal'],
      presentCall: (a) => ({ card: 'generic', title: 'Spawn nested session', kind: 'other', rawInput: a.title }),
      execute: async (args, exec) => {
        const parentDshSessionId = exec?.agent?.id || null;
        const workspace = exec?.agent?.cwd || exec?.agent?.options?.cwd || null;
        const out = await spawnRealChildSession({
          parentDshSessionId,
          title: args.title,
          goal: args.goal,
          role: args.role || 'worker',
          model: args.model || null,
          workspace,
          runNow: args.run_now !== false,
          autoClose: Boolean(args.auto_close),
        });
        return {
          summary: `Nested session "${out.node.title}" spawned (${out.dshSessionId || out.node.id})${out.promptDelivery?.delivered ? ' and started' : ''}${out.node.autoClose ? ' [auto_close]' : ''}.`,
          data: { id: out.node.id, dshSessionId: out.dshSessionId, pathName: out.node.pathName, status: out.node.status, autoClose: out.node.autoClose },
        };
      },
    }));

    registerSafe(makeTool({
      name: 'dsh_nested_list',
      description: 'List active (non-archived) nested child and descendant sessions under THIS session, including their IDs, roles, status, and summaries. Use this to reuse existing children via dsh_nested_message or decide which finished children to close via dsh_nested_close.',
      properties: {
        include_archived: { type: 'boolean', description: 'Include previously closed/archived children (default false).' },
      },
      required: [],
      presentCall: () => ({ card: 'generic', title: 'List nested sessions', kind: 'read' }),
      execute: async (args, exec) => {
        const parentId = exec?.agent?.id || '';
        const qs = new URLSearchParams({ parentId });
        if (args.include_archived) qs.set('includeArchived', '1');
        const out = await sidecarFetch(`/api/sessions/children?${qs.toString()}`, { timeoutMs: 5000 });
        const list = out.children || [];
        return {
          summary: list.length === 0
            ? 'No active nested child sessions under this session.'
            : `${list.length} nested session(s): ${list.map((c) => `${c.title} [${c.status}] (${c.dshSessionId})`).join(', ')}`,
          data: list,
        };
      },
    }));

    registerSafe(makeTool({
      name: 'dsh_nested_close',
      description: 'Stop and archive finished or unneeded nested child sessions so they are removed from the active Left Sidebar (transcripts remain safely archived). Safety: you may ONLY close your own nested descendant sessions.',
      properties: {
        session_ids: {
          type: 'array',
          items: { type: 'string' },
          description: 'List of nested child session IDs to close/archive.',
        },
        recursive: {
          type: 'boolean',
          description: 'Also close/archive any nested grandchildren under the specified sessions (default true).',
        },
      },
      required: ['session_ids'],
      presentCall: (a) => ({ card: 'generic', title: 'Close nested sessions', kind: 'other', rawInput: `${Array.isArray(a.session_ids) ? a.session_ids.length : 0} session(s)` }),
      execute: async (args, exec) => {
        const requesterSessionId = exec?.agent?.id;
        if (!requesterSessionId) throw new Error('dsh_nested_close requires a live calling session.');
        const out = await sidecarFetch('/api/sessions/close', {
          method: 'POST',
          body: {
            sessionIds: args.session_ids,
            requesterSessionId,
            recursive: args.recursive !== false,
          },
        });
        const arch = await archiveNestedDshSessions(ctx, out.closedDshSessionIds || []);
        for (const sid of out.closedDshSessionIds || []) {
          parentByChild.delete(sid);
        }
        return {
          summary: `Closed & archived ${out.closedNodes.length} nested session(s): ${out.closedNodes.map((n) => n.title).join(', ')}.`,
          data: { closedNodes: out.closedNodes, archivedDshIds: arch.archived, errors: arch.errors },
        };
      },
    }));

    registerSafe(makeTool({
      name: 'dsh_nested_message',
      description: 'Send a concise message directly into another nested session (child, sibling, or parent).',
      properties: {
        to_session_id: { type: 'string', description: 'Target session ID (returned by dsh_nested_spawn or parent session ID).' },
        message: { type: 'string', description: 'Concise directive, question, or result to deliver.' },
      },
      required: ['to_session_id', 'message'],
      presentCall: (a) => ({ card: 'generic', title: 'Message nested session', kind: 'other', rawInput: a.to_session_id }),
      execute: async (args, exec) => {
        const fromSessionId = exec?.agent?.id || 'parent';
        const msg = await sidecarFetch('/api/sessions/message', {
          method: 'POST',
          body: { fromSessionId, toSessionId: args.to_session_id, message: args.message },
        });
        const targetDshId = dshIdByNodeId.get(args.to_session_id)
          || (String(args.to_session_id).startsWith('session-') ? args.to_session_id : null);
        let delivery = null;
        if (targetDshId) {
          delivery = await promptLiveSession(ctx, targetDshId, `[NESTED MESSAGE from ${fromSessionId}]\n${args.message}`);
        }
        return {
          summary: delivery?.delivered
            ? `Message delivered live to ${targetDshId}.`
            : `Message recorded for ${args.to_session_id}${delivery?.reason ? ` (live delivery skipped: ${delivery.reason})` : ''}.`,
          data: { message: msg, delivery },
        };
      },
    }));

    registerSafe(makeTool({
      name: 'dsh_nested_status',
      description: 'Report this nested session status (done, blocked, failed, running) and concise summary upward to its parent session.',
      properties: {
        status: { type: 'string', enum: ['idle', 'running', 'blocked', 'done', 'failed'], description: 'Current lifecycle status of this nested session.' },
        summary: { type: 'string', description: 'Concise outcome or blocker summary for the parent session.' },
        session_id: { type: 'string', description: 'Optional explicit session ID (defaults to current session).' },
      },
      required: ['status', 'summary'],
      presentCall: (a) => ({ card: 'generic', title: 'Report nested status', kind: 'other', rawInput: a.status }),
      execute: async (args, exec) => {
        const sid = args.session_id || exec?.agent?.id;
        const node = await sidecarFetch('/api/sessions/status', {
          method: 'POST',
          body: { sessionId: sid, status: args.status, summary: args.summary },
        });
        // Deliver concise upward report straight into live parent DSH session via `steer`
        // (unblocks wait_agent immediately and wakes idle parent; skipped if parent is actively inside dsh_nested_wait!)
        let parentDelivery = null;
        const parentDshId = parentByChild.get(sid) || (String(node.parentId || '').startsWith('session-') ? node.parentId : null);
        if (parentDshId && ['done', 'blocked', 'failed'].includes(args.status) && !activeNestedWaitParents.has(parentDshId)) {
          parentDelivery = await promptLiveSession(
            ctx,
            parentDshId,
            `[NESTED CHILD ${args.status.toUpperCase()}: ${node.title} (${sid})]\n${args.summary}`,
            { mode: 'steer' }
          );
        }
        let autoArchived = false;
        if (args.status === 'done' && node?.autoClose && parentDshId) {
          try {
            const closeOut = await sidecarFetch('/api/sessions/close', {
              method: 'POST',
              body: { sessionIds: [sid], requesterSessionId: parentDshId, recursive: true },
            });
            await archiveNestedDshSessions(ctx, closeOut.closedDshSessionIds || [], { skipCancelFor: sid });
            for (const closedSid of closeOut.closedDshSessionIds || []) parentByChild.delete(closedSid);
            autoArchived = true;
          } catch {}
        }
        return {
          summary: `Reported status "${args.status}" for ${sid}${parentDelivery?.delivered ? ' (parent notified)' : ''}${autoArchived ? ' (auto-closed & archived)' : ''}.`,
          data: { ...node, autoArchived },
        };
      },
    }));

    registerSafe(makeTool({
      name: 'dsh_nested_wait',
      description: 'Wait for one ("any") or all ("all") nested child sessions spawned via dsh_nested_spawn to reach done, blocked, or failed. Returns immediately if already finished. NEVER use wait_agent for nested sessions — use this tool or end your turn cleanly.',
      properties: {
        session_ids: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of nested child session IDs to wait for (defaults to all active children of THIS session).',
        },
        wait_for: {
          type: 'string',
          enum: ['any', 'all'],
          description: 'Return as soon as "any" child finishes (default) or when "all" children finish.',
        },
        timeout_seconds: {
          type: 'number',
          description: 'Maximum wait time in seconds (default 180, max 600).',
        },
      },
      required: [],
      presentCall: (a) => ({ card: 'generic', title: 'Wait for nested sessions', kind: 'read', rawInput: a.wait_for || 'any' }),
      execute: async (args, exec) => {
        const parentSid = exec?.agent?.id;
        const waitFor = args.wait_for === 'all' ? 'all' : 'any';
        const timeoutSec = Math.max(1, Math.min(600, Number(args.timeout_seconds || 180)));
        const terminal = new Set(['done', 'blocked', 'failed']);

        const fetchTargets = async () => {
          const data = await sidecarFetch(`/api/badges`, { timeoutMs: 5000 });
          const badges = data.badges || {};
          const requested = Array.isArray(args.session_ids) && args.session_ids.length > 0 ? new Set(args.session_ids) : null;
          const matches = [];
          for (const [sid, info] of Object.entries(badges)) {
            const n = info?.nested;
            if (!n?.isNestedChild) continue;
            if (requested) {
              if (requested.has(sid) || requested.has(n.nodeId)) matches.push({ sid, ...n });
            } else if (parentSid && (n.parentDshSessionId === parentSid || n.parentId === parentSid)) {
              matches.push({ sid, ...n });
            }
          }
          return matches;
        };

        const checkDone = (list) => {
          if (list.length === 0) return { satisfied: true, finished: [], pending: [] };
          const finished = list.filter((c) => terminal.has(c.status));
          const pending = list.filter((c) => !terminal.has(c.status));
          const satisfied = waitFor === 'all' ? pending.length === 0 : finished.length > 0;
          return { satisfied, finished, pending };
        };

        const initial = await fetchTargets();
        const initCheck = checkDone(initial);
        if (initCheck.satisfied) {
          return {
            summary: initial.length === 0
              ? 'No nested child sessions found for this session.'
              : `${initCheck.finished.length}/${initial.length} nested session(s) already finished.`,
            data: { timedOut: false, finished: initCheck.finished, pending: initCheck.pending },
          };
        }

        const targetIds = new Set(initial.flatMap((c) => [c.sid, c.nodeId].filter(Boolean)));
        if (parentSid) activeNestedWaitParents.add(parentSid);
        return await new Promise((resolve) => {
          let settled = false;
          const finish = async (timedOut) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            nestedStatusWaiters.delete(onUpdate);
            if (parentSid) activeNestedWaitParents.delete(parentSid);
            exec?.signal?.removeEventListener?.('abort', onAbort);
            const latest = await fetchTargets().catch(() => initial);
            const finalCheck = checkDone(latest);
            resolve({
              summary: timedOut
                ? `Timed out after ${timeoutSec}s (${finalCheck.finished.length}/${latest.length} finished, ${finalCheck.pending.length} still running).`
                : `${finalCheck.finished.length}/${latest.length} nested session(s) finished.`,
              data: { timedOut, finished: finalCheck.finished, pending: finalCheck.pending },
            });
          };
          const onUpdate = async (sessionNode) => {
            if (!terminal.has(sessionNode?.status)) return;
            const idMatch = targetIds.has(sessionNode.id) || (sessionNode.dshSessionId && targetIds.has(sessionNode.dshSessionId));
            if (!idMatch) return;
            const latest = await fetchTargets().catch(() => initial);
            if (checkDone(latest).satisfied) finish(false);
          };
          const onAbort = () => finish(true);
          const timer = setTimeout(() => finish(true), timeoutSec * 1000);
          nestedStatusWaiters.add(onUpdate);
          exec?.signal?.addEventListener?.('abort', onAbort, { once: true });
        });
      },
    }));

    registerSafe(makeTool({
      name: 'dsh_pair_charter',
      description: 'Start or refine Pair Mode (Driver ↔ Navigator) Task Charter for THIS session. Sets concise goal, acceptance criteria, and constraints so the peer Navigator model watches your trajectory automatically.',
      properties: {
        goal: { type: 'string', description: 'Concise objective of this session.' },
        title: { type: 'string', description: 'Optional short title.' },
        acceptance_criteria: { type: 'array', items: { type: 'string' }, description: 'List of concrete acceptance criteria to verify before finishing.' },
        constraints: { type: 'array', items: { type: 'string' }, description: 'Hard constraints or guardrails the Navigator must enforce.' },
        navigator_model: { type: 'string', description: 'Optional Navigator provider/model key.' },
        cadence_steps: { type: 'number', description: 'Optional tool-step cadence between automatic Navigator reviews (default 6).' },
      },
      required: ['goal'],
      presentCall: (a) => ({ card: 'generic', title: 'Configure Pair Charter', kind: 'other', rawInput: a.title || a.goal?.slice(0, 60) }),
      execute: async (args, exec) => {
        const sessionId = exec?.agent?.id;
        const agentCwd = exec?.agent?.cwd || exec?.agent?.options?.cwd || null;
        const curModel = exec?.agent?.model?.current?.();
        const driverModel = curModel?.provider && curModel?.model ? `${curModel.provider}/${curModel.model}` : undefined;
        const ws = findWorkspaceForSession(ctx, sessionId, agentCwd);

        // If an active charter already exists for this session, refine it in place!
        if (sessionId && activePairSessions.has(sessionId)) {
          const out = await sidecarFetch('/api/copilot/models', {
            method: 'POST',
            body: {
              sessionId,
              title: args.title,
              goal: args.goal,
              acceptanceCriteria: args.acceptance_criteria,
              constraints: args.constraints,
              ...(driverModel ? { driverModel } : {}),
              ...(args.navigator_model ? { navigatorModel: args.navigator_model } : {}),
              ...(args.cadence_steps ? { cadenceSteps: args.cadence_steps } : {}),
            },
          });
          return { summary: `Pair Charter refined for ${sessionId}.`, data: out.charter || out };
        }

        const catalog = await listAvailableModels(ctx);
        const effDriver = driverModel || catalog[0]?.key || 'default';
        const effNav = args.navigator_model
          || preferredNavigatorCache
          || catalog.find((m) => m.key !== effDriver)?.key
          || catalog[0]?.key
          || 'model-b';

        const charter = await sidecarFetch('/api/copilot/charter', {
          method: 'POST',
          body: {
            sessionId,
            workspaceId: ws?.workspaceId || ws?.id || null,
            workspacePath: ws?.path || agentCwd || null,
            title: args.title || args.goal.slice(0, 64),
            goal: args.goal,
            acceptanceCriteria: args.acceptance_criteria || [],
            constraints: args.constraints || [],
            driverModel: effDriver,
            navigatorModel: effNav,
            cadenceSteps: args.cadence_steps || 6,
          },
        });
        if (sessionId) activePairSessions.add(sessionId);
        return { summary: `Pair Mode active (${charter.driverModel} ↔ ${charter.navigatorModel}).`, data: charter };
      },
    }));

    registerSafe(makeTool({
      name: 'dsh_pair_pre_action_gate',
      description: 'Request Navigator approval BEFORE executing an irreversible external side effect (sending email/message, posting form, mutating external API, destructive delete).',
      properties: {
        action: { type: 'string', description: 'Action name (e.g. send_email, http_post, delete_file).' },
        target: { type: 'string', description: 'Recipient, URL, or resource path.' },
        payload_preview: { type: 'string', description: 'Short preview of payload/message to send.' },
        rationale: { type: 'string', description: 'Why this action satisfies the Task Charter.' },
      },
      required: ['action', 'target'],
      presentCall: (a) => ({ card: 'generic', title: 'Pre-Action Gate', kind: 'other', rawInput: `${a.action} → ${a.target}` }),
      execute: async (args, exec) => {
        const sessionId = exec?.agent?.id;
        const out = await sidecarFetch('/api/copilot/pre-action-gate', {
          method: 'POST',
          body: {
            sessionId,
            action: args.action,
            target: args.target,
            payloadPreview: args.payload_preview || '',
            rationale: args.rationale || '',
            skipBridge: true,
          },
        });
        if (out.autoVerdict?.decision === 'swap_roles' && sessionId && out.currentDriver) {
          await selectLiveModel(ctx, sessionId, out.currentDriver);
        }
        const decision = out.autoVerdict?.decision || 'approve_continue';
        return {
          summary: out.navigatorError
            ? `Peer Navigator unavailable (${out.navigatorError}) — proceed cautiously after self-checking Task Charter constraints.`
            : `Navigator Pre-Action Review (${args.action} → ${args.target}): ${decision}${out.autoVerdict?.note ? ` — ${out.autoVerdict.note}` : ''}`,
          data: out,
        };
      },
    }));

    registerSafe(makeTool({
      name: 'dsh_pair_pre_exit_gate',
      description: 'Check whether all Pair Mode acceptance criteria are verified before completing the task.',
      properties: {},
      required: [],
      presentCall: () => ({ card: 'generic', title: 'Pre-Exit Gate check', kind: 'read' }),
      execute: async (_args, exec) => {
        const sessionId = exec?.agent?.id;
        const out = await sidecarFetch('/api/copilot/pre-exit', { method: 'POST', body: { sessionId } });
        return {
          summary: out.readyToFinish
            ? 'Pre-Exit Gate PASSED: all acceptance criteria verified.'
            : `Pre-Exit Gate NOT READY: ${out.unverifiedCriteria?.length || 0} unverified criteria remain.`,
          data: out,
        };
      },
    }));

    registerSafe(makeTool({
      name: 'dsh_rguard_status',
      description: 'Inspect live macOS Whole-Tree RAM Watchdog metrics, memory pressure, active ram-allow units, and recent OOM warnings or kills.',
      properties: {},
      required: [],
      presentCall: () => ({ card: 'generic', title: 'Check RAM Guard', kind: 'read' }),
      execute: async () => {
        const data = await sidecarFetch('/api/rguard', { timeoutMs: 4000 });
        const rg = data.rguard || {};
        const wd = rg.watchdog;
        const totalMb = wd?.tree_mem_mb ?? wd?.total_mb;
        const warnMb = wd?.thresholds?.warn_mb ?? wd?.soft_mb;
        const killMb = wd?.thresholds?.kill_mb ?? wd?.thresholds?.term_mb ?? wd?.hard_mb;
        const pressure = wd?.pressure_label ?? wd?.pressure ?? 'normal';
        const summary = wd
          ? `Whole-Tree RAM: ${Math.round(totalMb ?? 0)} MB (warn ${warnMb ?? '?'} MB / kill ${killMb ?? '?'} MB, tier: ${wd.tier || 'ok'}, pressure: ${pressure}) | kills: ${rg.kills?.length || 0}`
          : `RAM Watchdog standby | kills: ${rg.kills?.length || 0}, warnings: ${rg.warnings?.length || 0}`;
        return { summary, data: rg };
      },
    }));
  });

  // ── 4. Automatic Pair Mode Step Observer (`tools/post-execute` waterfall) ───
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const downstream = await next();
    const sessionId = exec?.agent?.id;
    const toolName = String(exec?.name || '');
    if (!sessionId || !activePairSessions.has(sessionId) || toolName.startsWith(SELF_TOOL_PREFIX)) {
      return downstream;
    }

    try {
      const target = extractStepTarget(exec?.arguments);
      const { status, summary } = extractResultInfo(result);
      const out = await sidecarFetch('/api/copilot/step', {
        method: 'POST',
        timeoutMs: 55000,
        body: {
          sessionId,
          tool: toolName,
          target,
          summary,
          status,
          autoReview: true,
          skipBridge: true,
        },
      });

      const verdict = out?.autoVerdict;
      if (verdict && verdict.decision && verdict.decision !== 'approve_continue') {
        let modelSwitched = false;
        if (verdict.decision === 'swap_roles' && out.currentDriver) {
          const sw = await selectLiveModel(ctx, sessionId, out.currentDriver);
          modelSwitched = sw.switched;
        }
        // Deliver via `mode: 'steer'` (agent.inbox.nextStep):
        // 1. Reaches the Driver immediately on the very next step even during an active Goal round (never pauses/disarms Goal!).
        // 2. Renders transparently in the Chat timeline with its `[NAVIGATOR · ... · vrd-...]` anchor so the operator can inspect & jump to it!
        const steerText = formatNavigatorChatSteer(verdict, { modelSwitched, newDriver: out.currentDriver });
        const del = await promptLiveSession(ctx, sessionId, steerText, { mode: 'steer' });
        if (!del.delivered) {
          // Fallback if sessionController.prompt is unavailable (e.g. unit-test harness without commands.prompt)
          const fallbackMsg = Object.freeze({
            id: randomUUID(),
            role: 'user',
            content: Object.freeze([Object.freeze({ type: 'text', text: steerText })]),
            source: Object.freeze({
              kind: 'dsh-vault-navigator',
              form: 'notice',
              summary: `Navigator: ${verdict.decision}`,
            }),
          });
          const existing = Array.isArray(downstream?.additionalContexts) ? downstream.additionalContexts : [];
          return {
            ...downstream,
            additionalContexts: [...existing, fallbackMsg],
          };
        }
      }
    } catch (err) {
      // If charter was closed/missing, clean up local cache so future calls stay zero-overhead
      if (/No active Task Charter/i.test(err?.message || '')) {
        activePairSessions.delete(sessionId);
      }
    }
    return downstream;
  });

  // ── 5. Same-Origin Authenticated `/dsh-vault-api/*` Routes on `ctx.webServer` ──
  ctx.inject(['webServer', 'connection'], (webCtx) => {
    const isRejected = (req, res, peer) => {
      // DeepSeek Harness 0.3.x+: webServer enforces `auth: 'required'` fail-closed and passes authenticated `peer`
      if (peer !== undefined && peer !== null) return false;
      // DeepSeek Harness 0.2.x: explicit fail-closed check via connection.requestRejection(req)
      const conn = webCtx.connection;
      if (!conn || typeof conn.requestRejection !== 'function') {
        res.statusCode = 503;
        res.end();
        return true;
      }
      const code = conn.requestRejection(req);
      if (code !== undefined) {
        res.statusCode = code;
        res.end();
        return true;
      }
      return false;
    };

    webCtx.effect(() => webCtx.webServer.register({
      kind: 'prefix',
      path: ROUTE_PREFIX,
      auth: 'required',
      handler: async (req, res, peer) => {
        if (isRejected(req, res, peer)) return;

        let url;
        try {
          url = new URL(req.url ?? '/', 'http://127.0.0.1');
        } catch {
          sendJson(res, 400, { error: 'Malformed URL' });
          return;
        }
        if (url.pathname !== ROUTE_PREFIX && !url.pathname.startsWith(`${ROUTE_PREFIX}/`)) {
          sendJson(res, 404, { error: 'Not found' });
          return;
        }
        const subPath = url.pathname.slice(ROUTE_PREFIX.length).replace(/^\/+/, '');

        // SSE proxy: GET /dsh-vault-api/events
        if (req.method === 'GET' && subPath === 'events') {
          let upReq;
          try {
            upReq = openSidecarRequest('/api/events', { accept: 'text/event-stream' });
          } catch {
            sendJson(res, 503, { error: 'Sidecar unavailable' });
            return;
          }

          let cleaned = false;
          const cleanup = () => {
            if (cleaned) return;
            cleaned = true;
            try { upReq.destroy(); } catch {}
            if (!res.writableEnded) {
              try { res.end(); } catch {}
            }
          };
          res.on('close', cleanup);
          res.on('error', cleanup);

          upReq.on('response', (upRes) => {
            if (upRes.statusCode !== 200) {
              upRes.resume();
              if (!res.headersSent) sendJson(res, 503, { error: 'Sidecar SSE rejected' });
              cleanup();
              return;
            }
            if (!res.headersSent) {
              res.writeHead(200, {
                'content-type': 'text/event-stream',
                'cache-control': 'no-cache',
                connection: 'keep-alive',
              });
              res.write(': dsh-vault-plugin-connected\n\n');
            }
            upRes.on('data', (chunk) => {
              if (!res.writableEnded) {
                try { res.write(chunk); } catch { cleanup(); }
              }
            });
            upRes.on('end', cleanup);
            upRes.on('close', cleanup);
            upRes.on('error', cleanup);
          });
          upReq.on('error', () => {
            if (!res.headersSent) sendJson(res, 503, { error: 'Sidecar offline' });
            cleanup();
          });
          upReq.end();
          return;
        }

        try {
          if (req.method === 'GET' && subPath === 'models') {
            const models = await listAvailableModels(ctx);
            sendJson(res, 200, { models });
            return;
          }

          if (req.method === 'GET' && subPath === 'rguard') {
            try {
              const data = await sidecarFetch('/api/rguard', { timeoutMs: 4000 });
              sendJson(res, 200, { ...data, sidecarOnline: true });
            } catch {
              sendJson(res, 200, { rguard: { watchdog: null, samples: [], warnings: [], kills: [] }, summary: null, sidecarOnline: false });
            }
            return;
          }

          if (req.method === 'GET' && subPath === 'venice/quota') {
            const force = url.searchParams.get('force') === '1';
            const data = await fetchVeniceQuota({ force });
            sendJson(res, 200, data);
            return;
          }

          if (req.method === 'GET' && subPath === 'badges') {
            try {
              const data = await sidecarFetch('/api/badges', { timeoutMs: 5000 });
              sendJson(res, 200, { ...data, sidecarOnline: true });
            } catch {
              sendJson(res, 200, { badges: {}, rguardSummary: null, preferredNavigatorModel: null, sidecarOnline: false });
            }
            return;
          }

          if (req.method === 'GET' && subPath === 'state') {
            const models = await listAvailableModels(ctx);
            const cleanQs = new URLSearchParams();
            for (const key of ['sessionId', 'workspaceId', 'allWakeups', 'verdictLimit']) {
              const v = url.searchParams.get(key);
              if (v !== null && v !== '') cleanQs.set(key, v);
            }
            const qsStr = cleanQs.toString();
            try {
              const data = await sidecarFetch(`/api/state${qsStr ? `?${qsStr}` : ''}`, { timeoutMs: 8000 });
              sendJson(res, 200, { ...data, models, sidecarOnline: true });
            } catch (err) {
              sendJson(res, 200, {
                sidecarOnline: false,
                error: err.message,
                models,
                copilot: { activeCharter: null, charters: [], pendingGates: [], recentVerdicts: [] },
                sessions: { tree: [], flatCount: 0, recentMessages: [], currentNode: null },
                wakeups: [],
                rguard: { watchdog: null, samples: [], warnings: [], kills: [] },
              });
            }
            return;
          }

          if (req.method !== 'POST') {
            sendJson(res, 405, { error: 'Method not allowed' });
            return;
          }

          const ct = String(req.headers['content-type'] || '').toLowerCase();
          if (!ct.includes('application/json')) {
            sendJson(res, 415, { error: 'Content-Type must be application/json' });
            return;
          }

          const body = await readJsonBody(req);

          // Minimal 1-click Pair Mode ON/OFF toggle from the header popover!
          if (subPath === 'pair/toggle') {
            const sid = body.sessionId;
            if (!sid) {
              sendJson(res, 400, { error: 'sessionId is required' });
              return;
            }
            if (!body.enabled) {
              activePairSessions.delete(sid);
              try {
                const closed = await sidecarFetch('/api/copilot/close', {
                  method: 'POST',
                  body: { sessionId: sid },
                });
                sendJson(res, 200, { enabled: false, charter: closed });
              } catch (err) {
                if (/No active Task Charter/i.test(err?.message || '')) {
                  sendJson(res, 200, { enabled: false, charter: null });
                } else {
                  throw err;
                }
              }
              return;
            }

            const catalog = await listAvailableModels(ctx);
            const liveDriverModel = body.driverModel || (await getSessionCurrentModel(ctx, sid));
            const driverModel = liveDriverModel || catalog[0]?.key || 'default';
            const navigatorModel = body.navigatorModel
              || preferredNavigatorCache
              || catalog.find((m) => m.key !== driverModel)?.key
              || catalog[0]?.key
              || 'model-b';
            preferredNavigatorCache = navigatorModel;

            const charter = await sidecarFetch('/api/copilot/charter', {
              method: 'POST',
              body: {
                sessionId: sid,
                workspaceId: body.workspaceId || null,
                workspacePath: body.workspacePath || null,
                title: body.title || 'Pair Session',
                goal: body.goal || body.title || 'Peer-supervised session (agent may refine criteria via dsh_pair_charter)',
                acceptanceCriteria: Array.isArray(body.acceptanceCriteria) ? body.acceptanceCriteria : [],
                constraints: Array.isArray(body.constraints) ? body.constraints : [],
                driverModel,
                navigatorModel,
                ...(body.cadenceSteps !== undefined ? { cadenceSteps: Number(body.cadenceSteps) } : {}),
              },
            });
            activePairSessions.add(sid);
            sendJson(res, 200, { enabled: true, charter });
            return;
          }

          // Remember preferred Navigator model & cadence even when Pair Mode is OFF
          if (subPath === 'pair/preferred-model') {
            const payload = {};
            if (body.navigatorModel) payload.navigatorModel = body.navigatorModel;
            if (body.cadenceSteps !== undefined) payload.cadenceSteps = body.cadenceSteps;
            const out = await sidecarFetch('/api/copilot/models', {
              method: 'POST',
              body: payload,
            });
            if (body.navigatorModel) preferredNavigatorCache = body.navigatorModel;
            sendJson(res, 200, out);
            return;
          }

          // Update Venice.ai monthly subscription quota plan & optional billing renewal day (1..31)
          if (subPath === 'venice/config') {
            const prefPayload = {};
            if (body.monthlyCredits !== undefined) prefPayload.veniceMonthlyCredits = body.monthlyCredits;
            if (body.renewalDay !== undefined) prefPayload.veniceRenewalDay = body.renewalDay;
            const out = await sidecarFetch('/api/preferences', {
              method: 'POST',
              body: prefPayload,
            });
            veniceCacheAt = 0;
            const quota = await fetchVeniceQuota({ force: true });
            sendJson(res, 200, { ...out, quota });
            return;
          }

          // Real native nested child session creation inside DeepSeek Harness!
          if (subPath === 'sessions/spawn') {
            const out = await spawnRealChildSession(body);
            sendJson(res, 200, out);
            return;
          }

          // Close/archive nested child sessions natively inside DeepSeek Harness
          if (subPath === 'sessions/close') {
            const out = await sidecarFetch('/api/sessions/close', { method: 'POST', body });
            const arch = await archiveNestedDshSessions(ctx, out.closedDshSessionIds || []);
            for (const sid of out.closedDshSessionIds || []) parentByChild.delete(sid);
            sendJson(res, 200, { ...out, archivedDshIds: arch.archived, archiveErrors: arch.errors });
            return;
          }

          // Real cross-session message delivery straight into target DSH session
          if (subPath === 'sessions/message') {
            const msg = await sidecarFetch('/api/sessions/message', { method: 'POST', body });
            let delivery = null;
            const targetDshId = body.targetDshSessionId || (String(body.toSessionId || '').startsWith('session-') ? body.toSessionId : null);
            if (targetDshId && body.deliverLive !== false) {
              delivery = await promptLiveSession(
                ctx,
                targetDshId,
                `[NESTED MESSAGE from ${body.fromLabel || body.fromSessionId || 'parent'}]\n${body.message}`
              );
            }
            sendJson(res, 200, { message: msg, delivery });
            return;
          }

          // Live Driver <-> Navigator role swap (atomic: verifies live model switch BEFORE committing swap!)
          if (subPath === 'copilot/swap') {
            const sid = body.sessionId || null;
            let preState = null;
            if (sid) {
              try {
                preState = await sidecarFetch(`/api/state?sessionId=${encodeURIComponent(sid)}`, { timeoutMs: 5000 });
              } catch {}
            }
            const activeCharter = preState?.copilot?.activeCharter || null;
            const liveActualDriver = sid ? await getSessionCurrentModel(ctx, sid) : null;

            // If user manually changed the composer model before clicking Swap, sync Charter's Driver first!
            if (sid && activeCharter && liveActualDriver && liveActualDriver !== activeCharter.driverModel && liveActualDriver !== activeCharter.navigatorModel) {
              try {
                await sidecarFetch('/api/copilot/models', {
                  method: 'POST',
                  body: { sessionId: sid, charterId: activeCharter.id, driverModel: liveActualDriver },
                });
                activeCharter.driverModel = liveActualDriver;
              } catch {}
            }

            // Target model after swap is the current Navigator
            const targetDriver = activeCharter?.navigatorModel || null;
            let modelSwitched = false;
            let modelSwitchError = null;
            let delivery = null;

            if (sid && targetDriver) {
              const sw = await selectLiveModel(ctx, sid, targetDriver);
              modelSwitched = sw.switched;
              modelSwitchError = sw.error;
              if (!modelSwitched) {
                sendJson(res, 400, {
                  error: `Could not switch live session model to ${targetDriver}: ${modelSwitchError || 'unknown error'}`,
                  modelSwitched: false,
                  modelSwitchError,
                });
                return;
              }
            }

            const out = await sidecarFetch('/api/copilot/swap', { method: 'POST', body });
            const resolvedSid = sid || out.verdict?.sessionId;
            if (resolvedSid && out.currentDriver && !modelSwitched) {
              const sw = await selectLiveModel(ctx, resolvedSid, out.currentDriver);
              modelSwitched = sw.switched;
              modelSwitchError = sw.error;
            }
            if (resolvedSid && out.currentDriver && body.notifySession !== false) {
              const vid = out.verdict?.id ? ` · ${out.verdict.id}` : '';
              const handoffText = `[NAVIGATOR · swap_roles${vid}] (${out.currentNavigator})\nRoles swapped live: you (${out.currentDriver}) are now the active Driver; ${out.currentNavigator} is now watching as Navigator. Continue cleanly.`;
              delivery = await promptLiveSession(ctx, resolvedSid, handoffText, { mode: 'steer' });
            }
            sendJson(res, 200, { ...out, modelSwitched, modelSwitchError, delivery });
            return;
          }

          // Verdict submission (e.g. Approve/Block Pre-Action Gate)
          if (subPath === 'copilot/verdict') {
            const out = await sidecarFetch('/api/copilot/verdict', { method: 'POST', body });
            let delivery = null;
            const sid = body.sessionId || out.verdict?.sessionId;
            if (sid && out.verdict && out.verdict.decision !== 'approve_continue' && body.notifySession !== false) {
              const v = out.verdict;
              delivery = await promptLiveSession(
                ctx,
                sid,
                `[NAVIGATOR VERDICT: ${v.decision}] (${v.byNavigator})\n${v.note || ''}${v.newPlan ? `\nNew plan: ${v.newPlan}` : ''}`.trim()
              );
            }
            sendJson(res, 200, { ...out, delivery });
            return;
          }

          // Standard pass-through POST routes to sidecar
          const passthrough = new Set([
            'copilot/charter',
            'copilot/models',
            'copilot/criterion',
            'copilot/close',
            'copilot/review',
            'copilot/pre-exit',
            'copilot/step',
            'copilot/pre-action-gate',
            'wakeups/schedule',
            'wakeups/cancel',
            'sessions/status',
          ]);
          if (passthrough.has(subPath)) {
            const timeoutMs = subPath === 'copilot/review' || subPath === 'copilot/step' ? 60000 : 15000;
            const out = await sidecarFetch(`/api/${subPath}`, { method: 'POST', body, timeoutMs });
            if (subPath === 'copilot/charter' && out?.sessionId) activePairSessions.add(out.sessionId);
            if (subPath === 'copilot/close' && (out?.sessionId || body.sessionId)) activePairSessions.delete(out?.sessionId || body.sessionId);
            if (subPath === 'copilot/models' && body.navigatorModel) preferredNavigatorCache = body.navigatorModel;

            let delivery = null;
            let modelSwitched = false;
            if (subPath === 'copilot/models' && body.sessionId && body.driverModel) {
              const sw = await selectLiveModel(ctx, body.sessionId, body.driverModel);
              modelSwitched = sw.switched;
            }
            if (subPath === 'copilot/review' && out?.verdict && out.verdict.decision !== 'approve_continue' && body.sessionId) {
              const v = out.verdict;
              if (v.decision === 'swap_roles' && out.currentDriver) {
                const sw = await selectLiveModel(ctx, body.sessionId, out.currentDriver);
                modelSwitched = sw.switched;
              }
              delivery = await promptLiveSession(
                ctx,
                body.sessionId,
                formatNavigatorChatSteer(v, { modelSwitched, newDriver: out.currentDriver }),
                { mode: 'steer' }
              );
            }
            sendJson(res, 200, { ...out, delivery, modelSwitched });
            return;
          }

          sendJson(res, 404, { error: `Unknown dsh-vault endpoint: ${subPath}` });
        } catch (err) {
          sendJson(res, err.status || 400, { error: err.message });
        }
      },
    }), 'dsh-vault-plugin: /dsh-vault-api routes');
  });
}
