import crypto from 'node:crypto';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { AtomicJsonStore } from './store.mjs';

/**
 * Durable arbitrary-depth Nested Session Tree Manager.
 *
 * Lets any master session spawn persistent child sessions (and grandchildren),
 * each with its own isolated context, role, model, and independent subagent budget,
 * while exchanging concise messages & status summaries across any nodes in the tree.
 */
export class NestedSessionTree {
  constructor({ stateDir, dshCliBin = null, dshHome = null, bridge = null, onEvent = () => {} }) {
    this.store = new AtomicJsonStore(path.join(stateDir, 'sessions-tree.json'), {
      nodes: {},
      messages: [],
    });
    this.dshCliBin = dshCliBin || process.env.DSH_CLI_BIN || null;
    this.dshHome = dshHome || process.env.DSH_HOME || null;
    this.bridge = bridge;
    this.onEvent = onEvent;
  }

  _buildTree(rootId = null) {
    const all = Object.values(this.store.data.nodes);
    const byParent = new Map();
    for (const node of all) {
      const key = node.parentId || '__ROOT__';
      if (!byParent.has(key)) byParent.set(key, []);
      byParent.get(key).push(node);
    }

    const attach = (node) => ({
      ...node,
      children: (byParent.get(node.id) || []).map(attach),
    });

    if (rootId) {
      const target = this.store.data.nodes[rootId];
      if (!target) throw new Error(`Session not found: ${rootId}`);
      return [attach(target)];
    }
    return (byParent.get('__ROOT__') || []).map(attach);
  }

  getState(rootId = null) {
    return {
      tree: this._buildTree(rootId),
      flatCount: Object.keys(this.store.data.nodes).length,
      recentMessages: this.store.data.messages.slice(0, 30),
    };
  }

  spawnSession({
    parentId = null,
    title,
    goal,
    role = 'worker',
    model = null,
    workspace = null,
    dshSessionId = null,
    runNow = false,
  }) {
    if (!title && !goal) throw new Error('title or goal is required');
    if (parentId && !this.store.data.nodes[parentId]) {
      throw new Error(`Parent session not found: ${parentId}`);
    }

    const id = `sess-${crypto.randomBytes(4).toString('hex')}`;
    const parent = parentId ? this.store.data.nodes[parentId] : null;
    const depth = parent ? parent.depth + 1 : 0;
    const pathName = parent ? `${parent.pathName}/${slugify(title || id)}` : slugify(title || 'root');

    const node = {
      id,
      parentId: parentId || null,
      depth,
      pathName,
      title: title || goal.slice(0, 64),
      goal: goal || title,
      role,
      model: model || 'default',
      workspace: workspace || parent?.workspace || null,
      dshSessionId: dshSessionId || null,
      status: runNow ? 'running' : 'idle',
      summary: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    this.store.data.nodes[id] = node;
    this.store.save();
    this.onEvent({ type: 'nested_session_spawned', session: node });

    if (runNow && this.dshCliBin && process.env.DSH_VAULT_ENABLE_HEADLESS_NESTED === '1') {
      this._runHeadlessChild(node);
    }

    return node;
  }

  updateStatus({ sessionId, status, summary = null, dshSessionId = null }) {
    const allowed = new Set(['idle', 'running', 'blocked', 'done', 'failed']);
    if (!allowed.has(status)) {
      throw new Error(`Invalid status '${status}'. Allowed: ${[...allowed].join(', ')}`);
    }
    const node = this.store.data.nodes[sessionId];
    if (!node) throw new Error(`Session not found: ${sessionId}`);

    node.status = status;
    if (summary !== null && summary !== undefined) node.summary = String(summary).slice(0, 2000);
    if (dshSessionId) node.dshSessionId = dshSessionId;
    node.updatedAt = new Date().toISOString();
    this.store.save();

    this.onEvent({ type: 'nested_session_updated', session: node });

    // Notify parent session cleanly on completion/blockage without dumping raw tool spam
    if (node.parentId && (status === 'done' || status === 'blocked' || status === 'failed') && this.bridge) {
      this.bridge.enqueueAndDispatch({
        kind: 'nested_session_update',
        sessionId: node.parentId,
        priority: status === 'failed' || status === 'blocked' ? 'high' : 'normal',
        message: `[CHILD:${node.pathName} (${node.id}) -> ${status}] ${node.summary || node.goal}`,
        metadata: { childId: node.id, parentId: node.parentId, status },
      }).catch(() => {});
    }

    return node;
  }

  sendMessage({ fromSessionId = 'user', toSessionId, message }) {
    if (!message) throw new Error('message is required');
    const target = this.store.data.nodes[toSessionId];
    if (!target) throw new Error(`Target session not found: ${toSessionId}`);

    const msg = {
      id: `smsg-${crypto.randomBytes(4).toString('hex')}`,
      fromSessionId,
      toSessionId,
      toPathName: target.pathName,
      message: String(message).slice(0, 4000),
      at: new Date().toISOString(),
    };

    this.store.data.messages.unshift(msg);
    if (this.store.data.messages.length > 200) {
      this.store.data.messages = this.store.data.messages.slice(0, 200);
    }
    this.store.save();

    this.onEvent({ type: 'nested_session_message', message: msg });

    if (this.bridge) {
      this.bridge.enqueueAndDispatch({
        kind: 'session_message',
        sessionId: toSessionId,
        priority: 'normal',
        message: `[MSG from ${fromSessionId} -> ${target.pathName}] ${msg.message}`,
        metadata: { messageId: msg.id, fromSessionId, toSessionId },
      }).catch(() => {});
    }

    return msg;
  }

  _runHeadlessChild(node) {
    try {
      const prompt = [
        `You are nested session '${node.pathName}' (id: ${node.id}, role: ${node.role}).`,
        `Goal: ${node.goal}`,
        `When finished, call dsh_vault.session_update_status(session_id="${node.id}", status="done", summary="<concise result>").`,
      ].join('\n');

      const child = spawn(this.dshCliBin, ['--profile', 'headless', prompt], {
        env: {
          ...process.env,
          ...(this.dshHome ? { DSH_HOME: this.dshHome } : {}),
          DSH_TELEMETRY_MODE: 'DISABLED',
        },
        stdio: 'ignore',
        detached: true,
      });
      child.unref();
    } catch {
      // Non-fatal; session remains registered for interactive or manual execution
    }
  }
}

function slugify(text) {
  return String(text || 'session')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24) || 'session';
}
