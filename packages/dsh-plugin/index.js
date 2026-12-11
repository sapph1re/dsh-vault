import { randomUUID } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';

/**
 * Native DeepSeek Harness Host Plugin (`@dsh-vault/dsh-plugin`).
 *
 * Runs directly inside `dsh-desktop-host` (and `dsh --profile web`):
 * 1. Registers same-origin authenticated routes `/dsh-vault-api/*` on `ctx.webServer`
 *    (fail-closed via `ctx.connection.requestRejection`, zero CORS/CSP friction).
 * 2. Bridges live per-session & per-workspace state with the local dsh-vault Sidecar
 *    using per-launch bearer auth (`DSH_VAULT_SIDECAR_TOKEN`).
 * 3. Integrates natively with `ctx.sessionController` and `ctx.llm`:
 *    - Real nested child sessions (`create` + `rename` + `selectModel` + `prompt`)
 *    - Real autonomous wakeup execution (`wakeup_fired` SSE -> `promptLiveSession`)
 *    - Live model switching on `Driver ↔ Navigator` role swaps (`selectModel` + handoff)
 *    - Live model catalog directly from DeepSeek Harness's configured LLM providers.
 */

export const name = 'dsh-vault-plugin';

const ROUTE_PREFIX = '/dsh-vault-api';
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_SSE_BUF_CHARS = 512 * 1024;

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

/**
 * Collect configured provider/model pairs from DeepSeek Harness's live `sessionController.modelCatalog()`
 * (returns `{ groups: [{ id, name, models: [{ id, name }] }] }`) and/or `ctx.llm.listProviders()` + `await ctx.llm.listModels(id)`.
 */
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
          const list = typeof llm.listModels === 'function' ? ((await llm.listModels(pId)) || []) : [];
          for (const m of list) {
            add(pId, typeof m === 'string' ? m : (m.id || m.model), pName);
          }
        }
      }
    } catch {}
  }

  return models;
}

/**
 * Resolve a model string against DSH's configured catalog (exact key/model match BEFORE splitting on `/`,
 * so OpenRouter-style IDs like `deepseek/deepseek-chat` resolve cleanly!).
 */
async function resolveProviderAndModel(ctx, rawModel) {
  if (!rawModel || rawModel === 'default') return null;
  const trimmed = String(rawModel).trim();
  const catalog = await listAvailableModels(ctx);
  const exact = catalog.find((m) => m.key === trimmed || m.model === trimmed);
  if (exact) return { provider: exact.provider, model: exact.model };
  const slash = trimmed.indexOf('/');
  if (slash > 0) {
    return { provider: trimmed.slice(0, slash), model: trimmed.slice(slash + 1) };
  }
  return null;
}

/**
 * Deliver a text turn directly into a live DeepSeek Harness session via `ctx.sessionController`.
 */
async function promptLiveSession(ctx, sessionId, text) {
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
    mode: 'queue',
  };
  try {
    if (sc?.commands && typeof sc.commands.prompt === 'function') {
      await sc.commands.prompt(request, { kind: 'user' });
    } else {
      await sc.prompt(request);
    }
    return { delivered: true };
  } catch (err) {
    ctx.logger?.warn?.(`[dsh-vault-plugin] promptLiveSession(${sessionId}) failed: ${err.message}`);
    return { delivered: false, reason: err.message };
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

export function apply(ctx) {
  // 1. Background SSE subscription to Sidecar so fired Wakeups ACTUALLY wake up live DSH sessions!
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
            if (evt.type === 'wakeup_fired' && evt.wakeup?.sessionId && evt.wakeup.sessionId !== 'default') {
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

    connectSse();
    return () => {
      closed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      try { activeReq?.destroy(); } catch {}
      activeReq = null;
    };
  }, 'dsh-vault-plugin: sidecar wakeup listener');

  // 2. Register same-origin `/dsh-vault-api/*` routes on `ctx.webServer` (fail-closed via `ctx.connection`)
  ctx.inject(['webServer', 'connection'], (webCtx) => {
    const isRejected = (req, res) => {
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
      handler: async (req, res) => {
        if (isRejected(req, res)) return;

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

        // SSE proxy: GET /dsh-vault-api/events (waits for upstream 200 before sending 200 to browser!)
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

          if (req.method === 'GET' && subPath === 'badges') {
            try {
              const data = await sidecarFetch('/api/badges', { timeoutMs: 5000 });
              sendJson(res, 200, { ...data, sidecarOnline: true });
            } catch {
              sendJson(res, 200, { badges: {}, sidecarOnline: false });
            }
            return;
          }

          if (req.method === 'GET' && subPath === 'state') {
            const models = await listAvailableModels(ctx);
            const cleanQs = new URLSearchParams();
            for (const key of ['sessionId', 'workspaceId', 'allWakeups']) {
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
          if (ct && !ct.includes('application/json')) {
            sendJson(res, 415, { error: 'Content-Type must be application/json' });
            return;
          }

          const body = await readJsonBody(req);

          // Real native nested child session creation inside DeepSeek Harness!
          if (subPath === 'sessions/spawn') {
            // Preflight sidecar reachability BEFORE minting a real DSH session (avoids orphaned sessions!)
            await sidecarFetch('/api/health', { timeoutMs: 4000 });

            const sc = ctx.get('sessionController');
            const cmds = sc?.commands || sc;
            let realDshSessionId = body.dshSessionId || null;
            let modelSwitchError = null;

            if (!realDshSessionId && cmds && typeof cmds.create === 'function') {
              const createReq = {};
              if (body.workspaceId) createReq.workspaceId = body.workspaceId;
              else if (body.workspace) createReq.cwd = body.workspace;
              const created = await cmds.create(createReq);
              realDshSessionId = created.sessionId;

              if (body.title && typeof cmds.rename === 'function') {
                try { await cmds.rename({ sessionId: realDshSessionId, title: body.title }); } catch {}
              }
              if (body.model && body.model !== 'default' && typeof cmds.selectModel === 'function') {
                const resolved = await resolveProviderAndModel(ctx, body.model);
                if (resolved) {
                  try { await cmds.selectModel({ sessionId: realDshSessionId, ...resolved }); }
                  catch (err) { modelSwitchError = err.message; }
                }
              }
            }

            const node = await sidecarFetch('/api/sessions/spawn', {
              method: 'POST',
              body: {
                ...body,
                dshSessionId: realDshSessionId,
              },
            });

            let promptDelivery = null;
            if (body.runNow !== false && realDshSessionId && body.goal) {
              const parentLabel = body.parentTitle || body.parentDshSessionId || 'Master Session';
              const kickoff = [
                `[NESTED SESSION] Role: ${node.role} | Parent: ${parentLabel}`,
                `Goal: ${node.goal}`,
                `When done or blocked, report back concisely via dsh_vault.session_update_status(session_id="${node.id}", status="done", summary="...").`,
              ].join('\n');
              promptDelivery = await promptLiveSession(ctx, realDshSessionId, kickoff);
            }

            sendJson(res, 200, { node, dshSessionId: realDshSessionId, promptDelivery, modelSwitchError });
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

          // Live Driver <-> Navigator role swap (switches live model and reports honest status)
          if (subPath === 'copilot/swap') {
            const out = await sidecarFetch('/api/copilot/swap', { method: 'POST', body });
            let modelSwitched = false;
            let modelSwitchError = null;
            let delivery = null;
            const sid = body.sessionId || out.verdict?.sessionId;
            if (sid && out.currentDriver) {
              const sc = ctx.get('sessionController');
              const cmds = sc?.commands || sc;
              const resolved = await resolveProviderAndModel(ctx, out.currentDriver);
              if (resolved && cmds && typeof cmds.selectModel === 'function') {
                try {
                  await cmds.selectModel({ sessionId: sid, ...resolved });
                  modelSwitched = true;
                } catch (err) {
                  modelSwitchError = err.message;
                }
              }
              if (body.notifySession !== false) {
                const handoffText = modelSwitched
                  ? `[DRIVER↔NAVIGATOR ROLE SWAP] You (${out.currentDriver}) are now the active Driver; ${out.currentNavigator} is now watching as Navigator. Continue the active Task Charter cleanly.`
                  : `[DRIVER↔NAVIGATOR ROLE SWAP] Roles updated in Charter (target Driver: ${out.currentDriver}, Navigator: ${out.currentNavigator}${modelSwitchError ? `; live model switch note: ${modelSwitchError}` : ''}).`;
                delivery = await promptLiveSession(ctx, sid, handoffText);
              }
            }
            sendJson(res, 200, { ...out, modelSwitched, modelSwitchError, delivery });
            return;
          }

          // Verdict submission — deliver steer/interrupt/swap directives directly into live session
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
            'wakeups/schedule',
            'wakeups/cancel',
            'sessions/status',
          ]);
          if (passthrough.has(subPath)) {
            const timeoutMs = subPath === 'copilot/review' ? 60000 : 15000;
            const out = await sidecarFetch(`/api/${subPath}`, { method: 'POST', body, timeoutMs });
            let delivery = null;
            let modelSwitched = false;
            if (subPath === 'copilot/review' && out?.verdict && out.verdict.decision !== 'approve_continue' && body.sessionId) {
              const v = out.verdict;
              if (v.decision === 'swap_roles' && out.currentDriver) {
                const sc = ctx.get('sessionController');
                const cmds = sc?.commands || sc;
                const resolved = await resolveProviderAndModel(ctx, out.currentDriver);
                if (resolved && cmds && typeof cmds.selectModel === 'function') {
                  try {
                    await cmds.selectModel({ sessionId: body.sessionId, ...resolved });
                    modelSwitched = true;
                  } catch {}
                }
              }
              delivery = await promptLiveSession(
                ctx,
                body.sessionId,
                `[NAVIGATOR REVIEW: ${v.decision}] (${v.byNavigator})\n${v.note || ''}${v.newPlan ? `\nNew plan: ${v.newPlan}` : ''}`.trim()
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
