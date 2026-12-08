#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolveDshInstallation } from '../../vault/src/dsh-paths.mjs';
import { snapshotLeakSurfaces, diffLeakSurfaces } from '../../vault/src/leak-audit.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const PATCH_PATH = path.join(REPO_ROOT, 'profiles', 'privacy-hardening.patch.yml');

/**
 * Any enabled top-level plugin matching these patterns MUST fail the privacy audit.
 */
export const BLOCKED_PLUGIN_PATTERNS = [
  /telemetry/i,
  /product-analytics/i,
  /\botel\b/i,
  /session-log-deepseek/i,
  /package-inventory-deepseek/i,
  /deepseek-account/i,
  /command-feedback/i,
  /message-feedback/i,
];

/**
 * Parse top-level YAML sequence items emitted by `dsh --dump-config`.
 * Only inspects top-level `- id:` / `name:` / `disabled:` fields (zero external YAML deps).
 */
export function parseTopLevelEntries(yamlText) {
  const entries = [];
  let current = null;

  for (const rawLine of yamlText.split(/\r?\n/)) {
    if (!rawLine.trim() || rawLine.trim().startsWith('#')) continue;

    if (rawLine.startsWith('- ')) {
      if (current) entries.push(current);
      current = { id: null, name: null, disabled: false, rawDisabled: null };
      const rest = rawLine.slice(2).trim();
      const m = rest.match(/^(\w+):\s*(.*)$/);
      if (m) applyField(current, m[1], m[2]);
    } else if (current && /^  (\w+):\s*(.*)$/.test(rawLine)) {
      const m = rawLine.match(/^  (\w+):\s*(.*)$/);
      if (m) applyField(current, m[1], m[2]);
    }
  }
  if (current) entries.push(current);
  return entries;
}

function unquote(val) {
  const s = val.trim();
  if ((s.startsWith("'") && s.endsWith("'")) || (s.startsWith('"') && s.endsWith('"'))) {
    return s.slice(1, -1);
  }
  return s;
}

function applyField(entry, key, val) {
  const v = unquote(val);
  if (key === 'id') entry.id = v;
  else if (key === 'name') entry.name = v;
  else if (key === 'disabled') {
    entry.rawDisabled = v;
    entry.disabled = v === 'true';
  }
}

export function runConfigAudit({ cliBin, patchPath = PATCH_PATH } = {}) {
  const detected = resolveDshInstallation();
  const bin = cliBin || process.env.DSH_CLI_BIN || detected.cliBin;
  if (!bin || !fs.existsSync(bin)) {
    throw new Error('Could not locate dsh CLI binary. Set DSH_CLI_BIN or install DeepSeek Harness.app.');
  }

  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-audit-home-'));
  const leakBefore = snapshotLeakSurfaces();

  try {
    const dumped = execFileSync(
      bin,
      ['--profile', 'web', '--patch', patchPath, '--dump-config'],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          DSH_HOME: tmpHome,
          DSH_TELEMETRY_MODE: 'DISABLED',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );

    const leakAfter = snapshotLeakSurfaces();
    const fsLeaks = diffLeakSurfaces(leakBefore, leakAfter);

    const entries = parseTopLevelEntries(dumped);
    const telemetryViolations = [];

    for (const e of entries) {
      if (e.disabled) continue;
      const haystack = `${e.id || ''} ${e.name || ''}`;
      for (const pat of BLOCKED_PLUGIN_PATTERNS) {
        if (pat.test(haystack)) {
          telemetryViolations.push({ id: e.id, name: e.name, pattern: pat.source, rawDisabled: e.rawDisabled });
          break;
        }
      }
    }

    const sessionControl = entries.find((e) => e.id === 'tool-session-control');
    const sessionControlOk = !sessionControl || !sessionControl.disabled;
    const vaultMcp = entries.find((e) => e.id === 'mcp-server-dsh-vault');
    const vaultMcpOk = Boolean(vaultMcp && !vaultMcp.disabled);

    return {
      ok: telemetryViolations.length === 0 && fsLeaks.length === 0 && sessionControlOk && vaultMcpOk,
      cliBin: bin,
      dshVersion: detected.version || 'unknown',
      totalTopLevelPlugins: entries.length,
      disabledPlugins: entries.filter((e) => e.disabled).length,
      telemetryViolations,
      fsLeaks,
      sessionControlEnabled: sessionControl ? !sessionControl.disabled : 'not-in-web-profile',
      vaultMcpMounted: vaultMcpOk,
    };
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = runConfigAudit();
    if (process.argv.includes('--json')) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`[upgrade-audit] dsh CLI: ${result.cliBin} (v${result.dshVersion})`);
      console.log(`[upgrade-audit] Composed top-level plugins: ${result.totalTopLevelPlugins} (${result.disabledPlugins} disabled)`);
      console.log(`[upgrade-audit] Telemetry/phone-home violations: ${result.telemetryViolations.length}`);
      for (const v of result.telemetryViolations) {
        console.error(`  FAIL: enabled plugin id=${v.id} name=${v.name} (matched /${v.pattern}/)`);
      }
      console.log(`[upgrade-audit] Filesystem leaks outside DSH_HOME: ${result.fsLeaks.length}`);
      for (const l of result.fsLeaks) {
        console.error(`  LEAK: [${l.kind}] ${l.path}`);
      }
      console.log(`[upgrade-audit] Verdict: ${result.ok ? 'PASS (0 telemetry, 0 FS leaks)' : 'FAIL'}`);
    }
    process.exit(result.ok ? 0 : 1);
  } catch (err) {
    console.error(`[upgrade-audit] Error: ${err.message}`);
    process.exit(2);
  }
}
