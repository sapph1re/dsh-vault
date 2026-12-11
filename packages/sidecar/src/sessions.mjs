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

    const attach = (node, seen = new Set()) => {
      if (seen.has(node.id)) return { ...node, children: [] };
      const nextSeen = new Set(seen);
      nextSeen.add(node.id);
      return {
        ...node,
        children: (byParent.get(node.id) || []).map((ch) => attach(ch, nextSeen)),
      };
    };

    if (rootId) {
      const target = this.store.data.nodes[rootId];
      if (!target) throw new Error(`Session not found: ${rootId}`);
      return [attach(target)];
    }
    return (byParent.get('__ROOT__') || []).map((n) => attach(n));
  }

  findByDshSessionId(dshSessionId) {
    if (!dshSessionId) return null;
    if (this.store.data.nodes[dshSessionId]) return this.store.data.nodes[dshSessionId];
    return Object.values(this.store.data.nodes).find((n) => n.dshSessionId === dshSessionId) || null;
  }

  getBadgesByDshSession() {
    const out = {};
    const all = Object.values(this.store.data.nodes);
    const childCount = new Map();
    for (const n of all) {
      if (n.parentId) {
        const parentNode = this.store.data.nodes[n.parentId];
        const pKey = parentNode?.dshSessionId || n.parentId;
        childCount.set(pKey, (childCount.get(pKey) || 0) + 1);
      }
    }
    for (const n of all) {
      const key = n.dshSessionId || n.id;
      const parentNode = n.parentId ? this.store.data.nodes[n.parentId] : null;
      out[key] = {
        nodeId: n.id,
        dshSessionId: n.dshSessionId || null,
        title: n.title,
        goal: n.goal,
        summary: n.summary || null,
        isNestedChild: Boolean(n.parentId),
        depth: n.depth,
        parentId: n.parentId,
        parentTitle: parentNode?.title || null,
        parentDshSessionId: parentNode?.dshSessionId || null,
        childCount: childCount.get(key) || 0,
        role: n.role,
        status: n.status,
        createdAt: n.createdAt || null,
      };
    }
    return out;
  }

  getState(rootId = null, { workspaceId = null, sessionId = null } = {}) {
    let tree;
    let relevantIds = null;
    if (rootId) {
      tree = this._buildTree(rootId);
    } else if (sessionId) {
      // Strictly scope to THIS session's lineage tree (no bleeding unrelated sessions in same workspace!)
      const selfNode = this.findByDshSessionId(sessionId);
      if (selfNode) {
        let cur = selfNode;
        const visited = new Set([cur.id]);
        while (cur.parentId && this.store.data.nodes[cur.parentId] && !visited.has(cur.parentId)) {
          cur = this.store.data.nodes[cur.parentId];
          visited.add(cur.id);
        }
        tree = this._buildTree(cur.id);
      } else {
        tree = [];
      }
      relevantIds = new Set();
      const collect = (nodes) => {
        for (const n of nodes) {
          relevantIds.add(n.id);
          if (n.dshSessionId) relevantIds.add(n.dshSessionId);
          collect(n.children || []);
        }
      };
      collect(tree);
    } else if (workspaceId) {
      tree = this._buildTree(null).filter((n) => n.workspaceId === workspaceId);
    } else {
      tree = this._buildTree(null);
    }

    const recentMessages = relevantIds
      ? this.store.data.messages.filter((m) => relevantIds.has(m.fromSessionId) || relevantIds.has(m.toSessionId)).slice(0, 30)
      : this.store.data.messages.slice(0, 30);

    const countNodes = (arr) => arr.reduce((sum, n) => sum + 1 + countNodes(n.children || []), 0);
    return {
      tree,
      flatCount: sessionId || workspaceId ? countNodes(tree) : Object.keys(this.store.data.nodes).length,
      recentMessages,
      currentNode: sessionId ? this.findByDshSessionId(sessionId) : null,
    };
  }

  spawnSession({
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
    runNow = false,
  }) {
    if (!title && !goal) throw new Error('title or goal is required');

    // Auto-ensure parent node exists when spawning a child under a real DSH session!
    let resolvedParentId = parentId || null;
    if (!resolvedParentId && parentDshSessionId) {
      const existingParent = this.findByDshSessionId(parentDshSessionId);
      if (existingParent) {
        resolvedParentId = existingParent.id;
        if (parentTitle && existingParent.title === 'Master Session') {
          existingParent.title = String(parentTitle);
        }
      } else {
        const rootNode = {
          id: parentDshSessionId,
          parentId: null,
          depth: 0,
          pathName: slugify(parentTitle || (workspace ? path.basename(workspace) : 'root')),
          title: String(parentTitle || 'Master Session'),
          goal: 'Orchestrator session',
          role: 'orchestrator',
          model: 'default',
          workspace: workspace || null,
          workspaceId: workspaceId || null,
          dshSessionId: parentDshSessionId,
          status: 'running',
          summary: null,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        this.store.data.nodes[rootNode.id] = rootNode;
        resolvedParentId = rootNode.id;
      }
    }

    if (resolvedParentId && !this.store.data.nodes[resolvedParentId]) {
      throw new Error(`Parent session not found: ${resolvedParentId}`);
    }

    // Deduplicate by dshSessionId if already registered
    if (dshSessionId) {
      const existing = this.findByDshSessionId(dshSessionId);
      if (existing) return existing;
    }

    const id = dshSessionId && !this.store.data.nodes[dshSessionId]
      ? dshSessionId
      : `sess-${crypto.randomBytes(4).toString('hex')}`;
    const parent = resolvedParentId ? this.store.data.nodes[resolvedParentId] : null;
    const depth = parent ? parent.depth + 1 : 0;
    const pathName = parent ? `${parent.pathName}/${slugify(title || id)}` : slugify(title || 'root');

    const node = {
      id,
      parentId: resolvedParentId,
      depth,
      pathName,
      title: title || goal.slice(0, 64),
      goal: goal || title,
      role,
      model: model || 'default',
      workspace: workspace || parent?.workspace || null,
      workspaceId: workspaceId || parent?.workspaceId || null,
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
      const parentNode = this.store.data.nodes[node.parentId];
      const targetParentSession = parentNode?.dshSessionId || node.parentId;
      this.bridge.enqueueAndDispatch({
        kind: 'nested_session_update',
        sessionId: targetParentSession,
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
