import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolveDshInstallation } from './dsh-paths.mjs';
import {
  normalizeBundlePath,
  computeMountPoint,
  createSparsebundle,
  mountSparsebundle,
  unmountSparsebundle,
  linkActiveWorkspace,
} from './apfs.mjs';
import { snapshotLeakSurfaces, diffLeakSurfaces } from './leak-audit.mjs';
import { recoverWorkspaceJsonIfNeeded, backupWorkspaceJsonIfHealthy } from './workspace-recovery.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const PRIVACY_PATCH_PATH = path.join(REPO_ROOT, 'profiles', 'privacy-hardening.patch.yml');
const DSH_PLUGIN_DIR = path.join(REPO_ROOT, 'packages', 'dsh-plugin');
const AGENTS_MD_TEMPLATE = path.join(REPO_ROOT, 'profiles', 'dsh-vault-AGENTS.md');
const RGUARD_BIN = path.join(REPO_ROOT, 'bin', 'rguard');
const RGUARD_WATCHDOG_BIN = path.join(REPO_ROOT, 'bin', 'rguard-watchdog');
const RGUARD_SHIMS_DIR = path.join(REPO_ROOT, 'bin', 'shims');
const MENUBAR_BIN = path.join(REPO_ROOT, 'bin', 'dsh-vault-menubar');
const SIDECAR_ENTRY = path.join(REPO_ROOT, 'packages', 'sidecar', 'src', 'index.mjs');

const OVERLAY_MARKER = '# ── dsh-vault enforced privacy hardening overlay ──';

function linkDshPluginIntoProfile(profileDir) {
  if (!fs.existsSync(DSH_PLUGIN_DIR)) return false;
  const scopeDir = path.join(profileDir, 'node_modules', '@dsh-vault');
  const linkPath = path.join(scopeDir, 'dsh-plugin');
  fs.mkdirSync(scopeDir, { recursive: true, mode: 0o700 });
  try {
    const st = fs.lstatSync(linkPath);
    if (st.isSymbolicLink() && fs.readlinkSync(linkPath) === DSH_PLUGIN_DIR) return true;
    fs.rmSync(linkPath, { recursive: true, force: true });
  } catch {}
  fs.symlinkSync(DSH_PLUGIN_DIR, linkPath, 'dir');
  return true;
}

function unlinkDshPluginFromProfile(profileDir) {
  const linkPath = path.join(profileDir, 'node_modules', '@dsh-vault', 'dsh-plugin');
  try { fs.rmSync(linkPath, { recursive: true, force: true }); } catch {}
}

function buildOverlayBlock({ sidecarUrl = 'http://127.0.0.1:43118', includeNativePlugin = true } = {}) {
  const basePatch = fs.readFileSync(PRIVACY_PATCH_PATH, 'utf8');
  const pluginEntry = includeNativePlugin
    ? `\n# ── 4. Native DeepSeek Harness UI & Host Plugin (Per-session Copilot · Nested Tree · Wakeups · Guard)\n- insert:\n    - id: dsh-vault-plugin\n      name: '@dsh-vault/dsh-plugin'\n      config: {}\n`
    : '';
  return `${OVERLAY_MARKER}\n${basePatch}${pluginEntry}\n# Sidecar dashboard URL: ${sidecarUrl}\n`;
}

export function stripOverlayFromPatch(patchPath) {
  if (!fs.existsSync(patchPath)) return false;
  const existing = fs.readFileSync(patchPath, 'utf8');
  const markerIdx = existing.indexOf(OVERLAY_MARKER);
  if (markerIdx === -1) return false;
  const prefix = existing.slice(0, markerIdx).trimEnd();
  if (prefix.length === 0) {
    fs.writeFileSync(patchPath, '', { mode: 0o600 });
  } else {
    fs.writeFileSync(patchPath, `${prefix}\n`, { mode: 0o600 });
  }
  return true;
}

/**
 * Non-destructively appends the dsh-vault MCP + native plugin + privacy overlay block to an
 * existing unencrypted `~/.dsh` profile, links `@dsh-vault/dsh-plugin`, and returns a `restore()`
 * callback that cleanly removes our fenced block and symlink on exit.
 */
export function applyReversibleOverlay(dshHome, { sidecarUrl = 'http://127.0.0.1:43118' } = {}) {
  const touched = [];

  for (const profile of ['desktop', 'web']) {
    const profileDir = path.join(dshHome, 'profiles', profile);
    const patchPath = path.join(profileDir, 'cordis.patch.yml');
    if (!fs.existsSync(profileDir) && profile === 'web') continue;
    fs.mkdirSync(profileDir, { recursive: true, mode: 0o700 });

    const linked = linkDshPluginIntoProfile(profileDir);
    const overlayBlock = buildOverlayBlock({ sidecarUrl, includeNativePlugin: linked });

    const existedBefore = fs.existsSync(patchPath);
    const existing = existedBefore ? fs.readFileSync(patchPath, 'utf8') : '';
    const markerIdx = existing.indexOf(OVERLAY_MARKER);
    const prefix = (markerIdx !== -1 ? existing.slice(0, markerIdx) : existing).trimEnd();
    const updated = prefix ? `${prefix}\n\n${overlayBlock}` : overlayBlock;
    fs.writeFileSync(patchPath, updated, { mode: 0o600 });
    touched.push({ profileDir, patchPath, existedBefore });
  }

  let restored = false;
  return () => {
    if (restored) return;
    restored = true;
    for (const { profileDir, patchPath, existedBefore } of touched) {
      unlinkDshPluginFromProfile(profileDir);
      try {
        if (!existedBefore) {
          const cur = fs.existsSync(patchPath) ? fs.readFileSync(patchPath, 'utf8') : '';
          if (cur.trimStart().startsWith(OVERLAY_MARKER)) {
            fs.unlinkSync(patchPath);
            continue;
          }
        }
        stripOverlayFromPatch(patchPath);
      } catch {}
    }
  };
}

function installPrivacyProfile(dshHome, { importFromDefaultHome = false, sidecarUrl = 'http://127.0.0.1:43118' } = {}) {
  const profiles = ['desktop', 'web'];

  for (const profile of profiles) {
    const profileDir = path.join(dshHome, 'profiles', profile);
    fs.mkdirSync(profileDir, { recursive: true, mode: 0o700 });
    const linked = linkDshPluginIntoProfile(profileDir);
    const overlayBlock = buildOverlayBlock({ sidecarUrl, includeNativePlugin: linked });

    const pkgPath = path.join(profileDir, 'package.json');
    if (!fs.existsSync(pkgPath)) {
      fs.writeFileSync(
        pkgPath,
        JSON.stringify(
          {
            name: `dsh-profile-${profile}`,
            private: true,
            dependencies: {},
            dsh: {
              profile: {
                bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'],
              },
            },
          },
          null,
          2
        ) + '\n',
        { mode: 0o600 }
      );
    }

    const cordisYml = path.join(profileDir, 'cordis.yml');
    if (!fs.existsSync(cordisYml)) {
      fs.writeFileSync(cordisYml, '[]\n', { mode: 0o600 });
    }

    const patchPath = path.join(profileDir, 'cordis.patch.yml');
    if (!fs.existsSync(patchPath)) {
      let content = overlayBlock;
      const existingPatch = path.join(os.homedir(), '.dsh', 'profiles', profile, 'cordis.patch.yml');
      if (importFromDefaultHome && fs.existsSync(existingPatch)) {
        const userPatch = fs.readFileSync(existingPatch, 'utf8').trimEnd();
        content = `${userPatch}\n\n${overlayBlock}`;
      }
      fs.writeFileSync(patchPath, content, { mode: 0o600 });
    } else {
      // Keep the dsh-vault overlay section up-to-date across existing vaults while preserving user settings above it
      const existing = fs.readFileSync(patchPath, 'utf8');
      const markerIdx = existing.indexOf(OVERLAY_MARKER);
      if (markerIdx !== -1) {
        const prefix = existing.slice(0, markerIdx).trimEnd();
        const updated = prefix ? `${prefix}\n\n${overlayBlock}` : overlayBlock;
        if (updated !== existing) {
          fs.writeFileSync(patchPath, updated, { mode: 0o600 });
        }
      } else if (existing.includes('@deepseek-ai/dsh-mcp-manager/server') || existing.includes('- id: deepseek-account\n  disabled: true')) {
        // Auto-migrate v0.1/v0.2 vault created before the overlay marker
        fs.writeFileSync(patchPath, overlayBlock, { mode: 0o600 });
      }
    }
  }

  // Optionally copy .env and .credentials.yaml into the encrypted vault
  if (importFromDefaultHome) {
    for (const secretFile of ['.env', '.credentials.yaml']) {
      const src = path.join(os.homedir(), '.dsh', secretFile);
      const dst = path.join(dshHome, secretFile);
      if (fs.existsSync(src) && !fs.existsSync(dst)) {
        fs.copyFileSync(src, dst);
        fs.chmodSync(dst, 0o600);
      }
    }
  }
}

export async function initVault({ vaultPath, passphrase, size = '50g', importExisting = false }) {
  const bundlePath = await createSparsebundle({ vaultPath, passphrase, size });
  const mountPoint = computeMountPoint(bundlePath);
  try {
    const layout = await mountSparsebundle({ bundlePath, mountPoint, passphrase });
    installPrivacyProfile(layout.dshHome, { importFromDefaultHome: importExisting });
    console.log(`[dsh-vault] Initialized encrypted vault at: ${bundlePath}`);
    console.log(`[dsh-vault] Privacy profile installed inside vault (telemetry disabled).`);
    if (importExisting) {
      console.log(`[dsh-vault] Imported existing profile & credentials from ~/.dsh into encrypted vault.`);
    }
  } finally {
    await unmountSparsebundle({ mountPoint });
    console.log(`[dsh-vault] Vault cleanly locked & detached.`);
  }
  return bundlePath;
}

async function waitForSidecar(url, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/api/health`);
      if (res.ok) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

export async function openVault({
  vaultPath,
  passphrase,
  mode = 'desktop',
  enableSidecar = true,
  enableMenubar = true,
  lockOnSleep = true,
  guardAgentBash = true,
  enableWatchdog = true,
  sidecarPort = 43118,
  maxMemMB = 4096,
  maxDiskWriteMB = 2048,
  allowMaxGB = 24,
}) {
  const bundlePath = normalizeBundlePath(vaultPath);
  const mountPoint = computeMountPoint(bundlePath);
  const dsh = resolveDshInstallation();

  if (mode === 'desktop' && !dsh.electronBin) {
    throw new Error(`DeepSeek Harness.app not found at ${dsh.appPath}. Install it or pass --web.`);
  }
  if (mode === 'web' && !dsh.cliBin) {
    throw new Error(`Bundled dsh CLI not found inside ${dsh.appPath}.`);
  }

  const leakBefore = snapshotLeakSurfaces();
  const layout = await mountSparsebundle({ bundlePath, mountPoint, passphrase });
  // Defense-in-depth: scrub passphrase from own process.env right after mounting
  delete process.env.DSH_VAULT_PASSPHRASE;
  const workspaceLink = linkActiveWorkspace(layout.workspace);
  const sidecarUrl = `http://127.0.0.1:${sidecarPort}`;
  installPrivacyProfile(layout.dshHome, { sidecarUrl });

  // Crash resilience & session integrity pre-flight:
  // Repairs migrated session header paths, duplicate IDs, and workspace.json invariants before dsh boots.
  const recovery = recoverWorkspaceJsonIfNeeded(layout.dshHome, layout.workspace);
  if (recovery.integrity?.repaired) {
    const it = recovery.integrity;
    console.log(
      `[dsh-vault] Session integrity pre-flight repaired: ${it.headersRewritten} header(s), ` +
      `${it.dirsRelocated} relocated dir(s), ${it.duplicatesQuarantined} quarantined duplicate(s)` +
      `${it.workspaceFixed ? ', workspace.json sanitized' : ''}.`
    );
  }
  if (recovery.recovered) {
    console.log(`[dsh-vault] Recovered ${recovery.workspaces} workspace(s) and ${recovery.sessions} session(s) from ${recovery.source}!`);
  }

  // Periodic backup of workspace.json every 30s while vault is open (protects against sudden power loss)
  const backupTimer = setInterval(() => {
    backupWorkspaceJsonIfHealthy(layout.dshHome);
  }, 30_000);
  backupTimer.unref?.();

  // Install runtime AGENTS.md instructions inside workspace (if not already customized)
  const workspaceAgentsMd = path.join(layout.workspace, 'AGENTS.md');
  if (fs.existsSync(AGENTS_MD_TEMPLATE) && !fs.existsSync(workspaceAgentsMd)) {
    fs.copyFileSync(AGENTS_MD_TEMPLATE, workspaceAgentsMd);
    fs.chmodSync(workspaceAgentsMd, 0o600);
  }

  let sidecarProc = null;
  let menubarProc = null;
  let watchdogProc = null;
  let dshProc = null;
  let cleanupPromise = null;

  const cleanup = (reason) => {
    if (cleanupPromise) return cleanupPromise;
    cleanupPromise = (async () => {
      clearInterval(backupTimer);
      console.log(`\n[dsh-vault] Shutting down (${reason})...`);
      backupWorkspaceJsonIfHealthy(layout.dshHome);

      if (watchdogProc && !watchdogProc.killed) {
        try { watchdogProc.kill('SIGTERM'); } catch {}
      }
      if (dshProc && !dshProc.killed) {
        try { dshProc.kill('SIGTERM'); } catch {}
      }
      if (sidecarProc && !sidecarProc.killed) {
        try { sidecarProc.kill('SIGTERM'); } catch {}
      }
      if (menubarProc && !menubarProc.killed) {
        try { menubarProc.kill('SIGTERM'); } catch {}
      }

      // Wait briefly for child processes to release file descriptors cleanly
      await new Promise((r) => setTimeout(r, 400));

      const leakAfter = snapshotLeakSurfaces();
      const leaks = diffLeakSurfaces(leakBefore, leakAfter);
      if (leaks.length > 0) {
        console.warn(`[dsh-vault] WARNING: Detected ${leaks.length} file write(s) outside the encrypted vault:`);
        for (const l of leaks.slice(0, 15)) {
          console.warn(`  - [${l.kind}] ${l.path}`);
        }
      } else {
        console.log(`[dsh-vault] Leak audit passed: 0 writes outside the encrypted vault.`);
      }

      try {
        const res = await unmountSparsebundle({ mountPoint });
        console.log(`[dsh-vault] Vault detached & encrypted at rest.${res.killedLingeringPids?.length ? ` (closed ${res.killedLingeringPids.length} lingering proc(s))` : ''}`);
      } catch (err) {
        console.error(`[dsh-vault] CRITICAL: Failed to detach vault at ${mountPoint}: ${err.message}`);
      }
    })();
    return cleanupPromise;
  };

  process.on('SIGINT', async () => { await cleanup('SIGINT'); process.exit(0); });
  process.on('SIGTERM', async () => { await cleanup('SIGTERM'); process.exit(0); });

  const sanitizedBaseEnv = { ...process.env };
  delete sanitizedBaseEnv.DSH_VAULT_PASSPHRASE;
  const sidecarToken = crypto.randomBytes(24).toString('hex');

  if (enableSidecar) {
    sidecarProc = spawn(process.execPath, [SIDECAR_ENTRY], {
      env: {
        ...sanitizedBaseEnv,
        DSH_VAULT_SIDECAR_PORT: String(sidecarPort),
        DSH_VAULT_SIDECAR_TOKEN: sidecarToken,
        DSH_VAULT_STATE_DIR: layout.sidecar,
        DSH_VAULT_WORKSPACE: layout.workspace,
        DSH_HOME: layout.dshHome,
        ...(dsh.cliBin ? { DSH_CLI_BIN: dsh.cliBin } : {}),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    sidecarProc.stdout.on('data', (d) => process.stdout.write(`[sidecar] ${d}`));
    sidecarProc.stderr.on('data', (d) => process.stderr.write(`[sidecar] ${d}`));
    const ready = await waitForSidecar(sidecarUrl);
    if (ready) {
      console.log(`[dsh-vault] Sidecar ready: ${sidecarUrl} (open in dsh Right Sidebar -> Browser tab)`);
      console.log(`[dsh-vault] Sidecar MCP endpoint: ${sidecarUrl}/mcp`);
    }
  }

  if (enableMenubar && process.platform === 'darwin' && fs.existsSync(MENUBAR_BIN)) {
    const vaultName = path.basename(bundlePath, '.sparsebundle');
    const mbArgs = [
      '--launcher-pid', String(process.pid),
      '--vault-name', vaultName,
      '--sidecar-url', sidecarUrl,
      ...(lockOnSleep ? [] : ['--no-lock-on-sleep']),
    ];
    menubarProc = spawn(MENUBAR_BIN, mbArgs, { env: sanitizedBaseEnv, stdio: 'ignore' });
  }

  const allowDir = path.join(layout.sidecar, 'ram-allow');
  fs.mkdirSync(allowDir, { recursive: true, mode: 0o700 });

  const childEnv = {
    ...sanitizedBaseEnv,
    DSH_HOME: layout.dshHome,
    TMPDIR: layout.tmp,
    TEMP: layout.tmp,
    TMP: layout.tmp,
    HISTFILE: '/dev/null',
    DSH_TELEMETRY_MODE: 'DISABLED',
    DSH_PRODUCT_ANALYTICS_OTLP_URL: '',
    DSH_VAULT_MOUNT: mountPoint,
    DSH_VAULT_WORKSPACE: layout.workspace,
    DSH_VAULT_STATE_DIR: layout.sidecar,
    DSH_VAULT_SIDECAR_URL: sidecarUrl,
    DSH_VAULT_SIDECAR_TOKEN: sidecarToken,
    RGUARD_MAX_MEM_MB: String(maxMemMB),
    RGUARD_MAX_DISK_WRITE_MB: String(maxDiskWriteMB),
    RGUARD_ALLOW_DIR: allowDir,
    RGUARD_ALLOW_MAX_GB: String(allowMaxGB),
    RGUARD_TELEMETRY_URL: `${sidecarUrl}/api/rguard/event`,
  };
  if (fs.existsSync(RGUARD_BIN)) {
    childEnv.RGUARD_BIN = RGUARD_BIN;
    const extraPath = guardAgentBash && fs.existsSync(RGUARD_SHIMS_DIR)
      ? `${RGUARD_SHIMS_DIR}:${path.dirname(RGUARD_BIN)}`
      : path.dirname(RGUARD_BIN);
    childEnv.PATH = `${extraPath}:${childEnv.PATH || ''}`;
  }

  console.log(`[dsh-vault] Launching DeepSeek Harness (${dsh.version || 'unknown'}) in ${mode} mode...`);
  console.log(`[dsh-vault] Encrypted workspace: ${workspaceLink || layout.workspace}`);

  if (mode === 'desktop') {
    dshProc = spawn(
      dsh.electronBin,
      [`--user-data-dir=${layout.electronUserData}`],
      { env: childEnv, stdio: 'inherit', cwd: layout.workspace }
    );
  } else {
    dshProc = spawn(
      dsh.cliBin,
      ['--profile', 'web', '--patch', PRIVACY_PATCH_PATH],
      { env: childEnv, stdio: 'inherit', cwd: layout.workspace }
    );
  }

  // Start whole-tree RAM watchdog (covers bash, Python, MCP servers, browsers, Electron helpers, & ram-allow units)
  if (enableWatchdog && process.platform === 'darwin' && dshProc.pid && fs.existsSync(RGUARD_WATCHDOG_BIN)) {
    const wdArgs = [
      '--root-pid', String(dshProc.pid),
      '--term-mb', String(maxMemMB),
      '--allow-dir', allowDir,
      '--allow-max-gb', String(allowMaxGB),
      ...(enableSidecar ? ['--telemetry-url', sidecarUrl] : []),
    ];
    watchdogProc = spawn(RGUARD_WATCHDOG_BIN, wdArgs, {
      env: sanitizedBaseEnv,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    watchdogProc.stderr.on('data', (d) => process.stderr.write(d));
    console.log(`[dsh-vault] Whole-tree RAM watchdog active (pid ${watchdogProc.pid}, root ${dshProc.pid}, term ${maxMemMB} MB, ram-allow cap ${allowMaxGB} GB).`);
  }

  await new Promise((resolve) => {
    dshProc.on('close', () => resolve());
    dshProc.on('error', (err) => {
      console.error(`[dsh-vault] Failed to run DeepSeek Harness: ${err.message}`);
      resolve();
    });
  });

  await cleanup('app-exit');
}

/**
 * Launch DeepSeek Harness in Standard (unencrypted `~/.dsh`) mode with the full dsh-vault
 * runtime suite attached: Sidecar (MCP, Wakeups, Driver↔Navigator, Nested Sessions),
 * per-command `rguard` bash shim, whole-tree `rguard-watchdog`, and `ram-allow`.
 * Uses a reversible overlay on `~/.dsh/profiles/desktop/cordis.patch.yml` that is cleanly
 * stripped on exit so standalone DeepSeek Harness launches remain untouched.
 */
export async function openPlain({
  mode = 'desktop',
  enableSidecar = true,
  guardAgentBash = true,
  enableWatchdog = true,
  sidecarPort = 43118,
  maxMemMB = 4096,
  maxDiskWriteMB = 2048,
  allowMaxGB = 24,
  dshHome = path.join(os.homedir(), '.dsh'),
} = {}) {
  const dsh = resolveDshInstallation();
  if (mode === 'desktop' && !dsh.electronBin) {
    throw new Error(`DeepSeek Harness.app not found at ${dsh.appPath}. Install it or pass --web.`);
  }
  if (mode === 'web' && !dsh.cliBin) {
    throw new Error(`Bundled dsh CLI not found inside ${dsh.appPath}.`);
  }

  const plainStateDir = path.join(os.homedir(), '.config', 'dsh-vault', 'plain-sidecar');
  const allowDir = path.join(plainStateDir, 'ram-allow');
  fs.mkdirSync(allowDir, { recursive: true, mode: 0o700 });

  const sidecarUrl = `http://127.0.0.1:${sidecarPort}`;
  const restoreOverlay = applyReversibleOverlay(dshHome, { sidecarUrl });

  const sanitizedBaseEnv = { ...process.env };
  delete sanitizedBaseEnv.DSH_VAULT_PASSPHRASE;
  const sidecarToken = crypto.randomBytes(24).toString('hex');

  let sidecarProc = null;
  let watchdogProc = null;
  let dshProc = null;
  let cleanupPromise = null;

  const cleanup = (reason) => {
    if (cleanupPromise) return cleanupPromise;
    cleanupPromise = (async () => {
      console.log(`\n[dsh-vault] Stopping standard (~/.dsh) session (${reason})...`);
      if (watchdogProc && !watchdogProc.killed) {
        try { watchdogProc.kill('SIGTERM'); } catch {}
      }
      if (dshProc && !dshProc.killed) {
        try { dshProc.kill('SIGTERM'); } catch {}
      }
      if (sidecarProc && !sidecarProc.killed) {
        try { sidecarProc.kill('SIGTERM'); } catch {}
      }
      await new Promise((r) => setTimeout(r, 300));
      restoreOverlay();
      console.log(`[dsh-vault] Standard session stopped; restored ~/.dsh profile cleanly.`);
    })();
    return cleanupPromise;
  };

  process.on('SIGINT', async () => { await cleanup('SIGINT'); process.exit(0); });
  process.on('SIGTERM', async () => { await cleanup('SIGTERM'); process.exit(0); });

  if (enableSidecar) {
    sidecarProc = spawn(process.execPath, [SIDECAR_ENTRY], {
      env: {
        ...sanitizedBaseEnv,
        DSH_VAULT_SIDECAR_PORT: String(sidecarPort),
        DSH_VAULT_SIDECAR_TOKEN: sidecarToken,
        DSH_VAULT_STATE_DIR: plainStateDir,
        DSH_VAULT_WORKSPACE: os.homedir(),
        DSH_HOME: dshHome,
        ...(dsh.cliBin ? { DSH_CLI_BIN: dsh.cliBin } : {}),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    sidecarProc.stdout.on('data', (d) => process.stdout.write(`[sidecar] ${d}`));
    sidecarProc.stderr.on('data', (d) => process.stderr.write(`[sidecar] ${d}`));
    const ready = await waitForSidecar(sidecarUrl);
    if (ready) {
      console.log(`[dsh-vault] Sidecar ready (Standard mode): ${sidecarUrl}`);
      console.log(`[dsh-vault] Sidecar MCP endpoint: ${sidecarUrl}/mcp`);
    }
  }

  const childEnv = {
    ...sanitizedBaseEnv,
    DSH_HOME: dshHome,
    HISTFILE: '/dev/null',
    DSH_TELEMETRY_MODE: 'DISABLED',
    DSH_PRODUCT_ANALYTICS_OTLP_URL: '',
    DSH_VAULT_STATE_DIR: plainStateDir,
    DSH_VAULT_SIDECAR_URL: sidecarUrl,
    DSH_VAULT_SIDECAR_TOKEN: sidecarToken,
    RGUARD_MAX_MEM_MB: String(maxMemMB),
    RGUARD_MAX_DISK_WRITE_MB: String(maxDiskWriteMB),
    RGUARD_ALLOW_DIR: allowDir,
    RGUARD_ALLOW_MAX_GB: String(allowMaxGB),
    RGUARD_TELEMETRY_URL: `${sidecarUrl}/api/rguard/event`,
  };
  if (fs.existsSync(RGUARD_BIN)) {
    childEnv.RGUARD_BIN = RGUARD_BIN;
    const extraPath = guardAgentBash && fs.existsSync(RGUARD_SHIMS_DIR)
      ? `${RGUARD_SHIMS_DIR}:${path.dirname(RGUARD_BIN)}`
      : path.dirname(RGUARD_BIN);
    childEnv.PATH = `${extraPath}:${childEnv.PATH || ''}`;
  }

  console.log(`[dsh-vault] Launching DeepSeek Harness (${dsh.version || 'unknown'}) in Standard (~/.dsh) ${mode} mode...`);

  if (mode === 'desktop') {
    dshProc = spawn(dsh.electronBin, [], { env: childEnv, stdio: 'inherit' });
  } else {
    dshProc = spawn(
      dsh.cliBin,
      ['--profile', 'web', '--patch', PRIVACY_PATCH_PATH],
      { env: childEnv, stdio: 'inherit' }
    );
  }

  if (enableWatchdog && process.platform === 'darwin' && dshProc.pid && fs.existsSync(RGUARD_WATCHDOG_BIN)) {
    const wdArgs = [
      '--root-pid', String(dshProc.pid),
      '--term-mb', String(maxMemMB),
      '--allow-dir', allowDir,
      '--allow-max-gb', String(allowMaxGB),
      ...(enableSidecar ? ['--telemetry-url', sidecarUrl] : []),
    ];
    watchdogProc = spawn(RGUARD_WATCHDOG_BIN, wdArgs, {
      env: sanitizedBaseEnv,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    watchdogProc.stderr.on('data', (d) => process.stderr.write(d));
    console.log(`[dsh-vault] Whole-tree RAM watchdog active (pid ${watchdogProc.pid}, root ${dshProc.pid}, term ${maxMemMB} MB, ram-allow cap ${allowMaxGB} GB).`);
  }

  await new Promise((resolve) => {
    dshProc.on('close', () => resolve());
    dshProc.on('error', (err) => {
      console.error(`[dsh-vault] Failed to run DeepSeek Harness: ${err.message}`);
      resolve();
    });
  });

  await cleanup('app-exit');
}
