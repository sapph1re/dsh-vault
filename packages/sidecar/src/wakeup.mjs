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

  list(statusFilter) {
    const items = this.store.data.items;
    return statusFilter ? items.filter((w) => w.status === statusFilter) : items;
  }

  schedule({ sessionId = 'default', kind = 'timer', delaySeconds, pid, watchPath, prompt, label }) {
    if (!prompt) throw new Error('prompt is required');
    const id = `wk-${crypto.randomBytes(4).toString('hex')}`;
    const now = Date.now();
    const record = {
      id,
      sessionId,
      kind,
      label: label || prompt.slice(0, 60),
      prompt,
      status: 'pending',
      createdAt: new Date(now).toISOString(),
      fireAt: kind === 'timer' ? new Date(now + Math.max(1, Number(delaySeconds || 60)) * 1000).toISOString() : null,
      pid: kind === 'job_pid' ? Number(pid) : null,
      watchPath: kind === 'file_change' ? String(watchPath) : null,
      baselineMtimeMs: null,
      firedAt: null,
      reason: null,
    };

    if (kind === 'file_change' && record.watchPath && fs.existsSync(record.watchPath)) {
      record.baselineMtimeMs = fs.statSync(record.watchPath).mtimeMs;
    }

    this.store.data.items.unshift(record);
    this.store.save();
    this.onEvent({ type: 'wakeup_scheduled', wakeup: record });
    return record;
  }

  cancel(id) {
    const item = this.store.data.items.find((w) => w.id === id);
    if (!item) throw new Error(`Wakeup not found: ${id}`);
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
        if (fs.existsSync(item.watchPath)) {
          const mtime = fs.statSync(item.watchPath).mtimeMs;
          if (item.baselineMtimeMs === null || Math.abs(mtime - item.baselineMtimeMs) > 1) {
            shouldFire = true;
            reason = `file_changed:${item.watchPath}`;
          }
        }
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
