import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { WakeupScheduler } from './wakeup.mjs';
import { PeerCopilotEngine } from './copilot.mjs';
import { NestedSessionTree } from './sessions.mjs';
import { NavigatorLlmEvaluator, resolveNavigatorConfig } from './navigator-llm.mjs';
import { DshLiveBridge } from './dsh-bridge.mjs';
import { createMcpHandler } from './mcp-server.mjs';
import { AtomicJsonStore } from './store.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DASHBOARD_HTML = fs.readFileSync(path.join(__dirname, 'dashboard.html'), 'utf8');

class RguardMetricsBuffer {
  constructor() {
    this.samples = [];
    this.kills = [];
    this.warnings = [];
    this.watchdog = null;
  }
  record(evt) {
    const stamped = { ...evt, at: new Date().toISOString() };
    if (evt.type === 'killed') {
      this.kills.unshift(stamped);
      if (this.kills.length > 50) this.kills.pop();
    } else if (evt.type === 'warn') {
      this.warnings.unshift(stamped);
      if (this.warnings.length > 50) this.warnings.pop();
    } else {
      this.samples.unshift(stamped);
      if (this.samples.length > 50) this.samples.pop();
    }
  }
  recordWatchdog(snapshot) {
    this.watchdog = { ...snapshot, updated_at: new Date().toISOString() };
  }
  getSnapshot() {
    return {
      watchdog: this.watchdog,
      samples: this.samples,
      warnings: this.warnings,
      kills: this.kills,
    };
  }
  getSummary() {
    const wd = this.watchdog;
    const totalMb = wd?.tree_mem_mb ?? wd?.total_mb ?? null;
    const warnMb = wd?.thresholds?.warn_mb ?? wd?.soft_mb ?? null;
    const termMb = wd?.thresholds?.term_mb ?? wd?.hard_mb ?? null;
    const killMb = wd?.thresholds?.kill_mb ?? wd?.hard_mb ?? null;
    const pressure = wd?.pressure_label ?? wd?.pressure ?? null;
    const tier = wd?.tier ?? null;
    const allowedUnits = Array.isArray(wd?.allowed_units) ? wd.allowed_units : Array.isArray(wd?.allow_units) ? wd.allow_units : [];
    return {
      active: Boolean(wd),
      totalMb,
      warnMb,
      termMb,
      killMb,
      tier,
      pressure,
      procCount: wd?.proc_count ?? null,
      allowCount: allowedUnits.length,
      killsCount: this.kills.length,
      warningsCount: this.warnings.length,
      updatedAt: wd?.updated_at ?? null,
    };
  }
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
      if (totalBytes > 2 * 1024 * 1024) {
        req.destroy();
        fail(new Error('Body too large'));
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (err) { reject(err); }
    });
    req.on('error', fail);
  });
}

function isLocalHostHeader(host) {
  if (!host) return true;
  return /^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(String(host).trim());
}

function isCrossSiteRequest(req) {
  const sfs = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  if (sfs === 'cross-site') return true;
  const origin = req.headers.origin;
  if (origin) {
    try {
      const u = new URL(origin);
      if (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost') return true;
    } catch {
      return true;
    }
  }
  return false;
}

export function createSidecarServer({
  port = 43118,
  stateDir,
  dshHome = process.env.DSH_HOME,
  dshCliBin = process.env.DSH_CLI_BIN,
  webhookUrl = process.env.DSH_VAULT_DELIVERY_WEBHOOK,
  navigatorConfig = null,
  navigatorFetch = fetch,
  authToken = process.env.DSH_VAULT_SIDECAR_TOKEN || null,
} = {}) {
  const effectiveStateDir = stateDir || path.join(os.tmpdir(), 'dsh-vault-sidecar-dev');
  fs.mkdirSync(effectiveStateDir, { recursive: true, mode: 0o700 });

  const sseClients = new Set();
  const broadcast = (evt) => {
    const line = `data: ${JSON.stringify(evt)}\n\n`;
    for (const res of sseClients) {
      try { res.write(line); } catch { sseClients.delete(res); }
    }
  };

  const bridge = new DshLiveBridge({
    stateDir: effectiveStateDir,
    dshCliBin,
    dshHome,
    webhookUrl,
    onEvent: broadcast,
  });

  const wakeups = new WakeupScheduler(effectiveStateDir, (evt) => {
    broadcast(evt);
    if (evt.type === 'wakeup_fired' && evt.wakeup) {
      bridge.enqueueAndDispatch({
        kind: 'wakeup',
        sessionId: evt.wakeup.sessionId || 'default',
        priority: 'high',
        message: `[WAKEUP:${evt.wakeup.id}] (${evt.wakeup.reason}) ${evt.wakeup.prompt}`,
        metadata: { wakeupId: evt.wakeup.id, reason: evt.wakeup.reason },
      }).catch(() => {});
    }
  });

  const copilot = new PeerCopilotEngine(effectiveStateDir, (evt) => {
    broadcast(evt);
    if (evt.type === 'verdict_submitted' && !evt.skipBridge && evt.verdict && evt.verdict.decision !== 'approve_continue') {
      const v = evt.verdict;
      bridge.enqueueAndDispatch({
        kind: v.decision,
        sessionId: v.sessionId || evt.sessionId || 'default',
        priority: v.decision === 'steer' ? 'normal' : 'high',
        message: `[NAVIGATOR:${v.decision}] by ${v.byNavigator}: ${v.note}${v.newPlan ? `\nNew plan: ${v.newPlan}` : ''}`,
        metadata: { verdictId: v.id, charterId: v.charterId, decision: v.decision, newDriver: evt.charter?.driverModel || null },
      }).catch(() => {});
    }
  });

  const sessions = new NestedSessionTree({
    stateDir: effectiveStateDir,
    dshCliBin,
    dshHome,
    bridge,
    onEvent: broadcast,
  });

  const navigatorLlm = new NavigatorLlmEvaluator({
    config: navigatorConfig || resolveNavigatorConfig({ dshHome }),
    fetchImpl: navigatorFetch,
  });

  const rguardMetrics = new RguardMetricsBuffer();
  const preferencesStore = new AtomicJsonStore(path.join(effectiveStateDir, 'preferences.json'), {
    veniceMonthlyCredits: 22500,
    veniceRenewalDay: null,
  });
  const inFlightReviews = new Set();
  const reviewErrorCooldownUntil = new Map();
  const mcpHandle = createMcpHandler({ wakeups, copilot, sessions, rguardMetrics, navigatorLlm, bridge });

  wakeups.start();

  const server = http.createServer(async (req, res) => {
    try {
      // Anti-CSRF / DNS-rebinding protection: reject non-local Host and cross-site browser origins
      if (!isLocalHostHeader(req.headers.host) || isCrossSiteRequest(req)) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Forbidden cross-origin or non-local request' }));
        return;
      }

      let url;
      try {
        url = new URL(req.url || '/', `http://127.0.0.1:${port}`);
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Malformed request URL' }));
        return;
      }

      // Require JSON content-type on mutating JSON POSTs (blocks CORS simple-request text/plain & empty-type Blob CSRF!)
      if (req.method === 'POST' && (url.pathname.startsWith('/api/') || url.pathname === '/mcp')) {
        const ct = String(req.headers['content-type'] || '').toLowerCase();
        if (!ct.includes('application/json')) {
          res.writeHead(415, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Content-Type must be application/json' }));
          return;
        }
      }

      // Optional per-launch bearer token auth (enforced on /api/* when DSH_VAULT_SIDECAR_TOKEN is set)
      if (authToken && url.pathname.startsWith('/api/') && url.pathname !== '/api/health' && !url.pathname.startsWith('/api/rguard/')) {
        const authHdr = String(req.headers.authorization || '');
        const tokenParam = url.searchParams.get('token');
        const ok = authHdr === `Bearer ${authToken}` || tokenParam === authToken;
        if (!ok) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Unauthorized' }));
          return;
        }
      }

    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(DASHBOARD_HTML);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, stateDir: effectiveStateDir, navigator: navigatorLlm.getInfo() }));
      return;
    }

    const buildBadges = () => {
      const cop = copilot.getBadgesBySession();
      const wk = wakeups.pendingCountBySession();
      const ns = sessions.getBadgesByDshSession();
      const allIds = new Set([...Object.keys(cop), ...Object.keys(wk), ...Object.keys(ns)]);
      const out = {};
      for (const sid of allIds) {
        out[sid] = {
          ...(cop[sid] || { hasCharter: false, pendingGates: 0 }),
          pendingWakeups: wk[sid] || 0,
          nested: ns[sid] || null,
        };
      }
      return out;
    };

    if (req.method === 'GET' && url.pathname === '/api/rguard') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ rguard: rguardMetrics.getSnapshot(), summary: rguardMetrics.getSummary() }));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/preferences') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ preferences: preferencesStore.data }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/preferences') {
      try {
        const body = await readJsonBody(req);
        if (body.veniceMonthlyCredits !== undefined) {
          const n = Number(body.veniceMonthlyCredits);
          if (!Number.isFinite(n) || n < 100 || n > 10_000_000) {
            throw new Error('veniceMonthlyCredits must be between 100 and 10,000,000');
          }
          preferencesStore.data.veniceMonthlyCredits = Math.round(n);
        }
        if (body.veniceRenewalDay !== undefined) {
          if (body.veniceRenewalDay === null || body.veniceRenewalDay === '') {
            preferencesStore.data.veniceRenewalDay = null;
          } else {
            const d = Number(body.veniceRenewalDay);
            if (!Number.isInteger(d) || d < 1 || d > 31) {
              throw new Error('veniceRenewalDay must be an integer between 1 and 31');
            }
            preferencesStore.data.veniceRenewalDay = d;
          }
        }
        preferencesStore.save();
        broadcast({ type: 'preferences_updated', preferences: preferencesStore.data });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, preferences: preferencesStore.data }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/badges') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        badges: buildBadges(),
        preferredNavigatorModel: copilot.getPreferredNavigatorModel(),
        preferredCadenceSteps: copilot.getPreferredCadenceSteps(),
        rguardSummary: rguardMetrics.getSummary(),
      }));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/state') {
      const sessionId = url.searchParams.get('sessionId') || null;
      const workspaceId = url.searchParams.get('workspaceId') || null;
      const showAllWakeups = url.searchParams.get('allWakeups') === '1';
      const verdictLimit = Number(url.searchParams.get('verdictLimit') || 30);
      const allDeliveries = bridge.list();
      const scopedDeliveries = sessionId
        ? allDeliveries.filter((d) => d.sessionId === sessionId).slice(0, 25)
        : allDeliveries.slice(0, 25);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        sessionId,
        workspaceId,
        copilot: copilot.getState({ sessionId, verdictLimit }),
        preferredNavigatorModel: copilot.getPreferredNavigatorModel(),
        preferredCadenceSteps: copilot.getPreferredCadenceSteps(),
        sessions: sessions.getState(null, { sessionId, workspaceId }),
        navigator: navigatorLlm.getInfo(),
        wakeups: wakeups.list(null, { sessionId: showAllWakeups ? null : sessionId }),
        allWakeupsCount: wakeups.list('pending').length,
        deliveries: scopedDeliveries,
        rguard: rguardMetrics.getSnapshot(),
      }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/sessions/spawn') {
      try {
        const body = await readJsonBody(req);
        const out = sessions.spawnSession(body);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(out));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/sessions/children') {
      const parentId = url.searchParams.get('parentId') || '';
      const includeArchived = url.searchParams.get('includeArchived') === '1';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ children: sessions.listChildren(parentId, { includeArchived }) }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/sessions/close') {
      try {
        const body = await readJsonBody(req);
        const out = sessions.closeSessions(body);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(out));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/sessions/status') {
      try {
        const body = await readJsonBody(req);
        const out = sessions.updateStatus(body);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(out));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/wakeups/schedule') {
      try {
        const body = await readJsonBody(req);
        const out = wakeups.schedule(body);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(out));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/wakeups/cancel') {
      try {
        const body = await readJsonBody(req);
        const out = wakeups.cancel(body.id);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(out));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/sessions/message') {
      try {
        const body = await readJsonBody(req);
        const out = sessions.sendMessage(body);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(out));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.write(': connected\n\n');
      sseClients.add(res);
      const cleanupSse = () => sseClients.delete(res);
      res.on('close', cleanupSse);
      res.on('error', cleanupSse);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/rguard/watchdog') {
      try {
        const body = await readJsonBody(req);
        rguardMetrics.recordWatchdog(body);
        broadcast({ type: 'rguard_watchdog', watchdog: body });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/rguard/event') {
      try {
        const body = await readJsonBody(req);
        rguardMetrics.record(body);
        broadcast({ type: 'rguard_event', event: body });
        if (body.type === 'killed' && body.source === 'watchdog') {
          bridge.enqueueAndDispatch({
            kind: 'resource_guard_kill',
            sessionId: 'default',
            priority: 'high',
            message: `[RESOURCE_GUARD_WATCHDOG] Stopped ${body.offender || 'process'} (${body.reason || 'memory_limit'}) at ${body.mem_mb ?? '?'} MB.`,
            metadata: body,
          }).catch(() => {});
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/copilot/charter') {
      try {
        const body = await readJsonBody(req);
        const out = copilot.createCharter({
          ...body,
          navigatorModel: body.navigatorModel || navigatorLlm.getInfo().model || 'model-b',
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(out));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/copilot/models') {
      try {
        const body = await readJsonBody(req);
        let charter = null;
        if (body.navigatorModel) {
          copilot.setPreferredNavigatorModel(body.navigatorModel);
        }
        if (body.cadenceSteps !== undefined && !body.charterId && !body.sessionId) {
          copilot.setPreferredCadenceSteps(body.cadenceSteps);
        }
        if (body.charterId || body.sessionId) {
          charter = copilot.updateCharter(body);
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          ok: true,
          navigator: navigatorLlm.getInfo(),
          preferredNavigatorModel: copilot.getPreferredNavigatorModel(),
          preferredCadenceSteps: copilot.getPreferredCadenceSteps(),
          charter,
        }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/copilot/step') {
      try {
        const body = await readJsonBody(req);
        const stepResult = copilot.reportStep(body);
        let autoVerdict = null;
        let navigatorError = null;
        let currentDriver = stepResult.driver;
        let currentNavigator = stepResult.navigator;
        const cooldownUntil = reviewErrorCooldownUntil.get(stepResult.charterId) || 0;
        if (
          stepResult.needsNavigatorReview &&
          body.autoReview !== false &&
          !inFlightReviews.has(stepResult.charterId) &&
          Date.now() >= cooldownUntil
        ) {
          inFlightReviews.add(stepResult.charterId);
          try {
            const llmResult = await navigatorLlm.evaluate({
              reason: `Triggers: ${stepResult.triggers.join(', ')}`,
              digest: stepResult.digestForNavigator,
              model: stepResult.navigator,
            });
            if (!llmResult.skipped) {
              const applied = copilot.submitVerdict({
                charterId: stepResult.charterId,
                sessionId: stepResult.sessionId,
                decision: llmResult.decision,
                note: llmResult.note,
                newPlan: llmResult.newPlan,
                skipBridge: Boolean(body.skipBridge),
              });
              autoVerdict = applied.verdict;
              currentDriver = applied.currentDriver;
              currentNavigator = applied.currentNavigator;
            }
          } catch (navErr) {
            navigatorError = navErr.message;
            // Prevent blocking storm: back off automatic Navigator calls for 20s on provider failure
            reviewErrorCooldownUntil.set(stepResult.charterId, Date.now() + 20_000);
          } finally {
            inFlightReviews.delete(stepResult.charterId);
          }
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ stepResult, autoVerdict, navigatorError, currentDriver, currentNavigator }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/copilot/pre-action-gate') {
      try {
        const body = await readJsonBody(req);
        const gateRes = copilot.requestPreActionGate(body);
        let autoVerdict = null;
        let navigatorError = null;
        let currentDriver = gateRes.gate.driver;
        let currentNavigator = gateRes.gate.navigator;
        if (body.autoReview !== false) {
          try {
            const digest = copilot.buildNavigatorDigest(gateRes.gate.charterId);
            const llmResult = await navigatorLlm.evaluate({
              reason: `Pre-Action Gate: ${gateRes.gate.action} -> ${gateRes.gate.target}`,
              digest,
              pendingGate: gateRes.gate,
              model: digest.navigatorModel,
            });
            if (!llmResult.skipped) {
              const applied = copilot.submitVerdict({
                charterId: gateRes.gate.charterId,
                sessionId: gateRes.gate.sessionId,
                gateId: gateRes.gate.id,
                decision: llmResult.decision,
                note: llmResult.note,
                newPlan: llmResult.newPlan,
                skipBridge: Boolean(body.skipBridge),
              });
              autoVerdict = applied.verdict;
              currentDriver = applied.currentDriver;
              currentNavigator = applied.currentNavigator;
            }
          } catch (navErr) {
            // Keep persisted gate pending for manual approval instead of failing HTTP 400!
            navigatorError = navErr.message;
          }
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ...gateRes, autoVerdict, navigatorError, currentDriver, currentNavigator }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/copilot/criterion') {
      try {
        const body = await readJsonBody(req);
        const out = copilot.verifyCriterion(body);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(out));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/copilot/close') {
      try {
        const body = await readJsonBody(req);
        const out = copilot.closeCharter(body);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(out));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/copilot/swap') {
      try {
        const body = await readJsonBody(req);
        const out = copilot.swapRolesManual(body.charterId || null, body.reason || 'Manual swap from Copilot panel', body.sessionId || null);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(out));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/copilot/review') {
      try {
        const body = await readJsonBody(req);
        const digest = copilot.buildNavigatorDigest(body.charterId || null, body.sessionId || null);
        const llmResult = await navigatorLlm.evaluate({
          reason: body.reason || 'Manual Navigator review triggered from Copilot panel',
          digest,
          model: digest.navigatorModel,
        });
        if (llmResult.skipped) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(llmResult));
          return;
        }
        const applied = copilot.submitVerdict({
          charterId: digest.charterId,
          sessionId: digest.sessionId,
          decision: llmResult.decision,
          note: llmResult.note,
          newPlan: llmResult.newPlan,
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(applied));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/copilot/pre-exit') {
      try {
        const body = await readJsonBody(req);
        const out = copilot.evaluatePreExitGate(body.charterId || null, body.sessionId || null);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(out));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/copilot/verdict') {
      try {
        const body = await readJsonBody(req);
        const out = copilot.submitVerdict(body);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(out));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/mcp') {
      try {
        const body = await readJsonBody(req);
        const reply = await mcpHandle(body);
        if (reply === null) {
          res.writeHead(204);
          res.end();
        } else {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(reply));
        }
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: err.message } }));
      }
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
    } catch (err) {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message || 'Internal error' }));
      }
    }
  });

  const heartbeat = setInterval(() => {
    for (const res of sseClients) {
      try { res.write(': ping\n\n'); } catch { sseClients.delete(res); }
    }
  }, 25_000);
  heartbeat.unref?.();

  return {
    server,
    wakeups,
    copilot,
    sessions,
    navigatorLlm,
    bridge,
    rguardMetrics,
    start: () =>
      new Promise((resolve) => {
        server.listen(port, '127.0.0.1', () => {
          const addr = server.address();
          resolve(addr.port);
        });
      }),
    stop: () =>
      new Promise((resolve) => {
        clearInterval(heartbeat);
        wakeups.stop();
        for (const res of sseClients) {
          try { res.end(); } catch {}
        }
        sseClients.clear();
        server.close(() => resolve());
      }),
  };
}

// Direct CLI entry
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.DSH_VAULT_SIDECAR_PORT || 43118);
  const stateDir = process.env.DSH_VAULT_STATE_DIR || path.join(os.tmpdir(), 'dsh-vault-sidecar');
  const app = createSidecarServer({ port, stateDir });
  app.start().then((actualPort) => {
    const nav = app.navigatorLlm.getInfo();
    console.log(`Listening on http://127.0.0.1:${actualPort} (dashboard: /, mcp: /mcp, navigator: ${nav.configured ? `${nav.provider}/${nav.model}` : 'manual'})`);
  });
  process.on('SIGTERM', async () => { await app.stop(); process.exit(0); });
  process.on('SIGINT', async () => { await app.stop(); process.exit(0); });
}
