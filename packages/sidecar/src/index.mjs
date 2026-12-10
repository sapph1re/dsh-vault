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
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 2 * 1024 * 1024) {
        reject(new Error('Body too large'));
      }
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (err) { reject(err); }
    });
    req.on('error', reject);
  });
}

export function createSidecarServer({
  port = 43118,
  stateDir,
  dshHome = process.env.DSH_HOME,
  dshCliBin = process.env.DSH_CLI_BIN,
  webhookUrl = process.env.DSH_VAULT_DELIVERY_WEBHOOK,
  navigatorConfig = null,
  navigatorFetch = fetch,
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
    if (evt.type === 'verdict_submitted' && evt.verdict && evt.verdict.decision !== 'approve_continue') {
      const v = evt.verdict;
      bridge.enqueueAndDispatch({
        kind: v.decision,
        sessionId: 'default',
        priority: v.decision === 'steer' ? 'normal' : 'high',
        message: `[NAVIGATOR:${v.decision}] by ${v.byNavigator}: ${v.note}${v.newPlan ? `\nNew plan: ${v.newPlan}` : ''}`,
        metadata: { verdictId: v.id, charterId: v.charterId, decision: v.decision },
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
  const mcpHandle = createMcpHandler({ wakeups, copilot, sessions, rguardMetrics, navigatorLlm, bridge });

  wakeups.start();

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://127.0.0.1:${port}`);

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

    if (req.method === 'GET' && url.pathname === '/api/state') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        copilot: copilot.getState(),
        sessions: sessions.getState(),
        navigator: navigatorLlm.getInfo(),
        wakeups: wakeups.list(),
        deliveries: bridge.list().slice(0, 25),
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
      req.on('close', () => sseClients.delete(res));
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

    if (req.method === 'POST' && url.pathname === '/api/copilot/swap') {
      try {
        const out = copilot.swapRolesManual();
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
        const digest = copilot.buildNavigatorDigest();
        const llmResult = await navigatorLlm.evaluate({
          reason: 'Manual Navigator review triggered from dashboard',
          digest,
        });
        if (llmResult.skipped) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(llmResult));
          return;
        }
        const applied = copilot.submitVerdict({
          charterId: digest.charterId,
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
  });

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
        wakeups.stop();
        for (const res of sseClients) {
          try { res.end(); } catch {}
        }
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
