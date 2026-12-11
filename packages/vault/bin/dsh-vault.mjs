#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolveDshInstallation } from '../src/dsh-paths.mjs';
import { computeMountPoint, listMountedVaults, normalizeBundlePath, unmountSparsebundle } from '../src/apfs.mjs';
import { initVault, openVault, openPlain, REPO_ROOT } from '../src/launcher.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

let envPassphraseUsed = false;

function promptPassphrase(promptText) {
  if (process.env.DSH_VAULT_PASSPHRASE) {
    const pass = process.env.DSH_VAULT_PASSPHRASE;
    // Scrub immediately so no child process (sidecar, DeepSeek Harness, agents) ever inherits the passphrase!
    delete process.env.DSH_VAULT_PASSPHRASE;
    envPassphraseUsed = true;
    return Promise.resolve(pass);
  }
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
    process.stderr.write(promptText);
    if (process.stdin.isTTY) {
      process.stdin.setRawMode(true);
    }
    let pass = '';
    const onData = (buf) => {
      const ch = buf.toString('utf8');
      if (ch === '\n' || ch === '\r' || ch === '\u0004') {
        if (process.stdin.isTTY) process.stdin.setRawMode(false);
        process.stdin.removeListener('data', onData);
        process.stderr.write('\n');
        rl.close();
        resolve(pass);
      } else if (ch === '\u0003') {
        if (process.stdin.isTTY) process.stdin.setRawMode(false);
        process.stderr.write('\n');
        process.exit(130);
      } else if (ch === '\u007f' || ch === '\b') {
        pass = pass.slice(0, -1);
      } else {
        pass += ch;
      }
    };
    process.stdin.on('data', onData);
  });
}

function usage() {
  console.log(`dsh-vault — Encrypted, Zero-Telemetry, Resource-Guarded Launcher for DeepSeek Harness

Commands:
  init <vault-path> [--size 50g] [--import-existing]   Create a new AES-256 APFS encrypted vault
  open <vault-path> [--web] [--no-sidecar]             Unlock vault, start sidecar & DeepSeek Harness (auto-locks on quit)
                    [--max-mem-mb 4096] [--max-disk-write-mb 2048] [--port 43118]
  plain [--web] [--no-sidecar] [--no-watchdog]         Launch Standard (~/.dsh, unencrypted) with Sidecar + rguard + watchdog + ram-allow
        [--max-mem-mb 4096] [--max-disk-write-mb 2048] [--port 43118]
  lock <vault-path>                                    Force-unmount & lock a vault
  status                                               Show installed dsh, rguard, and mounted vaults
  audit                                                Run privacy & upstream upgrade audit
`);
}

function parseFlags(args) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = args[i + 1];
      if (!next || next.startsWith('--')) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i++;
      }
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

async function main() {
  const { positional, flags } = parseFlags(process.argv.slice(2));
  const cmd = positional[0];

  if (!cmd || cmd === 'help' || flags.help) {
    usage();
    return;
  }

  if (cmd === 'status') {
    const dsh = resolveDshInstallation();
    const rguardPath = path.join(REPO_ROOT, 'bin', 'rguard');
    const watchdogPath = path.join(REPO_ROOT, 'bin', 'rguard-watchdog');
    const ramAllowPath = path.join(REPO_ROOT, 'bin', 'ram-allow');
    const mounted = listMountedVaults();
    console.log('DeepSeek Harness.app:', dsh.exists ? `${dsh.appPath} (v${dsh.version || '?'})` : 'NOT FOUND');
    console.log('Bundled dsh CLI:     ', dsh.cliBin || 'NOT FOUND');
    console.log('Native rguard binary:', fs.existsSync(rguardPath) ? rguardPath : 'NOT BUILT (run ./scripts/build-rguard.sh)');
    console.log('Whole-tree watchdog: ', fs.existsSync(watchdogPath) ? watchdogPath : 'NOT BUILT');
    console.log('ram-allow helper:    ', fs.existsSync(ramAllowPath) ? ramAllowPath : 'NOT BUILT');
    console.log('Mounted vaults:      ', mounted.length ? mounted.join(', ') : 'none (all locked)');
    return;
  }

  if (cmd === 'init') {
    const target = positional[1];
    if (!target) throw new Error('Usage: dsh-vault init <vault-path>');
    const pass1 = await promptPassphrase('Enter new vault passphrase: ');
    if (pass1.length < 8) throw new Error('Passphrase must be at least 8 characters.');
    if (!envPassphraseUsed) {
      const pass2 = await promptPassphrase('Confirm vault passphrase: ');
      if (pass1 !== pass2) throw new Error('Passphrases do not match.');
    }
    await initVault({
      vaultPath: target,
      passphrase: pass1,
      size: String(flags.size || '50g'),
      importExisting: Boolean(flags['import-existing']),
    });
    return;
  }

  if (cmd === 'open') {
    const target = positional[1];
    if (!target) throw new Error('Usage: dsh-vault open <vault-path>');
    const pass = await promptPassphrase('Vault passphrase: ');
    await openVault({
      vaultPath: target,
      passphrase: pass,
      mode: flags.web ? 'web' : 'desktop',
      enableSidecar: !flags['no-sidecar'],
      enableMenubar: !flags['no-menubar'],
      lockOnSleep: !flags['no-lock-on-sleep'],
      guardAgentBash: !flags['no-rguard-bash'],
      enableWatchdog: !flags['no-watchdog'],
      sidecarPort: Number(flags.port || 43118),
      maxMemMB: Number(flags['max-mem-mb'] || 4096),
      maxDiskWriteMB: Number(flags['max-disk-write-mb'] || 2048),
      allowMaxGB: Number(flags['allow-max-gb'] || 24),
    });
    return;
  }

  if (cmd === 'plain') {
    await openPlain({
      mode: flags.web ? 'web' : 'desktop',
      enableSidecar: !flags['no-sidecar'],
      guardAgentBash: !flags['no-rguard-bash'],
      enableWatchdog: !flags['no-watchdog'],
      sidecarPort: Number(flags.port || 43118),
      maxMemMB: Number(flags['max-mem-mb'] || 4096),
      maxDiskWriteMB: Number(flags['max-disk-write-mb'] || 2048),
      allowMaxGB: Number(flags['allow-max-gb'] || 24),
    });
    return;
  }

  if (cmd === 'lock') {
    const target = positional[1];
    if (!target) throw new Error('Usage: dsh-vault lock <vault-path>');
    const bundlePath = normalizeBundlePath(target);
    const mountPoint = computeMountPoint(bundlePath);
    await unmountSparsebundle({ mountPoint, force: true });
    console.log(`[dsh-vault] Locked: ${bundlePath}`);
    return;
  }

  if (cmd === 'audit') {
    const auditScript = path.join(REPO_ROOT, 'packages', 'upgrade-audit', 'src', 'audit-config.mjs');
    execFileSync(process.execPath, [auditScript], { stdio: 'inherit' });
    return;
  }

  throw new Error(`Unknown command: ${cmd}`);
}

main().catch((err) => {
  console.error(`[dsh-vault] Error: ${err.message}`);
  process.exit(1);
});
