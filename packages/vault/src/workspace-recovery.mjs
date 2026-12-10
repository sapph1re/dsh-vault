import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/**
 * Crash-resilience for DeepSeek Harness's `storages/workspace.json`:
 * - Periodically backs up non-empty valid `workspace.json` -> `workspace.json.bak` (atomic).
 * - On vault open, if `workspace.json` is missing, corrupt, or has 0 workspaces after an
 *   unclean power loss, automatically restores from `.bak` OR reconstructs workspaces &
 *   sessionIds directly from durable `dsh_home/sessions/<encoded-path>/session-*.jsonl` files!
 */

function readValidWorkspaceJson(filePath) {
  if (!fs.existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (parsed && typeof parsed === 'object' && parsed.tables && parsed.tables.workspaces) {
      return parsed;
    }
  } catch {
    return null;
  }
  return null;
}

function countWorkspacesAndSessions(doc) {
  if (!doc?.tables?.workspaces) return { workspaces: 0, sessions: 0 };
  const entries = Object.values(doc.tables.workspaces);
  const sessions = entries.reduce((sum, w) => sum + (Array.isArray(w.sessionIds) ? w.sessionIds.length : 0), 0);
  return { workspaces: entries.length, sessions };
}

export function backupWorkspaceJsonIfHealthy(dshHome) {
  if (!dshHome) return false;
  const src = path.join(dshHome, 'storages', 'workspace.json');
  const doc = readValidWorkspaceJson(src);
  if (!doc) return false;
  const counts = countWorkspacesAndSessions(doc);
  if (counts.workspaces === 0 && counts.sessions === 0) return false;

  const bak = path.join(dshHome, 'storages', 'workspace.json.bak');
  const tmp = `${bak}.tmp.${process.pid}`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(doc, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, bak);
    return true;
  } catch {
    try { fs.unlinkSync(tmp); } catch {}
    return false;
  }
}

/**
 * Decode dsh session folder name like `--Users-aisling-Documents-foo--` back to a real path
 * by matching against existing paths on disk (including inside the mounted vault).
 */
function decodeSessionDirName(dirName, vaultWorkspaceDir) {
  // Format: --segment-segment-...--
  const stripped = dirName.replace(/^--/, '').replace(/--$/, '');
  if (!stripped) return null;

  // Direct slash replacement works when path segments contain no hyphens
  const naive = '/' + stripped.replace(/-/g, '/');
  if (fs.existsSync(naive)) return naive;

  // If the folder is inside the mounted vault's workspace, try matching children by slug
  if (vaultWorkspaceDir && fs.existsSync(vaultWorkspaceDir)) {
    const candidates = [vaultWorkspaceDir];
    try {
      for (const entry of fs.readdirSync(vaultWorkspaceDir, { withFileTypes: true })) {
        if (entry.isDirectory()) candidates.push(path.join(vaultWorkspaceDir, entry.name));
      }
    } catch {}
    for (const c of candidates) {
      const encoded = `--${c.replace(/^\//, '').replace(/[^a-zA-Z0-9]/g, '-')}--`;
      if (encoded === dirName || encoded.toLowerCase() === dirName.toLowerCase()) {
        return c;
      }
    }
  }
  return naive;
}

function reconstructFromSessionsDir(dshHome, vaultWorkspaceDir) {
  const sessionsRoot = path.join(dshHome, 'sessions');
  if (!fs.existsSync(sessionsRoot)) return null;

  let dirs;
  try {
    dirs = fs.readdirSync(sessionsRoot, { withFileTypes: true }).filter((d) => d.isDirectory());
  } catch {
    return null;
  }

  const workspaces = {};
  const workspaceIds = [];

  for (const d of dirs) {
    const fullDir = path.join(sessionsRoot, d.name);
    let sessionFiles;
    try {
      sessionFiles = fs.readdirSync(fullDir).filter((f) => f.endsWith('.jsonl'));
    } catch {
      continue;
    }
    if (sessionFiles.length === 0) continue;

    // Sort newest first by mtime
    const sessionIds = sessionFiles
      .map((f) => ({
        id: f.replace(/\.jsonl$/, ''),
        mtime: fs.statSync(path.join(fullDir, f)).mtimeMs,
      }))
      .sort((a, b) => b.mtime - a.mtime)
      .map((x) => x.id);

    const decodedPath = decodeSessionDirName(d.name, vaultWorkspaceDir) || vaultWorkspaceDir || dshHome;
    const wsId = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    workspaces[wsId] = {
      path: decodedPath,
      title: path.basename(decodedPath) || 'workspace',
      sessionIds,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    workspaceIds.push(wsId);
  }

  if (workspaceIds.length === 0) return null;

  return {
    unit: { name: 'workspace', version: 2 },
    global: {
      initialized: true,
      defaultWorkspaceId: workspaceIds[0],
      workspaceIds,
      archivedSessionIds: [],
      pinnedSessionIds: [],
    },
    tables: { workspaces },
  };
}

export function recoverWorkspaceJsonIfNeeded(dshHome, vaultWorkspaceDir) {
  const storagesDir = path.join(dshHome, 'storages');
  fs.mkdirSync(storagesDir, { recursive: true, mode: 0o700 });
  const target = path.join(storagesDir, 'workspace.json');
  const bak = path.join(storagesDir, 'workspace.json.bak');

  const current = readValidWorkspaceJson(target);
  const currentCounts = countWorkspacesAndSessions(current);

  if (current && (currentCounts.sessions > 0 || currentCounts.workspaces > 0)) {
    // Healthy — refresh backup snapshot
    backupWorkspaceJsonIfHealthy(dshHome);
    return { recovered: false, source: 'healthy', ...currentCounts };
  }

  // Try backup first
  const backupDoc = readValidWorkspaceJson(bak);
  const bakCounts = countWorkspacesAndSessions(backupDoc);
  if (backupDoc && (bakCounts.sessions > 0 || bakCounts.workspaces > 0)) {
    const tmp = `${target}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(backupDoc, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, target);
    return { recovered: true, source: 'backup', ...bakCounts };
  }

  // Fallback: reconstruct from durable sessions/*.jsonl on disk
  const rebuilt = reconstructFromSessionsDir(dshHome, vaultWorkspaceDir);
  if (rebuilt) {
    const counts = countWorkspacesAndSessions(rebuilt);
    const tmp = `${target}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(rebuilt, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, target);
    backupWorkspaceJsonIfHealthy(dshHome);
    return { recovered: true, source: 'sessions-jsonl', ...counts };
  }

  return { recovered: false, source: 'empty', workspaces: 0, sessions: 0 };
}
