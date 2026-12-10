import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';

/**
 * Crash-resilience & Session Store Integrity Repair for DeepSeek Harness (`dsh`):
 *
 * Why this exists:
 * 1. `dsh-session-persistence-jsonl` runs `assertStoredIdentity()` on EVERY session file
 *    during startup (`sessionPersistence.list()`). If even ONE session has a mismatched
 *    directory name vs header `id`/`cwd` (e.g. after migrating sessions into an encrypted
 *    vault) or a duplicate session ID across two project directories, `assertStoredIdentity()`
 *    throws a plain `Error` (NOT `SessionPersistenceCorruptionError`), which aborts
 *    `WorkspaceRegistry[Service.init]()` and leaves `workspace-controller` + `session-controller`
 *    permanently `pending` — causing DeepSeek Harness UI to display "Workspaces — No sessions yet"
 *    even when all files and transcripts are intact!
 * 2. Sudden power loss while mounted can leave `storages/workspace.json` missing, truncated,
 *    or inconsistent with `WorkspaceRegistry.validateStoredState()`.
 *
 * All repairs are 100% lossless:
 * - Atomic temp-file + rename writes.
 * - Duplicates are moved to `<vault>/sidecar/quarantined-sessions/<timestamp>/` (never deleted).
 * - Backups are kept outside `dsh_home/storages/` in `<vault>/sidecar/workspace.json.bak`.
 */

const ZSTD_MAGIC = 0xfd2fb528;

// ── Exact dsh-session-persistence-jsonl path encoding ────────────────────────

export function encodeSegment(raw) {
  if (!raw || raw.length === 0) throw new Error('cannot encode an empty path segment');
  if (raw === '.') return '~002E';
  if (raw === '..') return '~002E~002E';
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    const ch = String.fromCharCode(code);
    if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) out += ch;
    else out += '~' + code.toString(16).toUpperCase().padStart(4, '0');
  }
  return out;
}

export function projectKey(cwd) {
  if (!cwd || cwd.length === 0) throw new Error('cannot encode an empty project path');
  let readable = '';
  let separatorRun = false;
  for (let i = 0; i < cwd.length; i++) {
    const code = cwd.charCodeAt(i);
    const ch = String.fromCharCode(code);
    if (ch === '/' || ch === '\\' || ch === ':') {
      if (!separatorRun) readable += '-';
      separatorRun = true;
    } else if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) {
      readable += ch;
      separatorRun = false;
    } else {
      readable += '~' + code.toString(16).toUpperCase().padStart(4, '0');
      separatorRun = false;
    }
  }
  return `--${(readable.replace(/^-+/, '') || 'root').slice(0, 251)}--`;
}

export function expectedProjectDirName(cwd) {
  return cwd === undefined ? '_no-cwd' : projectKey(cwd);
}

// ── Zstandard frame-0 header inspection & lossless frame-0 rewrite ───────────

/**
 * Locate the byte range [0, end) of the first complete Zstandard frame in `buffer`.
 * Returns `null` if incomplete or invalid.
 */
export function findFirstZstdFrameEnd(buffer) {
  if (!buffer || buffer.length < 5) return null;
  if (buffer.readUInt32LE(0) !== ZSTD_MAGIC) return null;
  let offset = 4;
  const descriptor = buffer.readUInt8(offset++);
  if ((descriptor & 24) !== 0) return null; // reserved bits must be 0
  const contentSizeFlag = descriptor >>> 6;
  const singleSegment = (descriptor & 32) !== 0;
  const checksum = (descriptor & 4) !== 0;
  const dictionaryFlag = descriptor & 3;
  const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag;
  const contentSizeBytes = contentSizeFlag === 0 ? (singleSegment ? 1 : 0) : 1 << contentSizeFlag;
  const remainingHeaderBytes = (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes;
  if (buffer.length - offset < remainingHeaderBytes) return null;
  offset += remainingHeaderBytes;

  for (;;) {
    if (buffer.length - offset < 3) return null;
    const blockHeader = buffer.readUIntLE(offset, 3);
    offset += 3;
    const lastBlock = (blockHeader & 1) !== 0;
    const blockType = (blockHeader >>> 1) & 3;
    const blockSize = blockHeader >>> 3;
    if (blockType === 3) return null; // reserved block type
    const payloadBytes = blockType === 1 ? 1 : blockSize; // RLE block has 1-byte payload
    if (buffer.length - offset < payloadBytes) return null;
    offset += payloadBytes;
    if (lastBlock) break;
  }
  if (checksum) {
    if (buffer.length - offset < 4) return null;
    offset += 4;
  }
  return offset;
}

/**
 * Read the parsed JSON header from a `session.v*.jsonl.zstd` or `session.v*.jsonl` file.
 * Returns `{ header, compression, frame0End }` or `null` if unreadable.
 */
export function readSessionLogHeader(filePath) {
  try {
    if (filePath.endsWith('.zstd')) {
      if (typeof zlib.zstdDecompressSync !== 'function') return null;
      const fd = fs.openSync(filePath, 'r');
      try {
        const probeSize = Math.min(fs.fstatSync(fd).size, 256 * 1024);
        if (probeSize < 5) return null;
        const buf = Buffer.alloc(probeSize);
        const bytesRead = fs.readSync(fd, buf, 0, probeSize, 0);
        const slice = buf.subarray(0, bytesRead);
        const frame0End = findFirstZstdFrameEnd(slice);
        if (frame0End === null) return null;
        const plain = zlib.zstdDecompressSync(slice.subarray(0, frame0End)).toString('utf8');
        const firstLine = plain.split('\n')[0];
        const header = JSON.parse(firstLine);
        if (!header || typeof header !== 'object' || typeof header.id !== 'string') return null;
        return { header, compression: 'zstd', frame0End };
      } finally {
        fs.closeSync(fd);
      }
    }
    if (filePath.endsWith('.jsonl')) {
      const fd = fs.openSync(filePath, 'r');
      try {
        const probeSize = Math.min(fs.fstatSync(fd).size, 64 * 1024);
        const buf = Buffer.alloc(probeSize);
        const bytesRead = fs.readSync(fd, buf, 0, probeSize, 0);
        const text = buf.subarray(0, bytesRead).toString('utf8');
        const nl = text.indexOf('\n');
        const firstLine = nl === -1 ? text : text.slice(0, nl);
        const header = JSON.parse(firstLine);
        if (!header || typeof header !== 'object' || typeof header.id !== 'string') return null;
        return { header, compression: 'plain', frame0End: nl === -1 ? Buffer.byteLength(firstLine) : nl + 1 };
      } finally {
        fs.closeSync(fd);
      }
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Losslessly rewrite ONLY the header frame (frame 0) of a session log file via atomic rename.
 * Every subsequent event frame in the file is preserved byte-for-byte!
 */
export function rewriteSessionLogHeader(filePath, newHeader, compression, frame0End) {
  const fullBuf = fs.readFileSync(filePath);
  const rest = fullBuf.subarray(frame0End);
  const headerLine = Buffer.from(JSON.stringify(newHeader) + '\n', 'utf8');
  const newPrefix = compression === 'zstd' ? zlib.zstdCompressSync(headerLine) : headerLine;
  const combined = Buffer.concat([newPrefix, rest]);

  const tmp = `${filePath}.repair.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, combined, { mode: 0o600 });
  fs.renameSync(tmp, filePath);
}

function parseGenerationFilename(name) {
  const m = /^session\.v(\d+)\.jsonl(\.zstd)?$/.exec(name);
  if (!m) return null;
  return { version: Number(m[1]), compression: m[2] ? 'zstd' : 'plain' };
}

function findHighestGenerationLog(sessDir) {
  let entries;
  try {
    entries = fs.readdirSync(sessDir);
  } catch {
    return null;
  }
  let best = null;
  for (const name of entries) {
    const parsed = parseGenerationFilename(name);
    if (!parsed) continue;
    if (!best || parsed.version > best.version || (parsed.version === best.version && parsed.compression === 'zstd')) {
      best = { ...parsed, filePath: path.join(sessDir, name) };
    }
  }
  return best;
}

// ── Workspace JSON helpers ───────────────────────────────────────────────────

function backupFilePath(dshHome) {
  // Store backup outside `dsh_home/storages/` in sibling `<vault>/sidecar/workspace.json.bak`
  const vaultRoot = path.dirname(dshHome);
  const sidecarDir = path.join(vaultRoot, 'sidecar');
  if (fs.existsSync(sidecarDir)) {
    return path.join(sidecarDir, 'workspace.json.bak');
  }
  // Fallback for standalone tests without sibling `sidecar/`
  return path.join(dshHome, '.workspace.json.bak');
}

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

function writeAtomicJson(targetPath, doc) {
  const tmp = `${targetPath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(doc, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, targetPath);
    return true;
  } catch {
    try { fs.unlinkSync(tmp); } catch {}
    return false;
  }
}

export function backupWorkspaceJsonIfHealthy(dshHome) {
  if (!dshHome) return false;
  const src = path.join(dshHome, 'storages', 'workspace.json');
  const doc = readValidWorkspaceJson(src);
  if (!doc) return false;
  const counts = countWorkspacesAndSessions(doc);
  if (counts.workspaces === 0 && counts.sessions === 0) return false;

  const bak = backupFilePath(dshHome);
  fs.mkdirSync(path.dirname(bak), { recursive: true, mode: 0o700 });
  const ok = writeAtomicJson(bak, doc);

  // Clean up legacy `storages/workspace.json.bak` so `storages/` stays pristine for dsh
  const legacyBak = path.join(dshHome, 'storages', 'workspace.json.bak');
  if (ok && legacyBak !== bak && fs.existsSync(legacyBak)) {
    try { fs.unlinkSync(legacyBak); } catch {}
  }
  return ok;
}

/**
 * Collect canonical directory paths for known workspaces inside the vault so we can map
 * `<projDir>` keys back to their real directory paths (for migrated-session header repair).
 */
function buildVaultProjectKeyMap(dshHome, vaultWorkspaceDir) {
  const byKey = new Map();
  const addPath = (p) => {
    if (!p || typeof p !== 'string') return;
    try {
      const real = fs.existsSync(p) ? fs.realpathSync(p) : p;
      byKey.set(projectKey(real), real);
      if (real !== p) byKey.set(projectKey(p), real);
    } catch {
      try { byKey.set(projectKey(p), p); } catch {}
    }
  };

  // 1. Workspaces already declared in workspace.json
  const wsDoc = readValidWorkspaceJson(path.join(dshHome, 'storages', 'workspace.json'));
  if (wsDoc?.tables?.workspaces) {
    for (const w of Object.values(wsDoc.tables.workspaces)) {
      addPath(w.path);
    }
  }

  // 2. Directories inside the mounted vault workspace (depth 2)
  if (vaultWorkspaceDir && fs.existsSync(vaultWorkspaceDir)) {
    addPath(vaultWorkspaceDir);
    try {
      for (const entry of fs.readdirSync(vaultWorkspaceDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
        const p1 = path.join(vaultWorkspaceDir, entry.name);
        addPath(p1);
        try {
          for (const sub of fs.readdirSync(p1, { withFileTypes: true })) {
            if (sub.isDirectory() && !sub.name.startsWith('.')) {
              addPath(path.join(p1, sub.name));
            }
          }
        } catch {}
      }
    } catch {}
  }
  return byKey;
}

function quarantineDirPath(dshHome, quarantineRoot) {
  const base = quarantineRoot || path.join(path.dirname(dshHome), 'sidecar', 'quarantined-sessions');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = path.join(base, stamp);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

function moveToQuarantine(srcDir, qDir, reason) {
  const dest = path.join(qDir, `${path.basename(path.dirname(srcDir))}__${path.basename(srcDir)}__${crypto.randomBytes(3).toString('hex')}`);
  fs.renameSync(srcDir, dest);
  try {
    fs.appendFileSync(path.join(qDir, 'MANIFEST.log'), `${new Date().toISOString()} | ${reason} | ${srcDir} -> ${dest}\n`, { mode: 0o600 });
  } catch {}
  return dest;
}

/**
 * Pre-flight integrity check & lossless repair for `dsh_home/sessions/` and `storages/workspace.json`.
 * Guarantees `dsh-session-persistence-jsonl`'s `assertStoredIdentity()` and `WorkspaceRegistry`
 * will NEVER fail to activate on startup due to migrated sessions, double-prefixed folder names,
 * duplicate session IDs, or broken `workspace.json` invariants.
 */
export function repairSessionStoreIntegrity(dshHome, vaultWorkspaceDir, { quarantineRoot } = {}) {
  const canonicalVaultWs = vaultWorkspaceDir && fs.existsSync(vaultWorkspaceDir)
    ? fs.realpathSync(vaultWorkspaceDir)
    : vaultWorkspaceDir;
  const report = {
    repaired: false,
    headersRewritten: 0,
    dirsRelocated: 0,
    duplicatesQuarantined: 0,
    workspaceFixed: false,
    details: [],
  };

  const sessionsRoot = path.join(dshHome, 'sessions');
  const projectKeyToPath = buildVaultProjectKeyMap(dshHome, canonicalVaultWs);
  const idRemaps = new Map(); // oldFolderId -> canonical header.id
  let qDir = null;
  const ensureQDir = () => {
    if (!qDir) qDir = quarantineDirPath(dshHome, quarantineRoot);
    return qDir;
  };

  if (fs.existsSync(sessionsRoot)) {
    const scanned = [];
    let projEntries = [];
    try {
      projEntries = fs.readdirSync(sessionsRoot, { withFileTypes: true }).filter((d) => d.isDirectory());
    } catch {}

    for (const proj of projEntries) {
      const projPath = path.join(sessionsRoot, proj.name);
      let sessEntries = [];
      try {
        sessEntries = fs.readdirSync(projPath, { withFileTypes: true }).filter((d) => d.isDirectory());
      } catch {
        continue;
      }

      for (const sess of sessEntries) {
        const sessPath = path.join(projPath, sess.name);
        const logInfo = findHighestGenerationLog(sessPath);
        if (!logInfo) continue;

        const parsed = readSessionLogHeader(logInfo.filePath);
        if (!parsed) continue; // dsh already skips unreadable/corrupt headers via SessionPersistenceCorruptionError

        const st = fs.statSync(logInfo.filePath);
        scanned.push({
          projName: proj.name,
          sessName: sess.name,
          sessPath,
          logInfo,
          header: parsed.header,
          compression: parsed.compression,
          frame0End: parsed.frame0End,
          size: st.size,
          mtimeMs: st.mtimeMs,
        });
      }
    }

    // Step 1: Fix migrated headers where a session was placed inside a known vault project dir
    //         but frame-0 `header.cwd` still points to an old pre-migration path outside the vault.
    for (const item of scanned) {
      const actualProjTarget = projectKeyToPath.get(item.projName);
      const expectedProj = expectedProjectDirName(item.header.cwd);
      const isVaultProj = Boolean(actualProjTarget && canonicalVaultWs && actualProjTarget.startsWith(canonicalVaultWs));

      if (isVaultProj && expectedProj !== item.projName) {
        const oldCwd = item.header.cwd;
        const updatedHeader = { ...item.header, cwd: actualProjTarget };
        rewriteSessionLogHeader(item.logInfo.filePath, updatedHeader, item.compression, item.frame0End);
        item.header = updatedHeader;
        report.headersRewritten++;
        report.repaired = true;
        report.details.push(`rewrote header.cwd for ${item.header.id}: ${oldCwd} -> ${actualProjTarget}`);
      }
    }

    // Step 2: Detect duplicate `header.id`s across directories (dsh throws on duplicates!).
    //         Keep the best copy (preferring inside vault, then larger size, then newer mtime)
    //         and quarantine the rest losslessly.
    const byId = new Map();
    for (const item of scanned) {
      const list = byId.get(item.header.id) || [];
      list.push(item);
      byId.set(item.header.id, list);
    }

    const activeItems = [];
    for (const [id, items] of byId.entries()) {
      if (items.length === 1) {
        activeItems.push(items[0]);
        continue;
      }
      items.sort((a, b) => {
        const aInVault = canonicalVaultWs && typeof a.header.cwd === 'string' && a.header.cwd.startsWith(canonicalVaultWs) ? 1 : 0;
        const bInVault = canonicalVaultWs && typeof b.header.cwd === 'string' && b.header.cwd.startsWith(canonicalVaultWs) ? 1 : 0;
        if (aInVault !== bInVault) return bInVault - aInVault;
        const aExact = expectedProjectDirName(a.header.cwd) === a.projName && encodeSegment(a.header.id) === a.sessName ? 1 : 0;
        const bExact = expectedProjectDirName(b.header.cwd) === b.projName && encodeSegment(b.header.id) === b.sessName ? 1 : 0;
        if (aExact !== bExact) return bExact - aExact;
        if (a.size !== b.size) return b.size - a.size;
        return b.mtimeMs - a.mtimeMs;
      });
      activeItems.push(items[0]);
      for (const dup of items.slice(1)) {
        if (fs.existsSync(dup.sessPath)) {
          moveToQuarantine(dup.sessPath, ensureQDir(), `duplicate session id ${id}`);
          report.duplicatesQuarantined++;
          report.repaired = true;
          report.details.push(`quarantined duplicate session ${id} from ${dup.projName}/${dup.sessName}`);
        }
      }
    }

    // Step 3: Ensure every remaining session directory lives at its exact canonical path
    //         `sessions/<expectedProjectDirName(header.cwd)>/<encodeSegment(header.id)>`.
    for (const item of activeItems) {
      let expectedProj;
      let expectedSess;
      try {
        expectedProj = expectedProjectDirName(item.header.cwd);
        expectedSess = encodeSegment(item.header.id);
      } catch {
        continue;
      }

      if (item.sessName !== expectedSess) {
        idRemaps.set(item.sessName, item.header.id);
      }

      if (item.projName === expectedProj && item.sessName === expectedSess) {
        continue;
      }

      const targetProjDir = path.join(sessionsRoot, expectedProj);
      const targetSessDir = path.join(targetProjDir, expectedSess);
      fs.mkdirSync(targetProjDir, { recursive: true, mode: 0o700 });

      if (fs.existsSync(targetSessDir)) {
        // Collision with an unparsed/other directory at target — quarantine the misplaced one
        moveToQuarantine(item.sessPath, ensureQDir(), `path collision for ${item.header.id} -> ${expectedProj}/${expectedSess}`);
        report.duplicatesQuarantined++;
        report.repaired = true;
        report.details.push(`quarantined colliding session ${item.projName}/${item.sessName}`);
      } else {
        fs.renameSync(item.sessPath, targetSessDir);
        report.dirsRelocated++;
        report.repaired = true;
        report.details.push(`relocated ${item.projName}/${item.sessName} -> ${expectedProj}/${expectedSess}`);
      }
    }

    // Clean up empty leftover project directories
    try {
      for (const proj of fs.readdirSync(sessionsRoot, { withFileTypes: true })) {
        if (!proj.isDirectory()) continue;
        const p = path.join(sessionsRoot, proj.name);
        if (fs.readdirSync(p).length === 0) fs.rmdirSync(p);
      }
    } catch {}
  }

  // Step 4: Validate & sanitize `storages/workspace.json` against WorkspaceRegistry invariants
  const wsPath = path.join(dshHome, 'storages', 'workspace.json');
  const wsDoc = readValidWorkspaceJson(wsPath);
  if (wsDoc) {
    let changed = false;
    const table = wsDoc.tables.workspaces;
    const global = wsDoc.global || (wsDoc.global = {
      initialized: true,
      workspaceIds: [],
      archivedSessionIds: [],
      pinnedSessionIds: [],
    });

    // Ensure workspaceIds matches table keys exactly (no missing or orphan entries)
    const tableKeys = Object.keys(table);
    const seenWsIds = new Set();
    const cleanWsIds = [];
    for (const id of Array.isArray(global.workspaceIds) ? global.workspaceIds : []) {
      if (Object.hasOwn(table, id) && !seenWsIds.has(id)) {
        seenWsIds.add(id);
        cleanWsIds.push(id);
      } else {
        changed = true;
      }
    }
    for (const id of tableKeys) {
      if (!seenWsIds.has(id)) {
        seenWsIds.add(id);
        cleanWsIds.push(id);
        changed = true;
      }
    }
    global.workspaceIds = cleanWsIds;

    // Remap any renamed folder IDs + enforce unique sessionIds across all workspaces
    const claimedSessions = new Set();
    const seenPaths = new Set();
    for (const wsId of [...global.workspaceIds]) {
      const rec = table[wsId];
      if (!rec || typeof rec.path !== 'string') {
        delete table[wsId];
        global.workspaceIds = global.workspaceIds.filter((x) => x !== wsId);
        changed = true;
        continue;
      }
      if (seenPaths.has(rec.path)) {
        // Duplicate workspace path breaks WorkspaceRegistry.validateStoredState()
        const existingId = global.workspaceIds.find((id) => id !== wsId && table[id]?.path === rec.path);
        if (existingId && Array.isArray(rec.sessionIds)) {
          table[existingId].sessionIds = [...(table[existingId].sessionIds || []), ...rec.sessionIds];
        }
        delete table[wsId];
        global.workspaceIds = global.workspaceIds.filter((x) => x !== wsId);
        changed = true;
        continue;
      }
      seenPaths.add(rec.path);

      if (Array.isArray(rec.sessionIds)) {
        const deduped = [];
        for (const rawId of rec.sessionIds) {
          const mapped = idRemaps.get(rawId) || rawId;
          if (mapped !== rawId) changed = true;
          if (!claimedSessions.has(mapped)) {
            claimedSessions.add(mapped);
            deduped.push(mapped);
          } else {
            changed = true;
          }
        }
        rec.sessionIds = deduped;
      }
    }

    if (changed) {
      writeAtomicJson(wsPath, wsDoc);
      report.workspaceFixed = true;
      report.repaired = true;
      report.details.push('repaired workspace.json invariants / sessionIds');
    }
  }

  return report;
}

/**
 * Reconstruct `workspace.json` directly from real dsh sessions (`sessions/<proj>/<sess>/session.v*.jsonl(.zstd)`
 * or legacy flat `sessions/<proj>/*.jsonl`) if `workspace.json` and its backup are missing/corrupt.
 */
function reconstructFromSessionsDir(dshHome, vaultWorkspaceDir) {
  const sessionsRoot = path.join(dshHome, 'sessions');
  if (!fs.existsSync(sessionsRoot)) return null;

  let dirs;
  try {
    dirs = fs.readdirSync(sessionsRoot, { withFileTypes: true }).filter((d) => d.isDirectory());
  } catch {
    return null;
  }

  const byPath = new Map(); // cwd -> [{ id, mtime }]
  for (const d of dirs) {
    const fullDir = path.join(sessionsRoot, d.name);
    let entries;
    try {
      entries = fs.readdirSync(fullDir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (entry.isDirectory()) {
        // Real dsh v4 layout: sessions/<proj>/<sessId>/session.v4.jsonl.zstd
        const logInfo = findHighestGenerationLog(path.join(fullDir, entry.name));
        if (!logInfo) continue;
        const parsed = readSessionLogHeader(logInfo.filePath);
        const id = parsed?.header?.id || entry.name;
        const cwd = parsed?.header?.cwd || vaultWorkspaceDir || dshHome;
        const mtime = fs.statSync(logInfo.filePath).mtimeMs;
        const list = byPath.get(cwd) || [];
        list.push({ id, mtime });
        byPath.set(cwd, list);
      } else if (entry.name.endsWith('.jsonl')) {
        // Legacy flat layout fallback
        const f = path.join(fullDir, entry.name);
        const parsed = readSessionLogHeader(f);
        const id = parsed?.header?.id || entry.name.replace(/\.jsonl$/, '');
        const cwd = parsed?.header?.cwd || vaultWorkspaceDir || dshHome;
        const mtime = fs.statSync(f).mtimeMs;
        const list = byPath.get(cwd) || [];
        list.push({ id, mtime });
        byPath.set(cwd, list);
      }
    }
  }

  if (byPath.size === 0) return null;

  const workspaces = {};
  const workspaceIds = [];
  const nowIso = new Date().toISOString();
  for (const [wsPath, items] of byPath.entries()) {
    items.sort((a, b) => b.mtime - a.mtime);
    const seen = new Set();
    const sessionIds = [];
    for (const it of items) {
      if (!seen.has(it.id)) {
        seen.add(it.id);
        sessionIds.push(it.id);
      }
    }
    const wsId = crypto.randomUUID();
    workspaces[wsId] = {
      path: wsPath,
      title: path.basename(wsPath) || 'workspace',
      sessionIds,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    workspaceIds.push(wsId);
  }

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
  const bak = backupFilePath(dshHome);
  const legacyBak = path.join(storagesDir, 'workspace.json.bak');

  // Always run lossless session-store integrity pre-flight first!
  const integrity = repairSessionStoreIntegrity(dshHome, vaultWorkspaceDir);

  const current = readValidWorkspaceJson(target);
  const currentCounts = countWorkspacesAndSessions(current);

  if (current && (currentCounts.sessions > 0 || currentCounts.workspaces > 0)) {
    backupWorkspaceJsonIfHealthy(dshHome);
    return { recovered: false, source: 'healthy', integrity, ...currentCounts };
  }

  // Try sidecar backup, then legacy backup
  const backupDoc = readValidWorkspaceJson(bak) || readValidWorkspaceJson(legacyBak);
  const bakCounts = countWorkspacesAndSessions(backupDoc);
  if (backupDoc && (bakCounts.sessions > 0 || bakCounts.workspaces > 0)) {
    writeAtomicJson(target, backupDoc);
    backupWorkspaceJsonIfHealthy(dshHome);
    return { recovered: true, source: 'backup', integrity, ...bakCounts };
  }

  // Fallback: reconstruct from durable sessions on disk
  const rebuilt = reconstructFromSessionsDir(dshHome, vaultWorkspaceDir);
  if (rebuilt) {
    const counts = countWorkspacesAndSessions(rebuilt);
    writeAtomicJson(target, rebuilt);
    backupWorkspaceJsonIfHealthy(dshHome);
    return { recovered: true, source: 'sessions-jsonl', integrity, ...counts };
  }

  return { recovered: false, source: 'empty', integrity, workspaces: 0, sessions: 0 };
}
