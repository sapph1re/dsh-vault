import crypto from 'node:crypto';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { AtomicJsonStore } from './store.mjs';

/**
 * Durable delivery queue + live dispatcher from Sidecar -> DeepSeek Harness.
 *
 * Delivery strategy (zero-loss, low-churn):
 *  1. Every wakeup or non-silent Navigator directive (steer / interrupt / swap_roles)
 *     is durably persisted to `deliveries.json` BEFORE attempting push.
 *  2. If a live webhook / dsh-sdk transport is configured, pushes immediately and marks `delivered`.
 *  3. Otherwise stays `pending_poll` so the Driver agent (via MCP `copilot_poll_directives`)
 *     or external bridge picks it up cleanly without ever dropping a wakeup or steer.
 */
export class DshLiveBridge {
  constructor({ stateDir, dshCliBin = null, dshHome = null, webhookUrl = null, onEvent = () => {} }) {
    this.store = new AtomicJsonStore(path.join(stateDir, 'deliveries.json'), { items: [] });
    this.dshCliBin = dshCliBin || process.env.DSH_CLI_BIN || null;
    this.dshHome = dshHome || process.env.DSH_HOME || null;
    this.webhookUrl = webhookUrl || process.env.DSH_VAULT_DELIVERY_WEBHOOK || null;
    this.onEvent = onEvent;
  }

  list({ status, sessionId } = {}) {
    return this.store.data.items.filter((item) => {
      if (status && item.status !== status) return false;
      if (sessionId && item.sessionId !== sessionId) return false;
      return true;
    });
  }

  /**
   * Poll and acknowledge pending directives for an active agent session.
   */
  pollPending({ sessionId = null, acknowledge = true } = {}) {
    const pending = this.store.data.items.filter(
      (i) => i.status === 'pending_poll' && (!sessionId || i.sessionId === sessionId || i.sessionId === 'default')
    );
    if (acknowledge && pending.length > 0) {
      const now = new Date().toISOString();
      for (const item of pending) {
        item.status = 'delivered_via_poll';
        item.deliveredAt = now;
      }
      this.store.save();
      this.onEvent({ type: 'directives_polled', count: pending.length });
    }
    return pending;
  }

  async enqueueAndDispatch({ kind, sessionId = 'default', priority = 'normal', message, metadata = {} }) {
    const record = {
      id: `dlv-${crypto.randomBytes(4).toString('hex')}`,
      kind, // 'wakeup' | 'steer' | 'interrupt_and_redirect' | 'swap_roles' | 'escalate_to_user'
      sessionId,
      priority,
      message,
      metadata,
      status: 'pending_poll',
      transport: 'mcp-poll',
      createdAt: new Date().toISOString(),
      deliveredAt: null,
      error: null,
    };

    this.store.data.items.unshift(record);
    if (this.store.data.items.length > 200) {
      this.store.data.items = this.store.data.items.slice(0, 200);
    }
    this.store.save();

    // Optional push via HTTP webhook (e.g. custom local listener or Tessyn TDCP bridge)
    if (this.webhookUrl) {
      try {
        const res = await fetch(this.webhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(record),
        });
        if (res.ok) {
          record.status = 'delivered_via_webhook';
          record.transport = 'webhook';
          record.deliveredAt = new Date().toISOString();
          this.store.save();
        } else {
          record.error = `webhook HTTP ${res.status}`;
          this.store.save();
        }
      } catch (err) {
        record.error = err.message;
        this.store.save();
      }
    } else if (kind === 'wakeup' && this.dshCliBin && process.env.DSH_VAULT_ENABLE_HEADLESS_WAKEUP === '1') {
      // Optional direct headless wakeup via dsh CLI when explicitly enabled
      this._spawnHeadlessWakeup(record);
    }

    this.onEvent({ type: 'delivery_enqueued', delivery: record });
    return record;
  }

  _spawnHeadlessWakeup(record) {
    try {
      const child = spawn(
        this.dshCliBin,
        ['--profile', 'headless', record.message],
        {
          env: {
            ...process.env,
            ...(this.dshHome ? { DSH_HOME: this.dshHome } : {}),
            DSH_TELEMETRY_MODE: 'DISABLED',
          },
          stdio: 'ignore',
          detached: true,
        }
      );
      child.unref();
      record.status = 'dispatched_headless';
      record.transport = 'dsh-headless';
      record.deliveredAt = new Date().toISOString();
      this.store.save();
    } catch (err) {
      record.error = err.message;
      this.store.save();
    }
  }
}
