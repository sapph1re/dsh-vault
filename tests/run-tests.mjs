#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

import { createSidecarServer } from '../packages/sidecar/src/index.mjs';
import {
  NavigatorLlmEvaluator,
  extractJsonObject,
  parseCredentialsYaml,
  resolveNavigatorConfig,
} from '../packages/sidecar/src/navigator-llm.mjs';
import { runConfigAudit, parseTopLevelEntries } from '../packages/upgrade-audit/src/audit-config.mjs';
import { resolveDshInstallation } from '../packages/vault/src/dsh-paths.mjs';
import { snapshotLeakSurfaces, diffLeakSurfaces } from '../packages/vault/src/leak-audit.mjs';
import { applyReversibleOverlay, stripOverlayFromPatch } from '../packages/vault/src/launcher.mjs';
import {
  recoverWorkspaceJsonIfNeeded,
  backupWorkspaceJsonIfHealthy,
  repairSessionStoreIntegrity,
  projectKey,
  readSessionLogHeader,
} from '../packages/vault/src/workspace-recovery.mjs';
import {
  createSparsebundle,
  mountSparsebundle,
  unmountSparsebundle,
  isMounted,
} from '../packages/vault/src/apfs.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const RGUARD_BIN = path.join(REPO_ROOT, 'bin', 'rguard');
const MENUBAR_BIN = path.join(REPO_ROOT, 'bin', 'dsh-vault-menubar');
const APP_BUNDLE = path.join(REPO_ROOT, 'dist', 'DSH Vault.app');

let passed = 0;
let skipped = 0;

async function test(name, fn) {
  try {
    const res = await fn();
    if (res === 'SKIP') {
      skipped++;
      console.log(`  SKIP  ${name}`);
    } else {
      passed++;
      console.log(`  PASS  ${name}`);
    }
  } catch (err) {
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err.stack || err.message}`);
    process.exitCode = 1;
  }
}

console.log('Running dsh-vault automated test suite...\n');

// 1. Sidecar: Wakeups + Driver↔Navigator + MCP JSON-RPC + Dashboard HTML
await test('sidecar: MCP initialize, tools/list, charter, loop-trigger, pre-action gate, swap_roles, wakeups', async () => {
  const tmpState = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-vault-sidecar-test-'));
  const sidecar = createSidecarServer({ port: 0, stateDir: tmpState });
  const port = await sidecar.start();
  const base = `http://127.0.0.1:${port}`;

  try {
    // Dashboard HTML loads
    const dashRes = await fetch(`${base}/`);
    assert.equal(dashRes.status, 200);
    const html = await dashRes.text();
    assert.ok(html.includes('Driver ↔ Nav'));

    const mcp = async (method, params = {}) => {
      const r = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      assert.equal(r.status, 200);
      return r.json();
    };

    const init = await mcp('initialize');
    assert.equal(init.result.serverInfo.name, 'dsh-vault-sidecar');

    const toolsList = await mcp('tools/list');
    assert.ok(toolsList.result.tools.length >= 8);

    // Create domain-agnostic Task Charter (non-coding web/API task!)
    const chCall = await mcp('tools/call', {
      name: 'charter_create',
      arguments: {
        title: 'Vendor API research & draft outreach',
        goal: 'Compare 3 vendor APIs and draft one outreach email without sending it automatically',
        acceptance_criteria: ['Compare pricing of 3 APIs', 'Verify auth flow from live docs'],
        constraints: ['Never send email without Pre-Action Gate approval'],
        driver_model: 'deepseek-v4-flash',
        navigator_model: 'glm-5-3',
        cadence_steps: 5,
      },
    });
    const charter = JSON.parse(chCall.result.content[0].text);
    assert.equal(charter.driverModel, 'deepseek-v4-flash');
    assert.equal(charter.navigatorModel, 'glm-5-3');

    // Simulate repeated URL loop on web browsing (domain-agnostic trigger!)
    let stepOut;
    for (let i = 0; i < 3; i++) {
      const r = await mcp('tools/call', {
        name: 'copilot_report_step',
        arguments: {
          charter_id: charter.id,
          tool: 'browser_open',
          target: 'https://vendor.example.com/pricing',
          summary: 'Reloaded pricing page, hit cookie wall again',
          status: 'ok',
        },
      });
      stepOut = JSON.parse(r.result.content[0].text);
    }
    assert.equal(stepOut.needsNavigatorReview, true);
    assert.ok(stepOut.triggers.some((t) => t.includes('repeated_target_loop')));

    // Pre-Action Gate for irreversible external side effect
    const gateCall = await mcp('tools/call', {
      name: 'copilot_pre_action_gate',
      arguments: {
        charter_id: charter.id,
        action: 'send_email',
        target: 'sales@vendor.example.com',
        payload_preview: 'Hi, requesting enterprise quote...',
      },
    });
    const gateRes = JSON.parse(gateCall.result.content[0].text);
    assert.equal(gateRes.gate.status, 'pending');

    // Navigator blocks and swaps roles symmetrically!
    const swapCall = await mcp('tools/call', {
      name: 'copilot_navigator_verdict',
      arguments: {
        charter_id: charter.id,
        gate_id: gateRes.gate.id,
        decision: 'swap_roles',
        note: 'Driver tried to send email before verifying auth docs; taking the wheel.',
      },
    });
    const swapRes = JSON.parse(swapCall.result.content[0].text);
    assert.equal(swapRes.currentDriver, 'glm-5-3');
    assert.equal(swapRes.currentNavigator, 'deepseek-v4-flash');

    // Durable wakeup timer fires
    const wkCall = await mcp('tools/call', {
      name: 'wakeup_schedule',
      arguments: {
        kind: 'timer',
        delay_seconds: 1,
        prompt: 'Check async API job status',
      },
    });
    const wk = JSON.parse(wkCall.result.content[0].text);
    assert.equal(wk.status, 'pending');
    await new Promise((r) => setTimeout(r, 1500));
    sidecar.wakeups.tick();
    const fired = sidecar.wakeups.list('fired');
    assert.ok(fired.some((x) => x.id === wk.id));
  } finally {
    await sidecar.stop();
    fs.rmSync(tmpState, { recursive: true, force: true });
  }
});

// 2. YAML parser unit check for upgrade-audit
await test('upgrade-audit: top-level YAML entry parser accurately flags enabled vs disabled telemetry', () => {
  const sample = [
    '- id: otel',
    "  name: '@deepseek-ai/dsh-otel'",
    '  disabled: true',
    '- id: desktop-product-telemetry',
    "  name: '@deepseek-ai/dsh-host-product-telemetry-otel'",
    '  disabled: false',
  ].join('\n');
  const entries = parseTopLevelEntries(sample);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].disabled, true);
  assert.equal(entries[1].disabled, false);
});

// 3. Live config audit against installed DeepSeek Harness.app (if present)
await test('upgrade-audit: live dsh --dump-config with privacy-hardening.patch.yml has 0 telemetry & 0 FS leaks', () => {
  const dsh = resolveDshInstallation();
  if (!dsh.cliBin) return 'SKIP';
  const result = runConfigAudit({ cliBin: dsh.cliBin });
  assert.equal(result.telemetryViolations.length, 0, `Telemetry violations: ${JSON.stringify(result.telemetryViolations)}`);
  assert.equal(result.fsLeaks.length, 0, `FS leaks: ${JSON.stringify(result.fsLeaks)}`);
  assert.equal(result.ok, true);
});

// 4. Native macOS rguard tests (RAM kill + Disk write kill + normal exit)
await test('rguard (macOS): kills runaway RAM child process and reports structured [RESOURCE_GUARD_KILLED]', () => {
  if (process.platform !== 'darwin' || !fs.existsSync(RGUARD_BIN)) return 'SKIP';
  const res = spawnSync(
    RGUARD_BIN,
    ['--max-mem-mb', '40', '--poll-ms', '100', '--', 'python3', '-c', 'import time; a = bytearray(90*1024*1024); time.sleep(5)'],
    { encoding: 'utf8', timeout: 10000 }
  );
  assert.equal(res.status, 137);
  assert.ok(res.stderr.includes('[RESOURCE_GUARD_KILLED]'));
  assert.ok(res.stderr.includes('memory_limit_exceeded'));
});

await test('rguard (macOS): kills runaway disk-writing process and reports disk_write_limit_exceeded', () => {
  if (process.platform !== 'darwin' || !fs.existsSync(RGUARD_BIN)) return 'SKIP';
  const tmpFile = path.join(os.tmpdir(), `rguard-disk-test-${process.pid}.bin`);
  try {
    const res = spawnSync(
      RGUARD_BIN,
      [
        '--max-mem-mb', '512',
        '--max-disk-write-mb', '10',
        '--poll-ms', '80',
        '--',
        'python3', '-c',
        `import time; f=open(${JSON.stringify(tmpFile)},'wb'); [ (f.write(b'x'*1048576), f.flush(), time.sleep(0.03)) for _ in range(35) ]; time.sleep(2)`,
      ],
      { encoding: 'utf8', timeout: 10000 }
    );
    assert.equal(res.status, 152, `Expected exit 152, got ${res.status}; stderr=${res.stderr}`);
    assert.ok(res.stderr.includes('disk_write_limit_exceeded'));
  } finally {
    fs.rmSync(tmpFile, { force: true });
  }
});

// 5. macOS Encrypted APFS Sparsebundle create -> mount -> write -> auto-unmount lifecycle!
await test('vault (macOS): APFS AES-256 sparsebundle create, private mount, Spotlight exclusion, and clean detach', async () => {
  if (process.platform !== 'darwin') return 'SKIP';
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-vault-apfs-test-'));
  const vaultBase = path.join(tmpDir, 'test-vault');
  const mountPoint = path.join(tmpDir, 'mnt');
  const passphrase = 'test-passphrase-never-used-in-prod-1234';

  try {
    const bundlePath = await createSparsebundle({
      vaultPath: vaultBase,
      passphrase,
      size: '50m',
      volumeName: 'dsh-test-vault',
    });
    assert.ok(fs.existsSync(bundlePath));

    const layout = await mountSparsebundle({ bundlePath, mountPoint, passphrase });
    assert.equal(isMounted(mountPoint), true);
    assert.ok(fs.existsSync(path.join(mountPoint, '.metadata_never_index')));
    assert.ok(fs.existsSync(layout.dshHome));
    assert.ok(fs.existsSync(layout.electronUserData));
    assert.ok(fs.existsSync(layout.tmp));

    // Write a secret file inside the mounted encrypted volume
    const secretFile = path.join(layout.workspace, 'secret.txt');
    fs.writeFileSync(secretFile, 'top-secret-agent-transcript');
    assert.equal(fs.readFileSync(secretFile, 'utf8'), 'top-secret-agent-transcript');

    // Clean unmount
    await unmountSparsebundle({ mountPoint });
    assert.equal(isMounted(mountPoint), false);
    assert.equal(fs.existsSync(secretFile), false);
  } finally {
    try { await unmountSparsebundle({ mountPoint, force: true }); } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// 6. Leak audit sanity check
await test('vault: leak-audit detects newly created file outside vault', () => {
  const before = snapshotLeakSurfaces();
  const fakeLeak = path.join('/tmp', `dsh-test-leak-${process.pid}.tmp`);
  try {
    fs.writeFileSync(fakeLeak, 'leak');
    const after = snapshotLeakSurfaces();
    const leaks = diffLeakSurfaces(before, after);
    assert.ok(leaks.some((l) => l.path === fakeLeak && l.kind === 'created'));
  } finally {
    fs.rmSync(fakeLeak, { force: true });
  }
});

// 7. Autonomous Navigator LLM auto-evaluation + DshLiveBridge directive delivery + webhook push
await test('sidecar: auto-invokes Navigator LLM on Pre-Action Gate, swaps roles, and delivers directives via MCP poll', async () => {
  const tmpState = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-vault-nav-test-'));
  let llmCalls = 0;
  const mockNavigatorFetch = async () => {
    llmCalls++;
    return {
      ok: true,
      json: async () => ({
        choices: [
          {
            message: {
              content: JSON.stringify({
                decision: 'swap_roles',
                note: 'Driver attempted to submit external web form with unverified pricing; Navigator taking over.',
                newPlan: 'Verify pricing table first, then re-open Pre-Action Gate.',
              }),
            },
          },
        ],
      }),
    };
  };

  const sidecar = createSidecarServer({
    port: 0,
    stateDir: tmpState,
    navigatorConfig: {
      configured: true,
      provider: 'mock-venice',
      baseUrl: 'http://127.0.0.1:9999/v1',
      apiKey: 'test-key',
      model: 'z-ai-glm-5-3',
    },
    navigatorFetch: mockNavigatorFetch,
  });
  const port = await sidecar.start();
  const base = `http://127.0.0.1:${port}`;

  try {
    const mcp = async (method, params = {}) => {
      const r = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      return r.json();
    };

    const ch = JSON.parse(
      (await mcp('tools/call', {
        name: 'charter_create',
        arguments: {
          goal: 'Submit vendor quote request only after verifying pricing',
          constraints: ['Verify pricing before form submission'],
          driver_model: 'deepseek-v4-flash',
          navigator_model: 'z-ai-glm-5-3',
        },
      })).result.content[0].text
    );

    const gateRes = JSON.parse(
      (await mcp('tools/call', {
        name: 'copilot_pre_action_gate',
        arguments: {
          charter_id: ch.id,
          action: 'submit_form',
          target: 'https://vendor.example.com/quote',
          payload_preview: 'seats=50, plan=enterprise',
        },
      })).result.content[0].text
    );

    assert.equal(llmCalls, 1);
    assert.equal(gateRes.navigatorVerdict.verdict.decision, 'swap_roles');
    assert.equal(gateRes.navigatorVerdict.currentDriver, 'z-ai-glm-5-3');
    assert.equal(gateRes.navigatorVerdict.currentNavigator, 'deepseek-v4-flash');

    // Driver polls durable bridge directives and receives the swap_roles notice!
    const polled = JSON.parse(
      (await mcp('tools/call', { name: 'copilot_poll_directives', arguments: {} })).result.content[0].text
    );
    assert.ok(polled.directives.length >= 1);
    assert.equal(polled.directives[0].kind, 'swap_roles');
  } finally {
    await sidecar.stop();
    fs.rmSync(tmpState, { recursive: true, force: true });
  }
});

// 8. End-to-end rguard -> Sidecar live telemetry push on real macOS RAM kill
await test('integration (macOS): rguard pushes live kill event straight into Sidecar dashboard & MCP rguard_status', async () => {
  if (process.platform !== 'darwin' || !fs.existsSync(RGUARD_BIN)) return 'SKIP';
  const tmpState = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-vault-rguard-sidecar-'));
  const sidecar = createSidecarServer({ port: 0, stateDir: tmpState });
  const port = await sidecar.start();
  const base = `http://127.0.0.1:${port}`;

  try {
    const res = spawnSync(
      RGUARD_BIN,
      [
        '--max-mem-mb', '40',
        '--poll-ms', '100',
        '--telemetry-url', `${base}/api/rguard/event`,
        '--',
        'python3', '-c', 'import time; a = bytearray(90*1024*1024); time.sleep(5)',
      ],
      { encoding: 'utf8', timeout: 10000 }
    );
    assert.equal(res.status, 137);

    const stateRes = await fetch(`${base}/api/state`);
    const state = await stateRes.json();
    assert.equal(state.rguard.kills.length, 1);
    assert.equal(state.rguard.kills[0].reason, 'memory_limit_exceeded');
  } finally {
    await sidecar.stop();
    fs.rmSync(tmpState, { recursive: true, force: true });
  }
});

// 9. Native macOS Menu Bar binary & DSH Vault.app GUI bundle verification
await test('macos-app (macOS): dsh-vault-menubar binary and native GUI dist/DSH Vault.app bundle built cleanly', () => {
  if (process.platform !== 'darwin') return 'SKIP';
  assert.ok(fs.existsSync(MENUBAR_BIN), 'dsh-vault-menubar binary missing');
  const ver = execFileSync(MENUBAR_BIN, ['--version'], { encoding: 'utf8' }).trim();
  assert.ok(ver.startsWith('dsh-vault-menubar'));
  assert.ok(fs.existsSync(path.join(APP_BUNDLE, 'Contents', 'Info.plist')));
  const guiBin = path.join(APP_BUNDLE, 'Contents', 'MacOS', 'DSH Vault');
  assert.ok(fs.existsSync(guiBin), 'DSH Vault native GUI binary missing');
  const guiVer = execFileSync(guiBin, ['--version'], { encoding: 'utf8' }).trim();
  assert.ok(guiVer.startsWith('DSH Vault GUI'));
});

// 10. Nested Sessions Tree: arbitrary depth spawn -> cross-session messaging -> child summary delivered to parent
await test('sidecar: nested session tree (root -> child -> grandchild), messaging, and parent summary delivery', async () => {
  const tmpState = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-vault-nested-test-'));
  const sidecar = createSidecarServer({ port: 0, stateDir: tmpState });
  const port = await sidecar.start();
  const base = `http://127.0.0.1:${port}`;

  try {
    const mcp = async (method, params = {}) => {
      const r = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      return r.json();
    };

    const root = JSON.parse(
      (await mcp('tools/call', {
        name: 'session_spawn_nested',
        arguments: { title: 'Master Orchestrator', goal: 'Coordinate research and implementation', role: 'orchestrator' },
      })).result.content[0].text
    );
    const child = JSON.parse(
      (await mcp('tools/call', {
        name: 'session_spawn_nested',
        arguments: { parent_id: root.id, title: 'API Research', goal: 'Analyze competitor APIs', model: 'z-ai-glm-5-3' },
      })).result.content[0].text
    );
    const grand = JSON.parse(
      (await mcp('tools/call', {
        name: 'session_spawn_nested',
        arguments: { parent_id: child.id, title: 'Pricing Parser', goal: 'Extract rate limits' },
      })).result.content[0].text
    );

    assert.equal(grand.depth, 2);
    assert.ok(grand.pathName.includes('master-orchestrator/api-research/pricing-parser'));

    // Cross-session message + child completion pushes concise summary to parent inbox
    await mcp('tools/call', {
      name: 'session_message',
      arguments: { from_session_id: root.id, to_session_id: child.id, message: 'Focus on rate limits first' },
    });
    await mcp('tools/call', {
      name: 'session_update_status',
      arguments: { session_id: child.id, status: 'done', summary: 'Found 3 APIs; Vendor B has best rate limits.' },
    });

    const treeState = JSON.parse(
      (await mcp('tools/call', { name: 'session_tree_list', arguments: {} })).result.content[0].text
    );
    assert.equal(treeState.flatCount, 3);
    assert.equal(treeState.tree[0].children[0].children[0].id, grand.id);

    const parentDirectives = JSON.parse(
      (await mcp('tools/call', { name: 'copilot_poll_directives', arguments: { session_id: root.id } })).result.content[0].text
    );
    assert.ok(parentDirectives.directives.some((d) => d.kind === 'nested_session_update' && d.message.includes('Vendor B')));
  } finally {
    await sidecar.stop();
    fs.rmSync(tmpState, { recursive: true, force: true });
  }
});

// 11. Crash-resilience: workspace.json recovery from .bak and from durable sessions/*.jsonl
await test('vault: recovers empty/corrupt workspace.json automatically from sessions/*.jsonl and .bak', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-vault-recovery-test-'));
  const dshHome = path.join(tmpRoot, 'dsh_home');
  const wsDir = path.join(tmpRoot, 'workspace');
  const projectDir = path.join(wsDir, 'my-secret-app');
  try {
    fs.mkdirSync(projectDir, { recursive: true });
    const encoded = `--${projectDir.replace(/^\//, '').replace(/[^a-zA-Z0-9]/g, '-')}--`;
    const sessDir = path.join(dshHome, 'sessions', encoded);
    fs.mkdirSync(sessDir, { recursive: true });
    fs.writeFileSync(path.join(sessDir, 'session-1111-2222.jsonl'), '{"type":"meta"}\n');

    // Simulate power-loss corrupt workspace.json
    fs.mkdirSync(path.join(dshHome, 'storages'), { recursive: true });
    fs.writeFileSync(path.join(dshHome, 'storages', 'workspace.json'), '{truncated');

    const res = recoverWorkspaceJsonIfNeeded(dshHome, wsDir);
    assert.equal(res.recovered, true);
    assert.equal(res.source, 'sessions-jsonl');
    assert.equal(res.workspaces, 1);
    assert.equal(res.sessions, 1);

    // Backup was created; now corrupt workspace.json again and verify backup restoration
    assert.equal(backupWorkspaceJsonIfHealthy(dshHome), true);
    fs.writeFileSync(path.join(dshHome, 'storages', 'workspace.json'), '');
    const res2 = recoverWorkspaceJsonIfNeeded(dshHome, wsDir);
    assert.equal(res2.recovered, true);
    assert.equal(res2.source, 'backup');
    assert.equal(res2.sessions, 1);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

// 12. Transparent PATH bash shim (intercepts dsh-bash-sandbox `bash -c` automatically without wrapping interactive zsh!)
await test('rguard (macOS): transparent bin/shims/bash intercepts `bash -c` RAM blowup automatically', () => {
  const shimsDir = path.join(REPO_ROOT, 'bin', 'shims');
  const bashShim = path.join(shimsDir, 'bash');
  if (process.platform !== 'darwin' || !fs.existsSync(bashShim)) return 'SKIP';
  const res = spawnSync(
    bashShim,
    ['-c', 'python3 -c "import time; a = bytearray(90*1024*1024); time.sleep(5)"'],
    {
      encoding: 'utf8',
      timeout: 10000,
      env: {
        ...process.env,
        PATH: `${shimsDir}:${process.env.PATH || ''}`,
        RGUARD_MAX_MEM_MB: '40',
        RGUARD_POLL_MS: '100',
      },
    }
  );
  assert.equal(res.status, 137, `Expected exit 137 from bash shim, got ${res.status}; stderr=${res.stderr}`);
  assert.ok(res.stderr.includes('[RESOURCE_GUARD_KILLED]'));
  assert.ok(res.stderr.includes('memory_limit_exceeded'));
});

// 13. Session store integrity repair: migrated Zstd headers, double-prefixed folder names, and duplicates!
await test('vault: repairs migrated Zstd sessions (mismatched cwd/id & duplicates) and passes real dsh boot', async () => {
  if (typeof zlib.zstdCompressSync !== 'function') return 'SKIP';
  const tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-vault-integrity-test-')));
  const dshHome = path.join(tmpRoot, 'dsh_home');
  const sidecarDir = path.join(tmpRoot, 'sidecar');
  const wsDir = path.join(tmpRoot, 'workspace');
  const secDir = path.join(wsDir, 'security');

  const makeZstdSession = (headerObj, extraEvent = { type: 'note', text: 'preserved-payload' }) => {
    const f0 = zlib.zstdCompressSync(Buffer.from(JSON.stringify(headerObj) + '\n', 'utf8'));
    const f1 = zlib.zstdCompressSync(Buffer.from(JSON.stringify(extraEvent) + '\n', 'utf8'));
    return Buffer.concat([f0, f1]);
  };

  try {
    fs.mkdirSync(secDir, { recursive: true });
    fs.mkdirSync(sidecarDir, { recursive: true });
    fs.mkdirSync(path.join(dshHome, 'storages'), { recursive: true });

    const vaultProjKey = projectKey(secDir);
    const id1 = 'session-7998d13e-850f-44e5-9fd0-fe30cfc08c6b';
    const id2 = 'session-0da94943-70a0-4044-8c45-03da3768e704';

    // Broken session 1: migrated into vault project folder with OLD cwd + double-prefixed dir name!
    const badDir1 = path.join(dshHome, 'sessions', vaultProjKey, `session-${id1}`);
    fs.mkdirSync(badDir1, { recursive: true });
    fs.writeFileSync(
      path.join(badDir1, 'session.v4.jsonl.zstd'),
      makeZstdSession({
        type: 'session',
        version: 4,
        id: id1,
        createdAt: 1796103142666,
        cwd: '/Users/old-host/Documents/workspace/work/security',
        isSeeded: false,
        delegationDepth: 0,
        agentPreset: 'standard',
      })
    );

    // Broken session 2: duplicate id2 in BOTH old project folder and vault project folder!
    const goodDir2 = path.join(dshHome, 'sessions', vaultProjKey, id2);
    fs.mkdirSync(goodDir2, { recursive: true });
    fs.writeFileSync(
      path.join(goodDir2, 'session.v4.jsonl.zstd'),
      makeZstdSession({
        type: 'session',
        version: 4,
        id: id2,
        createdAt: 1796103142999,
        cwd: secDir,
        isSeeded: false,
        delegationDepth: 0,
        agentPreset: 'standard',
      })
    );
    const dupDir2 = path.join(dshHome, 'sessions', '--Users-old-host-security--', id2);
    fs.mkdirSync(dupDir2, { recursive: true });
    fs.writeFileSync(
      path.join(dupDir2, 'session.v4.jsonl.zstd'),
      makeZstdSession({
        type: 'session',
        version: 4,
        id: id2,
        createdAt: 1796103142999,
        cwd: '/Users/old-host/security',
        isSeeded: false,
        delegationDepth: 0,
        agentPreset: 'standard',
      })
    );

    // workspace.json referencing the double-prefixed id1 + id2
    fs.writeFileSync(
      path.join(dshHome, 'storages', 'workspace.json'),
      JSON.stringify({
        unit: { name: 'workspace', version: 2 },
        global: {
          initialized: true,
          defaultWorkspaceId: 'ws-sec',
          workspaceIds: ['ws-sec'],
          archivedSessionIds: [],
          pinnedSessionIds: [],
        },
        tables: {
          workspaces: {
            'ws-sec': {
              path: secDir,
              title: 'security',
              sessionIds: [`session-${id1}`, id2],
              createdAt: '2026-12-10T07:40:37.828Z',
              updatedAt: '2026-12-10T08:05:00.000Z',
            },
          },
        },
      }, null, 2)
    );

    const report = repairSessionStoreIntegrity(dshHome, wsDir);
    assert.equal(report.repaired, true);
    assert.equal(report.headersRewritten, 1);
    assert.equal(report.dirsRelocated, 1);
    assert.equal(report.duplicatesQuarantined, 1);
    assert.equal(report.workspaceFixed, true);

    // Verify relocated session 1 has updated header.cwd AND intact frame 1 payload!
    const repairedPath1 = path.join(dshHome, 'sessions', vaultProjKey, id1, 'session.v4.jsonl.zstd');
    assert.ok(fs.existsSync(repairedPath1));
    const parsed1 = readSessionLogHeader(repairedPath1);
    assert.equal(parsed1.header.id, id1);
    assert.equal(parsed1.header.cwd, secDir);
    const rawRepaired = fs.readFileSync(repairedPath1);
    const frame1Text = zlib.zstdDecompressSync(rawRepaired.subarray(parsed1.frame0End)).toString('utf8');
    assert.ok(frame1Text.includes('preserved-payload'), 'Event frame 1 must survive lossless header rewrite!');

    // Verify duplicate was quarantined (NOT deleted)
    assert.ok(fs.existsSync(path.join(sidecarDir, 'quarantined-sessions')));

    // Verify workspace.json remapped `session-session-...` -> `session-...`
    const wsAfter = JSON.parse(fs.readFileSync(path.join(dshHome, 'storages', 'workspace.json'), 'utf8'));
    assert.deepEqual(wsAfter.tables.workspaces['ws-sec'].sessionIds, [id1, id2]);

    // If real DeepSeek Harness CLI is installed locally, verify `dsh --profile web` boots with 0 WorkspaceRegistry errors!
    const dsh = resolveDshInstallation();
    if (dsh.cliBin) {
      fs.mkdirSync(path.join(dshHome, 'profiles', 'web'), { recursive: true });
      fs.copyFileSync(
        path.join(REPO_ROOT, 'profiles', 'privacy-hardening.patch.yml'),
        path.join(dshHome, 'profiles', 'web', 'cordis.patch.yml')
      );
      const stderrChunks = [];
      const stdoutChunks = [];
      await new Promise((resolve) => {
        const proc = spawn(dsh.cliBin, ['--profile', 'web', '--port', '0', '--no-open'], {
          env: { ...process.env, DSH_HOME: dshHome },
        });
        proc.stdout.on('data', (d) => {
          stdoutChunks.push(d.toString());
          if (stdoutChunks.join('').includes('dsh web:')) {
            setTimeout(() => proc.kill('SIGTERM'), 500);
          }
        });
        proc.stderr.on('data', (d) => stderrChunks.push(d.toString()));
        const timer = setTimeout(() => proc.kill('SIGKILL'), 8000);
        proc.on('exit', () => { clearTimeout(timer); resolve(); });
      });
      const errOut = stderrChunks.join('');
      assert.ok(stdoutChunks.join('').includes('dsh web:'), `Expected dsh web boot; stderr=${errOut}`);
      assert.ok(!errOut.includes('workspace (@deepseek-ai/dsh-workspace)'), `WorkspaceRegistry must activate cleanly! stderr=${errOut}`);
      assert.ok(!errOut.includes('did not activate'), `Expected 0 failed plugin activations; stderr=${errOut}`);
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

// 14. Security: DSH_VAULT_PASSPHRASE is scrubbed from child process environments
await test('security: launcher & CLI scrub DSH_VAULT_PASSPHRASE before spawning children', () => {
  const cliSrc = fs.readFileSync(path.join(REPO_ROOT, 'packages', 'vault', 'bin', 'dsh-vault.mjs'), 'utf8');
  const launcherSrc = fs.readFileSync(path.join(REPO_ROOT, 'packages', 'vault', 'src', 'launcher.mjs'), 'utf8');
  assert.ok(cliSrc.includes('delete process.env.DSH_VAULT_PASSPHRASE'));
  assert.ok(launcherSrc.includes('delete sanitizedBaseEnv.DSH_VAULT_PASSPHRASE'));
  assert.ok(!launcherSrc.includes('env: {\n        ...process.env,'));
});

// 15. Whole-tree RAM watchdog (macOS): recursive culprit isolation kills runaway grandchild while parent survives + pushes live telemetry & directive to sidecar
await test('watchdog (macOS): recursive culprit isolation kills runaway child, keeps root alive, and updates MCP rguard_status', async () => {
  const watchdogBin = path.join(REPO_ROOT, 'bin', 'rguard-watchdog');
  if (process.platform !== 'darwin' || !fs.existsSync(watchdogBin)) return 'SKIP';

  const tmpState = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-vault-wd-test-'));
  const sidecar = createSidecarServer({ port: 0, stateDir: tmpState });
  const port = await sidecar.start();
  const base = `http://127.0.0.1:${port}`;

  // Root process spawns a runaway child that allocates 110 MB, then waits and prints child's exit code
  const rootProc = spawn('python3', [
    '-u', '-c',
    `import subprocess, sys, time
c = subprocess.Popen([sys.executable, "-c", "import time; b = bytearray(115*1024*1024); time.sleep(15)"])
print(f"CHILD:{c.pid}", flush=True)
rc = c.wait()
print(f"CHILD_EXITED:{rc}", flush=True)
time.sleep(5)
`,
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  let rootOut = '';
  let childExitedCode = null;
  rootProc.stdout.on('data', (d) => {
    rootOut += d.toString();
    const m = /CHILD_EXITED:(-?\d+)/.exec(rootOut);
    if (m) childExitedCode = Number(m[1]);
  });

  const wdProc = spawn(watchdogBin, [
    '--root-pid', String(rootProc.pid),
    '--warn-mb', '35',
    '--term-mb', '65',
    '--kill-mb', '250',
    '--interval-ms', '150',
    '--term-grace-s', '1',
    '--child-share', '0.55',
    '--telemetry-url', base,
    '--no-notify',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });

  try {
    const deadline = Date.now() + 8000;
    while (childExitedCode === null && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.ok(childExitedCode !== null && childExitedCode !== 0, `Expected watchdog to kill runaway child; rootOut=${rootOut}`);
    assert.equal(rootProc.exitCode, null, 'Root host process must survive culprit isolation!');

    // Wait briefly for async telemetry POST to land in sidecar
    await new Promise((r) => setTimeout(r, 350));
    const mcp = async (name, args = {}) => {
      const r = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      });
      return JSON.parse((await r.json()).result.content[0].text);
    };
    const status = await mcp('rguard_status');
    assert.ok(status.watchdog, 'Expected live watchdog snapshot in rguard_status');
    assert.equal(status.watchdog.root_pid, rootProc.pid);
    assert.ok(status.kills.some((k) => k.source === 'watchdog'), `Expected watchdog kill in rguard_status; got ${JSON.stringify(status.kills)}`);

    const dirs = await mcp('copilot_poll_directives', { session_id: 'default' });
    assert.ok(dirs.directives.some((d) => d.kind === 'resource_guard_kill'), 'Expected watchdog kill directive queued for agent');
  } finally {
    try { wdProc.kill('SIGTERM'); } catch {}
    try { rootProc.kill('SIGKILL'); } catch {}
    await sidecar.stop();
    fs.rmSync(tmpState, { recursive: true, force: true });
  }
});

// 15b. Whole-tree RAM watchdog (macOS): split-memory parallel children (neither >= 55% childShare) MUST kill heaviest child, NEVER root host!
await test('watchdog (macOS): parallel split-RAM children (<55% each) kills heaviest child and keeps root host alive', async () => {
  const watchdogBin = path.join(REPO_ROOT, 'bin', 'rguard-watchdog');
  if (process.platform !== 'darwin' || !fs.existsSync(watchdogBin)) return 'SKIP';

  const rootProc = spawn('python3', [
    '-u', '-c',
    `import subprocess, sys, time
c1 = subprocess.Popen([sys.executable, "-c", "import time; b = bytearray(75*1024*1024); time.sleep(15)"])
c2 = subprocess.Popen([sys.executable, "-c", "import time; b = bytearray(90*1024*1024); time.sleep(15)"])
print(f"CHILDREN:{c1.pid},{c2.pid}", flush=True)
while c1.poll() is None and c2.poll() is None:
    time.sleep(0.1)
print(f"POLL:{c1.poll()},{c2.poll()}", flush=True)
time.sleep(1.5)
print(f"ROOT_SURVIVED:{c1.poll()},{c2.poll()}", flush=True)
for c in (c1, c2):
    if c.poll() is None: c.kill()
`,
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  let rootOut = '';
  rootProc.stdout.on('data', (d) => { rootOut += d.toString(); });

  const wdProc = spawn(watchdogBin, [
    '--root-pid', String(rootProc.pid),
    '--warn-mb', '80',
    '--term-mb', '125',
    '--kill-mb', '350',
    '--interval-ms', '150',
    '--term-grace-s', '1',
    '--child-share', '0.60',
    '--no-notify',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });

  try {
    const deadline = Date.now() + 8000;
    while (!rootOut.includes('ROOT_SURVIVED:') && rootProc.exitCode === null && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.ok(rootOut.includes('ROOT_SURVIVED:'), `Root host must survive split-RAM children (never killed!); rootOut=${rootOut}`);
    // Heavier child (c2, 90 MB) must be killed while lighter child (c1, 75 MB) survives!
    const m = /POLL:([^,]+),([^\s]+)/.exec(rootOut);
    assert.ok(m, `Expected POLL line; rootOut=${rootOut}`);
    assert.equal(m[1], 'None', `Lighter child c1 should survive once heavier c2 is killed; rootOut=${rootOut}`);
    assert.notEqual(m[2], 'None', `Heavier child c2 must be killed; rootOut=${rootOut}`);
  } finally {
    try { wdProc.kill('SIGTERM'); } catch {}
    try { rootProc.kill('SIGKILL'); } catch {}
  }
});

// 16. ram-allow (macOS): carves heavy command out of main tree & bash shim, and still enforces its own ceiling!
await test('watchdog + ram-allow (macOS): carves allowed job out of default limit and enforces per-unit limit', async () => {
  const watchdogBin = path.join(REPO_ROOT, 'bin', 'rguard-watchdog');
  const ramAllowBin = path.join(REPO_ROOT, 'bin', 'ram-allow');
  const bashShim = path.join(REPO_ROOT, 'bin', 'shims', 'bash');
  if (process.platform !== 'darwin' || !fs.existsSync(watchdogBin) || !fs.existsSync(ramAllowBin)) return 'SKIP';

  const tmpState = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-vault-allow-test-'));
  const allowDir = path.join(tmpState, 'ram-allow');
  fs.mkdirSync(allowDir, { recursive: true });
  const sidecar = createSidecarServer({ port: 0, stateDir: tmpState });
  const port = await sidecar.start();
  const base = `http://127.0.0.1:${port}`;

  // Test A: bash shim (40 MB limit) + watchdog (55 MB main limit) must NOT kill a 90 MB job wrapped in `ram-allow 0.25` (256 MB)!
  const rootA = spawn(bashShim, [
    '-c',
    `"${ramAllowBin}" 0.25 --note "legit heavy job" -- python3 -c "import time; b = bytearray(90*1024*1024); time.sleep(1.5); print('ALLOWED_OK')"`,
  ], {
    env: {
      ...process.env,
      RGUARD_MAX_MEM_MB: '40',
      RGUARD_POLL_MS: '100',
      RGUARD_ALLOW_DIR: allowDir,
      RGUARD_ALLOW_MAX_GB: '4',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let outA = '';
  let errA = '';
  rootA.stdout.on('data', (d) => { outA += d.toString(); });
  rootA.stderr.on('data', (d) => { errA += d.toString(); });

  const wdA = spawn(watchdogBin, [
    '--root-pid', String(rootA.pid),
    '--warn-mb', '35',
    '--term-mb', '55',
    '--kill-mb', '200',
    '--interval-ms', '150',
    '--allow-dir', allowDir,
    '--allow-max-gb', '4',
    '--telemetry-url', base,
    '--no-notify',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });

  let sawAllowedUnit = false;
  try {
    const codeA = await new Promise((resolve) => {
      const poll = setInterval(async () => {
        try {
          const st = await (await fetch(`${base}/api/state`)).json();
          if (st.rguard?.watchdog?.allowed_units?.some((u) => u.note === 'legit heavy job')) {
            sawAllowedUnit = true;
          }
        } catch {}
      }, 150);
      rootA.on('exit', (code) => { clearInterval(poll); resolve(code); });
    });
    assert.equal(codeA, 0, `Expected allowed 90MB job to exit 0; code=${codeA}, err=${errA}`);
    assert.ok(outA.includes('ALLOWED_OK'), `Expected ALLOWED_OK in stdout; got ${outA}`);
    assert.ok(sawAllowedUnit, 'Expected watchdog telemetry to report active ram-allow unit');
  } finally {
    try { wdA.kill('SIGTERM'); } catch {}
    try { rootA.kill('SIGKILL'); } catch {}
  }

  // Test B: `ram-allow 0.05` (~51 MB) job that allocates 105 MB MUST be killed by watchdog!
  const rootB = spawn('python3', [
    '-u', '-c',
    `import subprocess, sys
c = subprocess.Popen(["${ramAllowBin}", "0.05", "--note", "over-allow", "--", sys.executable, "-c", "import time; b = bytearray(105*1024*1024); time.sleep(15)"])
print("RC:", c.wait(), flush=True)
`,
  ], {
    env: { ...process.env, RGUARD_ALLOW_DIR: allowDir, RGUARD_ALLOW_MAX_GB: '4' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let outB = '';
  rootB.stdout.on('data', (d) => { outB += d.toString(); });

  const wdB = spawn(watchdogBin, [
    '--root-pid', String(rootB.pid),
    '--warn-mb', '500',
    '--term-mb', '1000',
    '--kill-mb', '1500',
    '--interval-ms', '150',
    '--term-grace-s', '1',
    '--allow-dir', allowDir,
    '--allow-max-gb', '4',
    '--telemetry-url', base,
    '--no-notify',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });

  try {
    const codeB = await new Promise((resolve) => {
      const t = setTimeout(() => resolve('timeout'), 8000);
      rootB.on('exit', (c) => { clearTimeout(t); resolve(c); });
    });
    assert.equal(codeB, 0, `Root B should finish after allowed child is killed; outB=${outB}`);
    const m = /RC:\s*(-?\d+)/.exec(outB);
    assert.ok(m && Number(m[1]) !== 0, `Expected over-limit ram-allow child to be killed; outB=${outB}`);
  } finally {
    try { wdB.kill('SIGTERM'); } catch {}
    try { rootB.kill('SIGKILL'); } catch {}
    await sidecar.stop();
    fs.rmSync(tmpState, { recursive: true, force: true });
  }
});

// 17. Standard (~/.dsh) plain mode: reversible overlay preserves user cordis.patch.yml byte-for-byte & keeps in-session edits
await test('plain mode: applyReversibleOverlay appends MCP/privacy overlay and cleanly restores user config on exit', () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-vault-plain-test-'));
  const desktopDir = path.join(tmpHome, 'profiles', 'desktop');
  const patchPath = path.join(desktopDir, 'cordis.patch.yml');
  const originalYaml = '# User custom config\n- id: agent-default-model\n  config:\n    provider: venice\n    model: glm-5-3-flash-uncensored\n';
  try {
    fs.mkdirSync(desktopDir, { recursive: true });
    fs.writeFileSync(patchPath, originalYaml, 'utf8');

    const restore = applyReversibleOverlay(tmpHome, { sidecarUrl: 'http://127.0.0.1:43118' });
    const withOverlay = fs.readFileSync(patchPath, 'utf8');
    assert.ok(withOverlay.startsWith(originalYaml.trimEnd()));
    assert.ok(withOverlay.includes('dsh_vault'));
    assert.ok(withOverlay.includes('tool-session-control'));

    restore();
    const restoredYaml = fs.readFileSync(patchPath, 'utf8');
    assert.equal(restoredYaml, originalYaml, 'Restored cordis.patch.yml must match user original exactly');

    // Second check: calling stripOverlayFromPatch on an untouched file is a safe no-op
    assert.equal(stripOverlayFromPatch(patchPath), false);
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

// 18. Per-session isolation + Sidecar auth & CSRF/cross-origin protection + per-charter Navigator model override
await test('sidecar: strict per-session isolation, bearer auth, CSRF rejection, and per-charter Navigator model', async () => {
  const tmpState = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-vault-persess-test-'));
  const seenModels = [];
  const mockFetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    seenModels.push(body.model);
    return {
      ok: true,
      json: async () => ({ choices: [{ message: { content: JSON.stringify({ decision: 'approve_continue', note: '' }) } }] }),
    };
  };
  const token = 'test-bearer-secret-999';
  const sidecar = createSidecarServer({
    port: 0,
    stateDir: tmpState,
    authToken: token,
    navigatorConfig: { configured: true, provider: 'venice', baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'k', model: 'default-nav' },
    navigatorFetch: mockFetch,
  });
  const port = await sidecar.start();
  const base = `http://127.0.0.1:${port}`;

  try {
    // Unauthenticated /api/state must be rejected (401)
    const rUnauth = await fetch(`${base}/api/state?sessionId=sA`);
    assert.equal(rUnauth.status, 401);

    // Cross-site request must be rejected (403)
    const rCsrf = await fetch(`${base}/api/state?sessionId=sA`, {
      headers: { authorization: `Bearer ${token}`, origin: 'https://evil.example.com' },
    });
    assert.equal(rCsrf.status, 403);

    // text/plain POST must be rejected (415)
    const rCt = await fetch(`${base}/api/copilot/charter`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'text/plain' },
      body: '{"goal":"x"}',
    });
    assert.equal(rCt.status, 415);

    const authHeaders = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };

    // Create Charter ONLY on session A with custom navigator model
    const rCh = await fetch(`${base}/api/copilot/charter`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        sessionId: 'session-A',
        goal: 'Goal A',
        driverModel: 'venice/glm-5-3-flash-uncensored',
        navigatorModel: 'venice/deepseek-v4-1-flash-1017-uncensored',
      }),
    });
    assert.equal(rCh.status, 200);

    // Session A sees Goal A; Session B sees null (strict isolation!)
    const stA = await (await fetch(`${base}/api/state?sessionId=session-A`, { headers: { authorization: `Bearer ${token}` } })).json();
    const stB = await (await fetch(`${base}/api/state?sessionId=session-B`, { headers: { authorization: `Bearer ${token}` } })).json();
    assert.equal(stA.copilot.activeCharter?.goal, 'Goal A');
    assert.equal(stB.copilot.activeCharter, null);

    // Navigator review on session A must use session A's stripped navigatorModel (not global default-nav!)
    const rRev = await fetch(`${base}/api/copilot/review`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ sessionId: 'session-A' }),
    });
    assert.equal(rRev.status, 200);
    assert.equal(seenModels[0], 'deepseek-v4-1-flash-1017-uncensored');
  } finally {
    await sidecar.stop();
    fs.rmSync(tmpState, { recursive: true, force: true });
  }
});

// 19. Native DSH plugin end-to-end boot: loads into __DSH_BOOT__, fail-closed auth, and proxies live state & models
await test('dsh-plugin: boots cleanly inside real dsh web host with client bundle & /dsh-vault-api/*', async () => {
  const dsh = resolveDshInstallation();
  if (!dsh.cliBin) return 'SKIP';

  const tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-plugin-e2e-')));
  const dshHome = path.join(tmpRoot, 'dsh_home');
  const stateDir = path.join(tmpRoot, 'sidecar');
  const profileDir = path.join(dshHome, 'profiles', 'web');
  const token = 'e2e-sidecar-token-777';
  const sidecar = createSidecarServer({ port: 0, stateDir, authToken: token });
  const sidecarPort = await sidecar.start();

  try {
    fs.mkdirSync(path.join(profileDir, 'node_modules', '@dsh-vault'), { recursive: true });
    fs.symlinkSync(
      path.join(REPO_ROOT, 'packages', 'dsh-plugin'),
      path.join(profileDir, 'node_modules', '@dsh-vault', 'dsh-plugin'),
      'dir'
    );
    fs.writeFileSync(path.join(profileDir, 'package.json'), JSON.stringify({
      name: 'dsh-profile-web',
      private: true,
      dependencies: {},
      dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'] } },
    }, null, 2));
    fs.writeFileSync(path.join(profileDir, 'cordis.yml'), '[]\n');
    const basePatch = fs.readFileSync(path.join(REPO_ROOT, 'profiles', 'privacy-hardening.patch.yml'), 'utf8');
    fs.writeFileSync(
      path.join(profileDir, 'cordis.patch.yml'),
      `${basePatch}\n- insert:\n    - id: dsh-vault-plugin\n      name: '@dsh-vault/dsh-plugin'\n      config: {}\n`
    );

    await new Promise((resolve, reject) => {
      const proc = spawn(dsh.cliBin, ['--profile', 'web', '--port', '0', '--no-open'], {
        env: {
          ...process.env,
          DSH_HOME: dshHome,
          DSH_VAULT_SIDECAR_URL: `http://127.0.0.1:${sidecarPort}`,
          DSH_VAULT_SIDECAR_TOKEN: token,
        },
      });
      let out = '';
      let err = '';
      let done = false;
      const timer = setTimeout(() => {
        if (!done) {
          proc.kill('SIGKILL');
          reject(new Error(`dsh web timed out; err=${err}`));
        }
      }, 10000);
      proc.stderr.on('data', (d) => { err += d.toString(); });
      proc.stdout.on('data', async (d) => {
        out += d.toString();
        const m = /dsh web:\s+(http:\/\/127\.0\.0\.1:\d+\/\?token=[^\s]+)/.exec(out);
        if (m && !done) {
          done = true;
          try {
            const origin = new URL(m[1]).origin;
            // Fail-closed without auth cookie
            const rNoAuth = await fetch(`${origin}/dsh-vault-api/state?sessionId=s1`);
            assert.equal(rNoAuth.status, 401);

            // Authenticate via token redirect -> cookie
            const rAuth = await fetch(m[1], { redirect: 'manual' });
            const cookie = (rAuth.headers.get('set-cookie') || '').split(';')[0];
            const html = await (await fetch(`${origin}/`, { headers: { cookie } })).text();
            assert.ok(html.includes('@dsh-vault/dsh-plugin'), 'Expected @dsh-vault/dsh-plugin in __DSH_BOOT__ HTML');

            const stRes = await fetch(`${origin}/dsh-vault-api/state?sessionId=s1`, { headers: { cookie } });
            assert.equal(stRes.status, 200);
            const st = await stRes.json();
            assert.equal(st.sidecarOnline, true);
            assert.equal(st.sessionId, 's1');
            assert.ok(!err.includes('did not activate'), `Unexpected activation warnings: ${err}`);
            clearTimeout(timer);
            proc.kill('SIGTERM');
            resolve();
          } catch (e) {
            clearTimeout(timer);
            proc.kill('SIGKILL');
            reject(e);
          }
        }
      });
    });
  } finally {
    await sidecar.stop();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

// 20. Sidecar v2: /api/rguard, /api/copilot/step auto-review + error cooldown, /api/copilot/pre-action-gate pendingGate, wakeup aliases, strict Content-Type
await test('sidecar v2: /api/rguard, auto-step review & cooldown, pre-action-gate pendingGate, wakeup aliases, strict Content-Type', async () => {
  const tmpState = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-vault-v2-sidecar-'));
  let failNextNavigator = false;
  let capturedUserPayload = null;
  const mockFetch = async (_url, init) => {
    if (failNextNavigator) throw new Error('Simulated 429 rate limit');
    const body = JSON.parse(init.body);
    capturedUserPayload = JSON.parse(body.messages[1].content);
    return {
      ok: true,
      json: async () => ({
        choices: [{ message: { content: JSON.stringify({ decision: 'steer', note: 'Watch that edge case' }) } }],
      }),
    };
  };
  const sidecar = createSidecarServer({
    port: 0,
    stateDir: tmpState,
    navigatorConfig: { configured: true, provider: 'venice', baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'k', model: 'nav-m' },
    navigatorFetch: mockFetch,
  });
  const port = await sidecar.start();
  const base = `http://127.0.0.1:${port}`;
  const jsonHdr = { 'content-type': 'application/json' };

  try {
    // Missing Content-Type on JSON POST must return 415 (blocks empty-Blob CSRF!)
    const rNoCt = await fetch(`${base}/api/copilot/charter`, { method: 'POST', body: '{"goal":"x"}' });
    assert.equal(rNoCt.status, 415);

    // Lightweight /api/rguard endpoint returns watchdog summary
    await fetch(`${base}/api/rguard/watchdog`, {
      method: 'POST',
      headers: jsonHdr,
      body: JSON.stringify({ tree_mem_mb: 1024, thresholds: { warn_mb: 2048, term_mb: 4096, kill_mb: 6144 }, pressure_label: 'normal', tier: 'ok' }),
    });
    const rg = await (await fetch(`${base}/api/rguard`)).json();
    assert.equal(rg.summary.totalMb, 1024);
    assert.equal(rg.summary.killMb, 6144);

    // Wakeup alias normalization: process_exit -> job_pid, file_exists -> file_change + filePath -> watchPath
    const wPid = await (await fetch(`${base}/api/wakeups/schedule`, {
      method: 'POST',
      headers: jsonHdr,
      body: JSON.stringify({ sessionId: 's-v2', kind: 'process_exit', pid: process.pid, prompt: 'Wait PID' }),
    })).json();
    assert.equal(wPid.kind, 'job_pid');
    const wFile = await (await fetch(`${base}/api/wakeups/schedule`, {
      method: 'POST',
      headers: jsonHdr,
      body: JSON.stringify({ sessionId: 's-v2', kind: 'file_exists', filePath: '/tmp/nonexistent-v2.flag', prompt: 'Wait file' }),
    })).json();
    assert.equal(wFile.kind, 'file_change');
    assert.equal(wFile.watchPath, '/tmp/nonexistent-v2.flag');

    // Create charter with NaN cadence fallback + verify criterion preservation on refine
    const ch = await (await fetch(`${base}/api/copilot/charter`, {
      method: 'POST',
      headers: jsonHdr,
      body: JSON.stringify({
        sessionId: 's-v2',
        goal: 'Initial goal',
        acceptanceCriteria: ['Tests pass', 'Zero leaks'],
        cadenceSteps: 'not-a-number',
      }),
    })).json();
    assert.equal(ch.cadenceSteps, 12, 'NaN cadenceSteps must fall back safely to default 12');

    await fetch(`${base}/api/copilot/criterion`, {
      method: 'POST',
      headers: jsonHdr,
      body: JSON.stringify({ sessionId: 's-v2', charterId: ch.id, criterionId: 'ac-1', verified: true, evidence: 'ran tests' }),
    });
    const refined = await (await fetch(`${base}/api/copilot/models`, {
      method: 'POST',
      headers: jsonHdr,
      body: JSON.stringify({ sessionId: 's-v2', goal: 'Refined goal', acceptanceCriteria: ['Tests pass', 'Docs updated'], cadenceSteps: 2 }),
    })).json();
    assert.equal(refined.charter.acceptanceCriteria[0].verified, true, 'Unchanged criterion must preserve verified=true');
    assert.equal(refined.charter.acceptanceCriteria[1].verified, false);

    // Pre-Action Gate MUST pass `pendingIrreversibleActionGate` to Navigator LLM
    const g1 = await (await fetch(`${base}/api/copilot/pre-action-gate`, {
      method: 'POST',
      headers: jsonHdr,
      body: JSON.stringify({ sessionId: 's-v2', action: 'send_email', target: 'ops@example.com', payloadPreview: 'Deploy now' }),
    })).json();
    assert.ok(capturedUserPayload?.pendingIrreversibleActionGate, 'Navigator must receive pendingIrreversibleActionGate');
    assert.equal(capturedUserPayload.pendingIrreversibleActionGate.action, 'send_email');
    assert.equal(g1.autoVerdict?.decision, 'steer');

    // On Navigator LLM failure, Pre-Action Gate must STILL return 200 and keep gate pending!
    failNextNavigator = true;
    const gFailRes = await fetch(`${base}/api/copilot/pre-action-gate`, {
      method: 'POST',
      headers: jsonHdr,
      body: JSON.stringify({ sessionId: 's-v2', action: 'delete_file', target: '/etc/hosts' }),
    });
    assert.equal(gFailRes.status, 200);
    const gFail = await gFailRes.json();
    assert.equal(gFail.gate.status, 'pending');
    assert.ok(gFail.navigatorError.includes('429'));

    // Auto-step review on Navigator failure must return 200 + activate cooldown (no HTTP 400 blocking storm!)
    await fetch(`${base}/api/copilot/step`, { method: 'POST', headers: jsonHdr, body: JSON.stringify({ sessionId: 's-v2', tool: 'bash', target: 'npm test', status: 'ok' }) });
    const step2Res = await fetch(`${base}/api/copilot/step`, { method: 'POST', headers: jsonHdr, body: JSON.stringify({ sessionId: 's-v2', tool: 'bash', target: 'npm test', status: 'ok' }) });
    assert.equal(step2Res.status, 200);
    const step2 = await step2Res.json();
    assert.ok(step2.navigatorError.includes('429'));
  } finally {
    await sidecar.stop();
    fs.rmSync(tmpState, { recursive: true, force: true });
  }
});

// 21. Host Plugin v2: systemPrompt section, 9 native tools auto-bound to exec.agent.id/options.cwd, and tools/post-execute Navigator injection
await test('dsh-plugin v2: registers systemPrompt, 9 auto-bound host tools, and tools/post-execute Navigator steer injection', async () => {
  const { apply } = await import(path.join(REPO_ROOT, 'packages', 'dsh-plugin', 'index.js'));
  const tmpState = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-vault-v2-plugin-'));
  const sidecar = createSidecarServer({
    port: 0,
    stateDir: tmpState,
    navigatorConfig: { configured: true, provider: 'venice', baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'k', model: 'z-ai-glm-5-3' },
    navigatorFetch: async () => ({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: JSON.stringify({ decision: 'steer', note: 'Break out of loop now' }) } }],
      }),
    }),
  });
  const port = await sidecar.start();
  const prevUrl = process.env.DSH_VAULT_SIDECAR_URL;
  const prevTok = process.env.DSH_VAULT_SIDECAR_TOKEN;
  process.env.DSH_VAULT_SIDECAR_URL = `http://127.0.0.1:${port}`;
  delete process.env.DSH_VAULT_SIDECAR_TOKEN;

  const sections = [];
  const tools = new Map();
  let postExecuteHandler = null;
  const disposers = [];
  const createdSessions = [];
  const promptCalls = [];

  const fakeCtx = {
    logger: { warn: () => {} },
    effect: (fn) => { const d = fn(); if (typeof d === 'function') disposers.push(d); },
    inject: (deps, fn) => {
      if (deps.includes('systemPrompt')) fn({ systemPrompt: { section: (s) => sections.push(s) } });
      if (deps.includes('tools')) fn({ tools: { register: (t) => tools.set(t.name, t) } });
    },
    on: (evt, fn) => { if (evt === 'tools/post-execute') postExecuteHandler = fn; },
    get: (key) => {
      if (key === 'sessionController') {
        return {
          modelCatalog: async () => ({ groups: [{ id: 'venice', name: 'Venice', models: [{ id: 'glm-5' }, { id: 'z-ai-glm-5-3' }] }] }),
          commands: {
            create: async (req) => { const id = `session-child-${createdSessions.length + 1}`; createdSessions.push({ id, req }); return { sessionId: id }; },
            rename: async () => {},
            selectModel: async () => {},
            prompt: async (req) => { promptCalls.push(req); },
          },
        };
      }
      if (key === 'workspaceRegistry') {
        return { list: () => [], get: () => null };
      }
      return null;
    },
  };

  try {
    apply(fakeCtx);
    assert.equal(sections.length, 1);
    assert.equal(sections[0].name, 'dsh-vault:runtime');
    assert.ok(sections[0].text.includes('dsh_wakeup_schedule'));
    assert.ok(sections[0].text.includes('dsh_nested_spawn'));

    const expectedTools = [
      'dsh_wakeup_schedule', 'dsh_wakeup_cancel', 'dsh_nested_spawn', 'dsh_nested_message',
      'dsh_nested_status', 'dsh_pair_charter', 'dsh_pair_pre_action_gate', 'dsh_pair_pre_exit_gate', 'dsh_rguard_status',
    ];
    for (const tn of expectedTools) {
      assert.ok(tools.has(tn), `Missing native tool: ${tn}`);
      const t = tools.get(tn);
      assert.equal(typeof t.output?.render, 'function');
      const rendered = t.output.render({}, { ok: true, summary: 'ok' });
      assert.ok(Array.isArray(rendered) && rendered[0]?.type === 'text');
    }

    const fakeExec = {
      agent: {
        id: 'session-master-1',
        options: { cwd: tmpState },
        model: { current: () => ({ provider: 'venice', model: 'glm-5' }) },
      },
    };

    // Agent starts Pair Charter with cadence=1, then executes a tool -> tools/post-execute delivers visible Chat steer (Goal-mode safe!)
    const chRes = await tools.get('dsh_pair_charter').execute({ goal: 'Test auto observer', cadence_steps: 1 }, fakeExec);
    assert.equal(chRes.ok, true);

    assert.equal(typeof postExecuteHandler, 'function');
    const postOut = await postExecuteHandler(
      { agent: fakeExec.agent, name: 'bash', arguments: { command: 'pytest' } },
      { output: 'ok' },
      async () => ({ additionalContexts: [] })
    );
    assert.equal(postOut.additionalContexts.length, 0, 'Visible Chat steer must not duplicate hidden additionalContexts when promptLiveSession succeeds');
    const steerPrompt = promptCalls.find((p) => p.sessionId === 'session-master-1');
    assert.ok(steerPrompt, 'Navigator verdict must be delivered visibly to Chat via commands.prompt');
    assert.equal(steerPrompt.mode, 'steer', 'Navigator delivery MUST use mode: steer so it reaches active Goal rounds immediately');
    assert.ok(steerPrompt.content[0].text.includes('[NAVIGATOR · steer · vrd-'));
    assert.ok(steerPrompt.content[0].text.includes('Break out of loop now'));

    // Agent spawns a nested child using exec.agent.options.cwd
    const spRes = await tools.get('dsh_nested_spawn').execute({ title: 'Worker 1', goal: 'Do work', run_now: false }, fakeExec);
    assert.equal(spRes.ok, true);
    assert.equal(createdSessions.length, 1);
    assert.equal(createdSessions[0].req.cwd, tmpState);

    // Agent schedules wakeup via process_exit alias
    const wkRes = await tools.get('dsh_wakeup_schedule').execute({ kind: 'process_exit', pid: process.pid, prompt: 'Check job' }, fakeExec);
    assert.equal(wkRes.ok, true);
    assert.ok(wkRes.summary.includes('job_pid'));
  } finally {
    for (const d of disposers) { try { d(); } catch {} }
    if (prevUrl === undefined) delete process.env.DSH_VAULT_SIDECAR_URL;
    else process.env.DSH_VAULT_SIDECAR_URL = prevUrl;
    if (prevTok === undefined) delete process.env.DSH_VAULT_SIDECAR_TOKEN;
    else process.env.DSH_VAULT_SIDECAR_TOKEN = prevTok;
    await sidecar.stop();
    fs.rmSync(tmpState, { recursive: true, force: true });
  }
});

// 22. Host Plugin v2.1: steer delivery unblocks wait_agent, dsh_nested_wait resolves live, and Venice.ai subscription quota API
await test('dsh-plugin v2.1: steer delivery, dsh_nested_wait live resolution, and Venice.ai credits quota calculation', async () => {
  const { apply } = await import(path.join(REPO_ROOT, 'packages', 'dsh-plugin', 'index.js'));
  const httpMod = await import('node:http');
  const tmpState = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-vault-v21-test-'));
  const sidecar = createSidecarServer({ port: 0, stateDir: tmpState });
  const sidecarPort = await sidecar.start();

  // Mock local Venice API server returning BUNDLED_CREDITS: 142.0 ($142 = 14.2k credits remaining on 22.5k Max plan)
  const veniceMock = httpMod.createServer((req, res) => {
    if (req.url === '/api_keys/rate_limits') {
      assert.equal(req.headers.authorization, 'Bearer test-venice-key');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        data: {
          accessPermitted: true,
          apiTier: { id: 'paid', isCharged: true },
          balances: { USD: 5.5, DIEM: 0, BUNDLED_CREDITS: 142.0 },
          nextEpochBegins: new Date(Date.now() + 17 * 86_400_000).toISOString(),
        },
      }));
      return;
    }
    if (req.url === '/billing/balance') {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Admin API key required' }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  const venicePort = await new Promise((resolve) => veniceMock.listen(0, '127.0.0.1', () => resolve(veniceMock.address().port)));

  const prevSidecar = process.env.DSH_VAULT_SIDECAR_URL;
  const prevTok = process.env.DSH_VAULT_SIDECAR_TOKEN;
  const prevVeniceUrl = process.env.VENICE_BASE_URL;
  const prevVeniceKey = process.env.VENICE_API_KEY;
  process.env.DSH_VAULT_SIDECAR_URL = `http://127.0.0.1:${sidecarPort}`;
  delete process.env.DSH_VAULT_SIDECAR_TOKEN;
  process.env.VENICE_BASE_URL = `http://127.0.0.1:${venicePort}`;
  delete process.env.VENICE_API_KEY;

  const tools = new Map();
  const promptCalls = [];
  const disposers = [];
  let webHandler = null;
  let childCounter = 0;

  const fakeCtx = {
    logger: { warn: () => {} },
    effect: (fn) => { const d = fn(); if (typeof d === 'function') disposers.push(d); },
    inject: (deps, fn) => {
      if (deps.includes('tools')) fn({ tools: { register: (t) => tools.set(t.name, t) } });
      if (deps.includes('webServer')) {
        fn({
          connection: { requestRejection: () => undefined },
          effect: (eFn) => { const d = eFn(); if (typeof d === 'function') disposers.push(d); },
          webServer: { register: ({ handler }) => { webHandler = handler; return () => {}; } },
        });
      }
    },
    on: () => {},
    get: (key) => {
      if (key === 'credentials') {
        return {
          resolve: async (ref) => (ref === 'VENICE_API_KEY' ? { value: 'test-venice-key', source: 'file' } : undefined),
        };
      }
      if (key === 'sessionController') {
        return {
          commands: {
            create: async () => ({ sessionId: `session-child-${++childCounter}` }),
            rename: async () => {},
            selectModel: async () => {},
            prompt: async (req) => { promptCalls.push(req); },
          },
        };
      }
      if (key === 'workspaceRegistry') return { list: () => [], get: () => null };
      return null;
    },
  };

  const { EventEmitter } = await import('node:events');
  const invokeRoute = (method, reqPath, body = null) => new Promise((resolve) => {
    const req = new EventEmitter();
    req.method = method;
    req.url = reqPath;
    req.headers = body ? { 'content-type': 'application/json' } : {};
    let statusCode = 200;
    let raw = '';
    const res = {
      headersSent: false,
      writableEnded: false,
      writeHead: (sc) => { statusCode = sc; res.headersSent = true; },
      end: (chunk = '') => { raw += chunk; res.writableEnded = true; resolve({ statusCode, json: raw ? JSON.parse(raw) : {} }); },
      on: () => {},
    };
    webHandler(req, res);
    if (body !== null) {
      req.emit('data', Buffer.from(JSON.stringify(body)));
    }
    req.emit('end');
  });

  try {
    apply(fakeCtx);
    assert.ok(tools.has('dsh_nested_wait'), 'Expected dsh_nested_wait tool to be registered');

    // Wait briefly for host SSE connection to attach to sidecar
    await new Promise((r) => setTimeout(r, 150));

    const parentExec = { agent: { id: 'session-master-steer', options: { cwd: tmpState } } };
    const sp = await tools.get('dsh_nested_spawn').execute({ title: 'Worker A', goal: 'Audit', run_now: true }, parentExec);
    assert.equal(sp.ok, true);
    const childId = JSON.parse(sp.data).dshSessionId;

    // 1. Child reports status when parent is NOT inside dsh_nested_wait -> MUST deliver with mode: 'steer' (never 'queue'!)
    const stRes = await tools.get('dsh_nested_status').execute({ status: 'done', summary: 'All clear' }, { agent: { id: childId } });
    assert.equal(stRes.ok, true);
    const parentPrompt = promptCalls.find((p) => p.sessionId === 'session-master-steer');
    assert.ok(parentPrompt, 'Parent should receive upward child report');
    assert.equal(parentPrompt.mode, 'steer', 'Child reports MUST use mode: steer to unblock wait_agent!');

    // 2. Spawn Worker B and test live dsh_nested_wait resolution via SSE
    const spB = await tools.get('dsh_nested_spawn').execute({ title: 'Worker B', goal: 'Bench', run_now: true }, parentExec);
    const childB = JSON.parse(spB.data).dshSessionId;
    const waitPromise = tools.get('dsh_nested_wait').execute({ session_ids: [childB], wait_for: 'all', timeout_seconds: 5 }, parentExec);
    setTimeout(() => {
      tools.get('dsh_nested_status').execute({ status: 'done', summary: 'Bench passed' }, { agent: { id: childB } });
    }, 120);
    const waitOut = await waitPromise;
    assert.equal(waitOut.ok, true);
    const waitData = JSON.parse(waitOut.data);
    assert.equal(waitData.timedOut, false);
    assert.equal(waitData.finished.length, 1);
    assert.equal(waitData.finished[0].summary, 'Bench passed');

    // 3. Venice.ai quota endpoint via ctx.credentials (142.0 USD = 14.2k available out of 22.5k Max -> 8.3k used = 37%)
    const q1 = await invokeRoute('GET', '/dsh-vault-api/venice/quota');
    assert.equal(q1.statusCode, 200);
    assert.equal(q1.json.configured, true);
    assert.equal(q1.json.available, true);
    assert.equal(q1.json.availableCredits, 14200);
    assert.equal(q1.json.usedCredits, 8300);
    assert.equal(q1.json.usedPct, 37);
    assert.equal(q1.json.usd, 5.5);

    // 4. Switching monthly plan baseline to 7.5k Pro+ persists and recalculates cleanly (rollover pool >= available)
    const cfg = await invokeRoute('POST', '/dsh-vault-api/venice/config', { monthlyCredits: 7500 });
    assert.equal(cfg.statusCode, 200);
    assert.equal(cfg.json.quota.monthlyCredits, 7500);
    assert.equal(cfg.json.quota.poolCredits, 14200);
    assert.equal(cfg.json.quota.usedCredits, 0);
  } finally {
    for (const d of disposers) { try { d(); } catch {} }
    await new Promise((r) => veniceMock.close(r));
    if (prevSidecar === undefined) delete process.env.DSH_VAULT_SIDECAR_URL; else process.env.DSH_VAULT_SIDECAR_URL = prevSidecar;
    if (prevTok === undefined) delete process.env.DSH_VAULT_SIDECAR_TOKEN; else process.env.DSH_VAULT_SIDECAR_TOKEN = prevTok;
    if (prevVeniceUrl === undefined) delete process.env.VENICE_BASE_URL; else process.env.VENICE_BASE_URL = prevVeniceUrl;
    if (prevVeniceKey === undefined) delete process.env.VENICE_API_KEY; else process.env.VENICE_API_KEY = prevVeniceKey;
    await sidecar.stop();
    fs.rmSync(tmpState, { recursive: true, force: true });
  }
});

// 23. Nested session lifecycle: dsh_nested_list, dsh_nested_close (descendant-only guardrail + recursive archive), and auto_close on done
await test('dsh-plugin v2.2: dsh_nested_list, dsh_nested_close descendant guardrail & recursive archive, and auto_close', async () => {
  const { apply } = await import(path.join(REPO_ROOT, 'packages', 'dsh-plugin', 'index.js'));
  const tmpState = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-vault-v22-close-'));
  const sidecar = createSidecarServer({ port: 0, stateDir: tmpState });
  const sidecarPort = await sidecar.start();

  const prevSidecar = process.env.DSH_VAULT_SIDECAR_URL;
  const prevTok = process.env.DSH_VAULT_SIDECAR_TOKEN;
  process.env.DSH_VAULT_SIDECAR_URL = `http://127.0.0.1:${sidecarPort}`;
  delete process.env.DSH_VAULT_SIDECAR_TOKEN;

  const tools = new Map();
  const disposers = [];
  const archivedInDsh = [];
  const cancelledInDsh = [];
  let seq = 0;

  const fakeCtx = {
    logger: { warn: () => {} },
    effect: (fn) => { const d = fn(); if (typeof d === 'function') disposers.push(d); },
    inject: (deps, fn) => {
      if (deps.includes('tools')) fn({ tools: { register: (t) => tools.set(t.name, t) } });
    },
    on: () => {},
    get: (key) => {
      if (key === 'sessionController') {
        return {
          commands: {
            create: async () => ({ sessionId: `session-nest-${++seq}` }),
            rename: async () => {},
            selectModel: async () => {},
            prompt: async () => {},
          },
        };
      }
      if (key === 'workspaceRegistry') {
        return {
          list: () => [],
          get: () => null,
          archiveSession: async (sid, opts) => { archivedInDsh.push({ sid, opts }); },
        };
      }
      if (key === 'agents') {
        return {
          get: (sid) => ({ cancel: (cause) => cancelledInDsh.push({ sid, cause }) }),
        };
      }
      return null;
    },
  };

  try {
    apply(fakeCtx);
    assert.ok(tools.has('dsh_nested_list'));
    assert.ok(tools.has('dsh_nested_close'));

    const masterExec = { agent: { id: 'session-master-close', options: { cwd: tmpState } } };
    const sp1 = await tools.get('dsh_nested_spawn').execute({ title: 'Researcher', goal: 'Study', run_now: false }, masterExec);
    const child1 = JSON.parse(sp1.data).dshSessionId;
    const spGc = await tools.get('dsh_nested_spawn').execute({ title: 'Sub-worker', goal: 'Detail', run_now: false }, { agent: { id: child1, options: { cwd: tmpState } } });
    const grandchild1 = JSON.parse(spGc.data).dshSessionId;
    const spAuto = await tools.get('dsh_nested_spawn').execute({ title: 'One-shot', goal: 'Quick check', run_now: false, auto_close: true }, masterExec);
    const autoChild = JSON.parse(spAuto.data).dshSessionId;

    // 1. dsh_nested_list sees all 3 active descendants
    const list1 = await tools.get('dsh_nested_list').execute({}, masterExec);
    assert.equal(list1.ok, true);
    assert.equal(JSON.parse(list1.data).length, 3);

    // 2. Safety guardrail: child CANNOT close its parent, and master CANNOT close itself!
    const badParentClose = await tools.get('dsh_nested_close').execute({ session_ids: ['session-master-close'] }, { agent: { id: child1 } });
    assert.equal(badParentClose.ok, false);
    assert.ok(/Refused to close/i.test(badParentClose.summary));

    const badSelfClose = await tools.get('dsh_nested_close').execute({ session_ids: ['session-master-close'] }, masterExec);
    assert.equal(badSelfClose.ok, false);

    // 3. Master closes child1 recursively -> closes child1 AND grandchild1, archives both in DSH!
    const closeOut = await tools.get('dsh_nested_close').execute({ session_ids: [child1], recursive: true }, masterExec);
    assert.equal(closeOut.ok, true);
    const closedData = JSON.parse(closeOut.data);
    assert.equal(closedData.closedNodes.length, 2);
    assert.ok(archivedInDsh.some((a) => a.sid === child1 && a.opts?.stopActivity === true));
    assert.ok(archivedInDsh.some((a) => a.sid === grandchild1 && a.opts?.stopActivity === true));

    // 4. One-shot child with auto_close=true reports done -> automatically archived without self-cancelling!
    const doneAuto = await tools.get('dsh_nested_status').execute({ status: 'done', summary: 'One-shot complete' }, { agent: { id: autoChild } });
    assert.equal(doneAuto.ok, true);
    assert.equal(JSON.parse(doneAuto.data).autoArchived, true);
    assert.ok(archivedInDsh.some((a) => a.sid === autoChild));
    assert.ok(!cancelledInDsh.some((c) => c.sid === autoChild), 'Auto-closing child must not cancel itself mid-return');

    // 5. All children closed -> dsh_nested_list is now empty and badges childCount is 0!
    const list2 = await tools.get('dsh_nested_list').execute({}, masterExec);
    assert.equal(JSON.parse(list2.data).length, 0);
    const badges = await (await fetch(`http://127.0.0.1:${sidecarPort}/api/badges`)).json();
    assert.equal(badges.badges['session-master-close']?.nested?.childCount || 0, 0);
  } finally {
    for (const d of disposers) { try { d(); } catch {} }
    if (prevSidecar === undefined) delete process.env.DSH_VAULT_SIDECAR_URL; else process.env.DSH_VAULT_SIDECAR_URL = prevSidecar;
    if (prevTok === undefined) delete process.env.DSH_VAULT_SIDECAR_TOKEN; else process.env.DSH_VAULT_SIDECAR_TOKEN = prevTok;
    await sidecar.stop();
    fs.rmSync(tmpState, { recursive: true, force: true });
  }
});

// 24. Pair Mode live model resolution & atomic swap: survives throwing provider, reads real session model, refuses desynced swap on selectModel error
await test('dsh-plugin v2.3: reads real session model on pair/toggle, survives failing provider, and enforces atomic live swap', async () => {
  const { apply } = await import(path.join(REPO_ROOT, 'packages', 'dsh-plugin', 'index.js'));
  const { EventEmitter } = await import('node:events');
  const tmpState = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-vault-v23-swap-'));
  const sidecar = createSidecarServer({ port: 0, stateDir: tmpState });
  const sidecarPort = await sidecar.start();

  const prevSidecar = process.env.DSH_VAULT_SIDECAR_URL;
  const prevTok = process.env.DSH_VAULT_SIDECAR_TOKEN;
  process.env.DSH_VAULT_SIDECAR_URL = `http://127.0.0.1:${sidecarPort}`;
  delete process.env.DSH_VAULT_SIDECAR_TOKEN;

  const disposers = [];
  let webHandler = null;
  let currentLiveModel = { provider: 'venice', model: 'deepseek-v4-1-flash' };
  let failSelectModel = false;
  const selectModelCalls = [];

  const fakeCtx = {
    logger: { warn: () => {} },
    effect: (fn) => { const d = fn(); if (typeof d === 'function') disposers.push(d); },
    inject: (deps, fn) => {
      if (deps.includes('webServer')) {
        fn({
          connection: { requestRejection: () => undefined },
          effect: (eFn) => { const d = eFn(); if (typeof d === 'function') disposers.push(d); },
          webServer: { register: ({ handler }) => { webHandler = handler; return () => {}; } },
        });
      }
    },
    on: () => {},
    get: (key) => {
      if (key === 'llm') {
        return {
          // First provider throws! listAvailableModels must NOT abort before Venice!
          listProviders: () => [
            { provider: 'broken-provider', displayName: 'Broken' },
            { provider: 'venice', displayName: 'Venice' },
          ],
          listModels: async (pId) => {
            if (pId === 'broken-provider') throw new Error('No API key');
            return [
              { provider: 'venice', id: 'glm-5-3-flash', name: 'GLM 5.3 Flash' },
              { provider: 'venice', id: 'deepseek-v4-1-flash', name: 'DeepSeek V4.1 Flash' },
              { provider: 'venice', id: 'z-ai-glm-5-3', name: 'GLM 5.3' },
            ];
          },
        };
      }
      if (key === 'sessions') {
        return { get: (sid) => (sid === 'session-swap-1' ? { id: sid } : undefined) };
      }
      if (key === 'sessionProjections') {
        return { getProjections: () => ({ values: { modelSelection: { next: currentLiveModel, lastUsed: currentLiveModel } } }) };
      }
      if (key === 'sessionController') {
        return {
          commands: {
            selectModel: async (req) => {
              selectModelCalls.push(req);
              if (failSelectModel) throw new Error('MISSING_CREDENTIAL');
              currentLiveModel = { provider: req.provider, model: req.model };
            },
            prompt: async () => {},
          },
        };
      }
      return null;
    },
  };

  const invokeRoute = (method, reqPath, body = null) => new Promise((resolve) => {
    const req = new EventEmitter();
    req.method = method;
    req.url = reqPath;
    req.headers = body ? { 'content-type': 'application/json' } : {};
    let statusCode = 200;
    let raw = '';
    const res = {
      headersSent: false,
      writableEnded: false,
      writeHead: (sc) => { statusCode = sc; res.headersSent = true; },
      end: (chunk = '') => { raw += chunk; res.writableEnded = true; resolve({ statusCode, json: raw ? JSON.parse(raw) : {} }); },
      on: () => {},
    };
    webHandler(req, res);
    if (body !== null) req.emit('data', Buffer.from(JSON.stringify(body)));
    req.emit('end');
  });

  try {
    apply(fakeCtx);

    // 1. /models survives broken-provider and lists Venice models
    const mRes = await invokeRoute('GET', '/dsh-vault-api/models');
    assert.equal(mRes.statusCode, 200);
    assert.equal(mRes.json.models.length, 3);

    // 2. pair/toggle reads real session model (`venice/deepseek-v4-1-flash`) from sessionProjections, NOT catalog[0] (`glm-5-3-flash`)!
    const tRes = await invokeRoute('POST', '/dsh-vault-api/pair/toggle', {
      sessionId: 'session-swap-1',
      enabled: true,
      navigatorModel: 'venice/z-ai-glm-5-3',
    });
    assert.equal(tRes.statusCode, 200);
    assert.equal(tRes.json.charter.driverModel, 'venice/deepseek-v4-1-flash');
    assert.equal(tRes.json.charter.navigatorModel, 'venice/z-ai-glm-5-3');

    // 3. Atomic swap switches live model to Navigator (`venice/z-ai-glm-5-3`)!
    const sw1 = await invokeRoute('POST', '/dsh-vault-api/copilot/swap', { sessionId: 'session-swap-1' });
    assert.equal(sw1.statusCode, 200);
    assert.equal(sw1.json.modelSwitched, true);
    assert.equal(sw1.json.currentDriver, 'venice/z-ai-glm-5-3');
    assert.equal(sw1.json.currentNavigator, 'venice/deepseek-v4-1-flash');
    assert.equal(currentLiveModel.model, 'z-ai-glm-5-3');

    // 4. If selectModel fails, swap MUST return HTTP 400 and keep Charter synchronized with live model!
    failSelectModel = true;
    const swFail = await invokeRoute('POST', '/dsh-vault-api/copilot/swap', { sessionId: 'session-swap-1' });
    assert.equal(swFail.statusCode, 400);
    assert.ok(swFail.json.error.includes('MISSING_CREDENTIAL'));
    const stAfterFail = await invokeRoute('GET', '/dsh-vault-api/state?sessionId=session-swap-1');
    assert.equal(stAfterFail.json.copilot.activeCharter.driverModel, 'venice/z-ai-glm-5-3', 'Charter must not desync when live selectModel fails');
  } finally {
    for (const d of disposers) { try { d(); } catch {} }
    if (prevSidecar === undefined) delete process.env.DSH_VAULT_SIDECAR_URL; else process.env.DSH_VAULT_SIDECAR_URL = prevSidecar;
    if (prevTok === undefined) delete process.env.DSH_VAULT_SIDECAR_TOKEN; else process.env.DSH_VAULT_SIDECAR_TOKEN = prevTok;
    await sidecar.stop();
    fs.rmSync(tmpState, { recursive: true, force: true });
  }
});

// 25. Navigator LLM hardening (truncated JSON, reasoning-only empty content retry, response_format 400 fallback, .credentials.yaml) & verdict pagination
await test('navigator-llm & copilot: recovers truncated JSON, retries empty reasoning output, falls back on 400, and paginates verdicts', async () => {
  // 1. Truncated Russian JSON (exact screenshot failure mode!)
  const truncated = '{"decision": "steer", "note": "Хорошо, что в 11:55Z были активные пробы С2-регистрации (107 success, 108-112/201-210 403) — это по чартеру. Но график снова скатывается в sleep-280 поллинг (11:49→11:54';
  const rec1 = extractJsonObject(truncated);
  assert.ok(rec1, 'Must recover truncated Navigator JSON');
  assert.equal(rec1.decision, 'steer');
  assert.ok(rec1.note.includes('sleep-280'));

  // 2. Unescaped raw newlines + <think> block + trailing comma
  const messy = '<think>Analyzing driver trajectory...</think>\n```json\n{"decision": "interrupt_and_redirect",\n"note": "Line one\nLine two",}\n```';
  const rec2 = extractJsonObject(messy);
  assert.equal(rec2.decision, 'interrupt_and_redirect');
  assert.ok(rec2.note.includes('Line one') && rec2.note.includes('Line two'));

  // 3. Reasoning model returns empty `content` on attempt 1 (token starvation) -> retries at 8192 tokens and succeeds!
  let attemptCount = 0;
  const seenMaxTokens = [];
  const evalRetry = new NavigatorLlmEvaluator({
    config: { configured: true, provider: 'venice', baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'k', model: 'deepseek-v4-1-flash-1214' },
    fetchImpl: async (_url, init) => {
      attemptCount += 1;
      const body = JSON.parse(init.body);
      seenMaxTokens.push(body.max_tokens);
      if (attemptCount === 1) {
        return {
          ok: true,
          json: async () => ({
            choices: [{ finish_reason: 'length', message: { content: '', reasoning_content: 'Thinking deeply about driver...' } }],
          }),
        };
      }
      return {
        ok: true,
        json: async () => ({
          choices: [{ finish_reason: 'stop', message: { content: '{"decision":"approve_continue","note":"On track"}' } }],
        }),
      };
    },
  });
  const resRetry = await evalRetry.evaluate({ reason: 'Manual review', digest: { goal: 'Ship' } });
  assert.equal(attemptCount, 2);
  assert.equal(seenMaxTokens[0], 4096);
  assert.equal(seenMaxTokens[1], 8192);
  assert.equal(resRetry.decision, 'approve_continue');

  // 4. Provider rejects response_format with HTTP 400 -> retries cleanly without response_format
  let rfAttempts = 0;
  const evalRf = new NavigatorLlmEvaluator({
    config: { configured: true, provider: 'custom', baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'k', model: 'local-llm' },
    fetchImpl: async (_url, init) => {
      rfAttempts += 1;
      const body = JSON.parse(init.body);
      if (body.response_format) {
        return { ok: false, status: 400, text: async () => 'response_format json_object unsupported' };
      }
      return {
        ok: true,
        json: async () => ({
          choices: [{ finish_reason: 'stop', message: { content: '{"decision":"steer","note":"Check logs"}' } }],
        }),
      };
    },
  });
  const resRf = await evalRf.evaluate({ reason: 'Check', digest: { goal: 'Verify' } });
  assert.equal(rfAttempts, 2);
  assert.equal(resRf.decision, 'steer');

  // 5. .credentials.yaml resolution
  const tmpDsh = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-creds-yaml-'));
  try {
    fs.writeFileSync(path.join(tmpDsh, '.credentials.yaml'), 'VENICE_API_KEY: "venice-from-yaml-123"\n');
    assert.equal(parseCredentialsYaml(path.join(tmpDsh, '.credentials.yaml')).VENICE_API_KEY, 'venice-from-yaml-123');
    const prevKey = process.env.VENICE_API_KEY;
    const prevNav = process.env.NAVIGATOR_BASE_URL;
    delete process.env.VENICE_API_KEY;
    delete process.env.NAVIGATOR_BASE_URL;
    try {
      const cfg = resolveNavigatorConfig({ dshHome: tmpDsh });
      assert.equal(cfg.configured, true);
      assert.equal(cfg.provider, 'venice');
      assert.equal(cfg.apiKey, 'venice-from-yaml-123');
    } finally {
      if (prevKey !== undefined) process.env.VENICE_API_KEY = prevKey;
      if (prevNav !== undefined) process.env.NAVIGATOR_BASE_URL = prevNav;
    }
  } finally {
    fs.rmSync(tmpDsh, { recursive: true, force: true });
  }

  // 6. Sidecar verdictLimit pagination + totalVerdicts
  const tmpState = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-verdict-page-'));
  const sidecar = createSidecarServer({ port: 0, stateDir: tmpState });
  const port = await sidecar.start();
  const base = `http://127.0.0.1:${port}`;
  const jsonHdr = { 'content-type': 'application/json' };
  try {
    await fetch(`${base}/api/copilot/charter`, {
      method: 'POST',
      headers: jsonHdr,
      body: JSON.stringify({ sessionId: 's-page', goal: 'Test pagination' }),
    });
    for (let i = 1; i <= 15; i++) {
      await fetch(`${base}/api/copilot/verdict`, {
        method: 'POST',
        headers: jsonHdr,
        body: JSON.stringify({ sessionId: 's-page', decision: 'steer', note: `Verdict #${i}` }),
      });
    }
    const p1 = await (await fetch(`${base}/api/state?sessionId=s-page&verdictLimit=10`)).json();
    assert.equal(p1.copilot.totalVerdicts, 15);
    assert.equal(p1.copilot.recentVerdicts.length, 10);
    assert.equal(p1.copilot.recentVerdicts[0].note, 'Verdict #15');

    const p2 = await (await fetch(`${base}/api/state?sessionId=s-page&verdictLimit=20`)).json();
    assert.equal(p2.copilot.totalVerdicts, 15);
    assert.equal(p2.copilot.recentVerdicts.length, 15);

    // 7. Navigator digest memory: includes recentVerdicts & consecutiveInterventions, emits escalation trigger at >=2, resets on swap_roles!
    await fetch(`${base}/api/copilot/charter`, {
      method: 'POST',
      headers: jsonHdr,
      body: JSON.stringify({ sessionId: 's-esc', goal: 'Escalation test', cadenceSteps: 1, driverModel: 'venice/m-a', navigatorModel: 'venice/m-b' }),
    });
    await fetch(`${base}/api/copilot/verdict`, {
      method: 'POST',
      headers: jsonHdr,
      body: JSON.stringify({ sessionId: 's-esc', decision: 'steer', note: 'Stop polling #1' }),
    });
    await fetch(`${base}/api/copilot/verdict`, {
      method: 'POST',
      headers: jsonHdr,
      body: JSON.stringify({ sessionId: 's-esc', decision: 'interrupt_and_redirect', note: 'Still polling #2' }),
    });
    const stepEsc = await (await fetch(`${base}/api/copilot/step`, {
      method: 'POST',
      headers: jsonHdr,
      body: JSON.stringify({ sessionId: 's-esc', tool: 'bash', target: 'sleep 280', status: 'ok', autoReview: false }),
    })).json();
    assert.equal(stepEsc.stepResult.digestForNavigator.consecutiveInterventions, 2);
    assert.equal(stepEsc.stepResult.digestForNavigator.recentVerdicts.length, 2);
    assert.equal(stepEsc.stepResult.digestForNavigator.recentVerdicts[0].note, 'Stop polling #1');
    assert.equal(stepEsc.stepResult.digestForNavigator.recentVerdicts[1].note, 'Still polling #2');
    assert.ok(
      stepEsc.stepResult.triggers.some((t) => t.includes('driver_ignored_prior_interventions(2_consecutive)')),
      `Expected escalation trigger; got ${JSON.stringify(stepEsc.stepResult.triggers)}`
    );
    // Simulate pre-swap repeated loop by Model A (3x same target), then swap_roles!
    await fetch(`${base}/api/copilot/step`, {
      method: 'POST',
      headers: jsonHdr,
      body: JSON.stringify({ sessionId: 's-esc', tool: 'bash', target: 'sleep 280', status: 'ok', autoReview: false }),
    });
    await fetch(`${base}/api/copilot/step`, {
      method: 'POST',
      headers: jsonHdr,
      body: JSON.stringify({ sessionId: 's-esc', tool: 'bash', target: 'sleep 280', status: 'ok', autoReview: false }),
    });
    await fetch(`${base}/api/copilot/verdict`, {
      method: 'POST',
      headers: jsonHdr,
      body: JSON.stringify({ sessionId: 's-esc', decision: 'swap_roles', note: 'Taking over' }),
    });
    // First step by NEW Driver (Model B) touching same tool/target MUST NOT trigger repeated_target_loop from Model A's pre-swap steps,
    // and digest must isolate currentDriverSteps from preSwapContextSteps & tag pre-swap verdicts!
    const stepAfterSwap = await (await fetch(`${base}/api/copilot/step`, {
      method: 'POST',
      headers: jsonHdr,
      body: JSON.stringify({ sessionId: 's-esc', tool: 'bash', target: 'sleep 280', status: 'ok', autoReview: false }),
    })).json();
    assert.ok(
      !stepAfterSwap.stepResult.triggers.some((t) => t.startsWith('repeated_target_loop')),
      `New Driver must NOT inherit old Driver's pre-swap repeated_target_loop; got ${JSON.stringify(stepAfterSwap.stepResult.triggers)}`
    );
    const postDigest = stepAfterSwap.stepResult.digestForNavigator;
    assert.equal(postDigest.consecutiveInterventions, 0, 'swap_roles must reset consecutiveInterventions');
    assert.equal(postDigest.swapCount, 1);
    assert.equal(postDigest.stepsSinceLastSwap, 1);
    assert.ok(postDigest.lastSwapAt);
    assert.equal(postDigest.currentDriverSteps.length, 1, 'currentDriverSteps must only contain post-swap steps');
    assert.equal(postDigest.currentDriverSteps[0].driver, 'venice/m-b');
    assert.ok(postDigest.preSwapContextSteps.length > 0 && postDigest.preSwapContextSteps.every((s) => s.driver === 'venice/m-a'));
    const swapVrd = postDigest.recentVerdicts.find((v) => v.decision === 'swap_roles');
    const preVrd = postDigest.recentVerdicts.find((v) => v.note === 'Stop polling #1');
    assert.equal(swapVrd?.isLastSwapEvent, true);
    assert.equal(preVrd?.fromBeforeLastSwap, true);

    // 8. Preferred cadence persistence & anti-spam post-review window on repeated_target_loop
    const prefCad = await (await fetch(`${base}/api/copilot/models`, {
      method: 'POST',
      headers: jsonHdr,
      body: JSON.stringify({ cadenceSteps: 18 }),
    })).json();
    assert.equal(prefCad.preferredCadenceSteps, 18);
    const chNew = await (await fetch(`${base}/api/copilot/charter`, {
      method: 'POST',
      headers: jsonHdr,
      body: JSON.stringify({ sessionId: 's-cadence', goal: 'Cadence default test' }),
    })).json();
    assert.equal(chNew.cadenceSteps, 18, 'New charter must inherit saved preferredCadenceSteps');
    // 3 identical steps trigger repeated_target_loop; after a verdict resets stepsSinceLastReview=0, the very next identical step MUST NOT re-trigger immediately!
    for (let i = 0; i < 3; i++) {
      await fetch(`${base}/api/copilot/step`, {
        method: 'POST',
        headers: jsonHdr,
        body: JSON.stringify({ sessionId: 's-cadence', tool: 'bash', target: 'npm test', status: 'ok', autoReview: false }),
      });
    }
    await fetch(`${base}/api/copilot/verdict`, {
      method: 'POST',
      headers: jsonHdr,
      body: JSON.stringify({ sessionId: 's-cadence', decision: 'steer', note: 'Try verbose flag' }),
    });
    const nextStep = await (await fetch(`${base}/api/copilot/step`, {
      method: 'POST',
      headers: jsonHdr,
      body: JSON.stringify({ sessionId: 's-cadence', tool: 'bash', target: 'npm test', status: 'ok', autoReview: false }),
    })).json();
    assert.equal(nextStep.stepResult.needsNavigatorReview, false, 'Must NOT re-trigger repeated_target_loop on the very next step after a review');
  } finally {
    await sidecar.stop();
    fs.rmSync(tmpState, { recursive: true, force: true });
  }
});

console.log(`\nSummary: ${passed} passed, ${skipped} skipped.`);
