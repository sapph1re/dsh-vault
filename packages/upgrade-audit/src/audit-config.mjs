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
 * Plugins that MUST be hard-disabled (`disabled: true`).
 */
export const MUST_DISABLE_PATTERNS = [
  /session-log-deepseek/i,
  /package-inventory-deepseek/i,
  /desktop-product-telemetry/i,
  /product-telemetry-otel/i,
  /command-feedback/i,
  /message-feedback/i,
  /llm-deepseek-account/i,
  /remote-config/i,
];

/**
 * Plugins that must EITHER be `disabled: true` OR explicitly neutralized via config
 * (`session-telemetry-otel`: mode DISABLED, `product-analytics`: enabled false).
 * Note: `otel` and `deepseek-account` are Host-internal structural services required by
 * Desktop's startup welcome RPC and emit zero telemetry when exporters/analytics are disabled.
 */
export const CONFIG_NEUTRALIZED_RULES = {
  'session-telemetry-otel': (rawBlock) => /mode:\s*['"]?DISABLED['"]?/i.test(rawBlock),
  'product-analytics': (rawBlock) => /enabled:\s*false\b/i.test(rawBlock),
};

/**
 * Parse top-level YAML sequence items emitted by `dsh --dump-config`,
 * retaining the full raw YAML block for config inspection.
 */
export function parseTopLevelEntries(yamlText) {
  const entries = [];
  let current = null;

  for (const rawLine of yamlText.split(/\r?\n/)) {
    if (!rawLine.trim() || rawLine.trim().startsWith('#')) continue;

    if (rawLine.startsWith('- ')) {
      if (current) entries.push(current);
      current = { id: null, name: null, disabled: false, rawDisabled: null, rawBlock: rawLine };
      const rest = rawLine.slice(2).trim();
      const m = rest.match(/^(\w+):\s*(.*)$/);
      if (m) applyField(current, m[1], m[2]);
    } else if (current) {
      current.rawBlock += '\n' + rawLine;
      if (/^  (\w+):\s*(.*)$/.test(rawLine)) {
        const m = rawLine.match(/^  (\w+):\s*(.*)$/);
        if (m) applyField(current, m[1], m[2]);
      }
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

      if (e.id && CONFIG_NEUTRALIZED_RULES[e.id]) {
        if (!CONFIG_NEUTRALIZED_RULES[e.id](e.rawBlock)) {
          telemetryViolations.push({
            id: e.id,
            name: e.name,
            pattern: 'config-neutralization-missing',
            rawDisabled: e.rawDisabled,
          });
        }
        continue;
      }

      const haystack = `${e.id || ''} ${e.name || ''}`;
      for (const pat of MUST_DISABLE_PATTERNS) {
        if (pat.test(haystack)) {
          telemetryViolations.push({ id: e.id, name: e.name, pattern: pat.source, rawDisabled: e.rawDisabled });
          break;
        }
      }
    }

    const sessionControl = entries.find((e) => e.id === 'tool-session-control');
    const sessionControlOk = !sessionControl || !sessionControl.disabled;
    const mcpManager = entries.find((e) => e.id === 'mcp-manager');
    const standaloneMcp = entries.find((e) => e.id === 'mcp-server-dsh-vault');
    const vaultMcpOk = Boolean(
      (mcpManager && !mcpManager.disabled && /dsh_vault:/.test(mcpManager.rawBlock)) ||
      (standaloneMcp && !standaloneMcp.disabled)
    );

    // Verify all upstream host & client UI contracts required by `@dsh-vault/dsh-plugin`
    const requiredNativeContracts = [
      /@deepseek-ai\/dsh-host-webserver/,
      /@deepseek-ai\/dsh-api-session-controller/,
      /@deepseek-ai\/dsh-api-workspace-controller/,
      /@deepseek-ai\/dsh-tools/,
      /@deepseek-ai\/dsh-system-prompt/,
      /@deepseek-ai\/dsh-workspace/,
      /@deepseek-ai\/dsh-client-modules/,
      /@deepseek-ai\/dsh-client-ui-workspace/,
      /@deepseek-ai\/dsh-client-ui-conversation/,
    ];
    const missingNativeContracts = requiredNativeContracts
      .filter((pat) => !entries.some((e) => !e.disabled && pat.test(e.name || '')))
      .map((pat) => pat.source);
    const nativePluginContractsOk = missingNativeContracts.length === 0;

    return {
      ok: telemetryViolations.length === 0 && fsLeaks.length === 0 && sessionControlOk && vaultMcpOk && nativePluginContractsOk,
      cliBin: bin,
      dshVersion: detected.version || 'unknown',
      totalTopLevelPlugins: entries.length,
      disabledPlugins: entries.filter((e) => e.disabled).length,
      telemetryViolations,
      fsLeaks,
      sessionControlEnabled: sessionControl ? !sessionControl.disabled : 'not-in-web-profile',
      vaultMcpMounted: vaultMcpOk,
      nativePluginContractsOk,
      missingNativeContracts,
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
      console.log(`[upgrade-audit] Sidecar MCP (dsh_vault) mounted: ${result.vaultMcpMounted}`);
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
