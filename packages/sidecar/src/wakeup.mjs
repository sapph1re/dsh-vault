import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { AtomicJsonStore } from './store.mjs';

function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

export class WakeupScheduler {
  constructor(stateDir, onEvent = () => {}) {
    this.store = new AtomicJsonStore(path.join(stateDir, 'wakeups.json'), { items: [] });
    this.onEvent = onEvent;
    this.interval = null;
  }

  start() {
    if (this.interval) return;
    this.interval = setInterval(() => this.tick(), 1000);
    this.interval.unref?.();
  }

  stop() {
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = null;
    }
  }

  list(statusFilter, { sessionId = null } = {}) {
    let items = this.store.data.items;
    if (sessionId) items = items.filter((w) => w.sessionId === sessionId);
    return statusFilter ? items.filter((w) => w.status === statusFilter) : items;
  }

  pendingCountBySession() {
    const out = {};
    for (const w of this.store.data.items) {
      if (w.status !== 'pending' || !w.sessionId) continue;
      out[w.sessionId] = (out[w.sessionId] || 0) + 1;
    }
    return out;
  }

  schedule({ sessionId = 'default', kind = 'timer', delaySeconds, pid, watchPath, prompt, label }) {
    if (!prompt || typeof prompt !== 'string' || !prompt.trim()) throw new Error('prompt is required');
    const allowedKinds = new Set(['timer', 'job_pid', 'file_change']);
    if (!allowedKinds.has(kind)) throw new Error(`Invalid wakeup kind '${kind}'`);

    let resolvedDelay = null;
    let resolvedPid = null;
    let resolvedWatchPath = null;

    if (kind === 'timer') {
      const n = Number(delaySeconds ?? 60);
      if (!Number.isFinite(n) || n < 1) throw new Error('delaySeconds must be a positive number (>= 1)');
      resolvedDelay = n;
    } else if (kind === 'job_pid') {
      const p = Number(pid);
      if (!Number.isInteger(p) || p <= 1) throw new Error('pid must be a valid positive integer (> 1)');
      resolvedPid = p;
    } else if (kind === 'file_change') {
      if (!watchPath || typeof watchPath !== 'string' || !watchPath.trim()) {
        throw new Error('watchPath is required for file_change wakeups');
      }
      resolvedWatchPath = watchPath.trim();
    }

    const id = `wk-${crypto.randomBytes(4).toString('hex')}`;
    const now = Date.now();
    const record = {
      id,
      sessionId: String(sessionId || 'default'),
      kind,
      label: String(label || prompt.trim().slice(0, 60)),
      prompt: prompt.trim(),
      status: 'pending',
      createdAt: new Date(now).toISOString(),
      fireAt: kind === 'timer' ? new Date(now + resolvedDelay * 1000).toISOString() : null,
      pid: resolvedPid,
      watchPath: resolvedWatchPath,
      baselineMtimeMs: null,
      firedAt: null,
      reason: null,
    };

    if (kind === 'file_change' && record.watchPath) {
      try {
        if (fs.existsSync(record.watchPath)) {
          record.baselineMtimeMs = fs.statSync(record.watchPath).mtimeMs;
        }
      } catch {}
    }

    this.store.data.items.unshift(record);
    if (this.store.data.items.length > 300) {
      this.store.data.items = this.store.data.items.slice(0, 300);
    }
    this.store.save();
    this.onEvent({ type: 'wakeup_scheduled', wakeup: record });
    return record;
  }

  cancel(id) {
    const item = this.store.data.items.find((w) => w.id === id);
    if (!item) throw new Error(`Wakeup not found: ${id}`);
    if (item.status !== 'pending') {
      throw new Error(`Cannot cancel wakeup '${id}' (already ${item.status})`);
    }
    item.status = 'cancelled';
    this.store.save();
    this.onEvent({ type: 'wakeup_cancelled', wakeup: item });
    return item;
  }

  tick() {
    const now = Date.now();
    let changed = false;

    for (const item of this.store.data.items) {
      if (item.status !== 'pending') continue;
      let shouldFire = false;
      let reason = null;

      if (item.kind === 'timer' && item.fireAt && Date.parse(item.fireAt) <= now) {
        shouldFire = true;
        reason = 'timer_elapsed';
      } else if (item.kind === 'job_pid' && item.pid) {
        if (!isPidAlive(item.pid)) {
          shouldFire = true;
          reason = `pid_${item.pid}_exited`;
        }
      } else if (item.kind === 'file_change' && item.watchPath) {
        try {
          if (fs.existsSync(item.watchPath)) {
            const mtime = fs.statSync(item.watchPath).mtimeMs;
            if (item.baselineMtimeMs === null || Math.abs(mtime - item.baselineMtimeMs) > 1) {
              shouldFire = true;
              reason = `file_changed:${item.watchPath}`;
            }
          }
        } catch {}
      }

      if (shouldFire) {
        item.status = 'fired';
        item.firedAt = new Date(now).toISOString();
        item.reason = reason;
        changed = true;
        this.onEvent({ type: 'wakeup_fired', wakeup: item });
      }
    }

    if (changed) {
      this.store.save();
    }
  }
}
