import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function walkBounded(rootDir, maxDepth = 4, depth = 0, out = new Map()) {
  if (!fs.existsSync(rootDir) || depth > maxDepth) return out;
  let entries;
  try {
    entries = fs.readdirSync(rootDir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(rootDir, entry.name);
    try {
      const st = fs.lstatSync(full);
      out.set(full, { mtimeMs: st.mtimeMs, size: st.size, isDir: st.isDirectory() });
      if (entry.isDirectory() && !entry.isSymbolicLink()) {
        walkBounded(full, maxDepth, depth + 1, out);
      }
    } catch {
      // Ignore vanished temp files
    }
  }
  return out;
}

function scanTmpDeepSeek() {
  const out = new Map();
  const tmpDir = '/tmp';
  if (!fs.existsSync(tmpDir)) return out;
  let entries;
  try {
    entries = fs.readdirSync(tmpDir);
  } catch {
    return out;
  }
  for (const name of entries) {
    if (!/dsh|deepseek/i.test(name)) continue;
    const full = path.join(tmpDir, name);
    try {
      const st = fs.lstatSync(full);
      out.set(full, { mtimeMs: st.mtimeMs, size: st.size, isDir: st.isDirectory() });
    } catch {}
  }
  return out;
}

export function snapshotLeakSurfaces() {
  const home = os.homedir();
  const surfaces = [
    path.join(home, '.dsh'),
    path.join(home, 'Library', 'Application Support', '@deepseek-ai'),
    path.join(home, 'Library', 'Logs', '@deepseek-ai'),
    path.join(home, 'Library', 'Logs', 'DeepSeek Harness'),
    path.join(home, 'Library', 'Caches', '@deepseek-ai'),
  ];
  const map = new Map();
  for (const dir of surfaces) {
    walkBounded(dir, 4, 0, map);
  }
  for (const [k, v] of scanTmpDeepSeek()) {
    map.set(k, v);
  }
  return map;
}

export function diffLeakSurfaces(before, after) {
  const leaks = [];
  for (const [filePath, meta] of after.entries()) {
    const prev = before.get(filePath);
    if (!prev) {
      leaks.push({ kind: 'created', path: filePath, size: meta.size });
    } else if (!meta.isDir && (Math.abs(meta.mtimeMs - prev.mtimeMs) > 1 || meta.size !== prev.size)) {
      leaks.push({ kind: 'modified', path: filePath, size: meta.size });
    }
  }
  return leaks;
}
