import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';

function runWithStdin(cmd, args, stdinText) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        reject(new Error(`${cmd} ${args.join(' ')} exited with code ${code}: ${stderr.trim() || stdout.trim()}`));
      }
    });
    if (stdinText !== undefined && stdinText !== null) {
      child.stdin.write(stdinText);
      child.stdin.end();
    }
  });
}

export function normalizeBundlePath(vaultPath) {
  const resolved = path.resolve(vaultPath);
  return resolved.endsWith('.sparsebundle') ? resolved : `${resolved}.sparsebundle`;
}

export function computeMountPoint(bundlePath) {
  const hash = crypto.createHash('sha256').update(bundlePath).digest('hex').slice(0, 12);
  const baseName = path.basename(bundlePath, '.sparsebundle').replace(/[^a-zA-Z0-9._-]/g, '_');
  const root = path.join(os.homedir(), 'Library', 'Caches', 'dsh-vault-mounts');
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  return path.join(root, `${baseName}-${hash}`);
}

function canonicalMountPoint(mountPoint) {
  try {
    return fs.realpathSync(mountPoint);
  } catch {
    return path.resolve(mountPoint);
  }
}

export function isMounted(mountPoint) {
  if (!fs.existsSync(mountPoint)) return false;
  const real = canonicalMountPoint(mountPoint);
  try {
    const out = execFileSync('mount', [], { encoding: 'utf8' });
    return out.includes(` on ${real} (`) || out.includes(` on ${mountPoint} (`);
  } catch {
    return false;
  }
}

export function hardenMountPoint(mountPoint) {
  // Disable Spotlight indexing on this volume
  const noIndex = path.join(mountPoint, '.metadata_never_index');
  if (!fs.existsSync(noIndex)) {
    fs.writeFileSync(noIndex, '', { mode: 0o600 });
  }
  // Exclude from Time Machine backups (best-effort)
  try {
    execFileSync('tmutil', ['addexclusion', mountPoint], { stdio: 'ignore' });
  } catch {
    // Non-fatal on environments without Time Machine configured
  }
}

export function ensureVaultLayout(mountPoint) {
  const dirs = ['workspace', 'dsh_home', 'electron_userdata', 'sidecar', 'tmp'];
  for (const d of dirs) {
    fs.mkdirSync(path.join(mountPoint, d), { recursive: true, mode: 0o700 });
  }
  hardenMountPoint(mountPoint);
  return {
    workspace: path.join(mountPoint, 'workspace'),
    dshHome: path.join(mountPoint, 'dsh_home'),
    electronUserData: path.join(mountPoint, 'electron_userdata'),
    sidecar: path.join(mountPoint, 'sidecar'),
    tmp: path.join(mountPoint, 'tmp'),
  };
}

export async function createSparsebundle({ vaultPath, passphrase, size = '50g', volumeName }) {
  if (process.platform !== 'darwin') {
    throw new Error('APFS sparsebundle creation is only supported on macOS (darwin).');
  }
  const bundlePath = normalizeBundlePath(vaultPath);
  if (fs.existsSync(bundlePath)) {
    throw new Error(`Vault already exists: ${bundlePath}`);
  }
  fs.mkdirSync(path.dirname(bundlePath), { recursive: true });
  const volName = volumeName || path.basename(bundlePath, '.sparsebundle');

  await runWithStdin(
    'hdiutil',
    [
      'create',
      '-type', 'SPARSEBUNDLE',
      '-encryption', 'AES-256',
      '-fs', 'APFS',
      '-volname', volName,
      '-size', size,
      '-stdinpass',
      bundlePath,
    ],
    `${passphrase}\n`
  );

  // Exclude the bundle file itself from Time Machine? No — encrypted bundle IS safe to back up,
  // only the unlocked mountpoint should be excluded.
  return bundlePath;
}

export async function mountSparsebundle({ bundlePath, mountPoint, passphrase }) {
  if (process.platform !== 'darwin') {
    throw new Error('APFS sparsebundle mounting is only supported on macOS (darwin).');
  }
  const resolvedBundle = normalizeBundlePath(bundlePath);
  if (!fs.existsSync(resolvedBundle)) {
    throw new Error(`Vault bundle not found: ${resolvedBundle}`);
  }
  fs.mkdirSync(mountPoint, { recursive: true, mode: 0o700 });
  fs.chmodSync(mountPoint, 0o700);

  if (isMounted(mountPoint)) {
    return ensureVaultLayout(mountPoint);
  }

  await runWithStdin(
    'hdiutil',
    [
      'attach',
      '-stdinpass',
      '-nobrowse',
      '-noautoopen',
      '-mountpoint', mountPoint,
      resolvedBundle,
    ],
    `${passphrase}\n`
  );

  return ensureVaultLayout(mountPoint);
}

function listOpenPids(mountPoint) {
  try {
    const out = execFileSync('lsof', ['+D', mountPoint, '-t'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return out
      .split(/\s+/)
      .map((s) => parseInt(s, 10))
      .filter((n) => Number.isFinite(n) && n > 0 && n !== process.pid);
  } catch {
    return [];
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export const ACTIVE_WORKSPACE_SYMLINK = path.join(os.homedir(), 'DSH-Vault-Active');

export function linkActiveWorkspace(workspacePath) {
  try {
    const st = fs.lstatSync(ACTIVE_WORKSPACE_SYMLINK);
    if (st.isSymbolicLink()) {
      fs.unlinkSync(ACTIVE_WORKSPACE_SYMLINK);
    } else {
      return null; // Never overwrite a real user directory/file
    }
  } catch {
    // Does not exist yet
  }
  try {
    fs.symlinkSync(workspacePath, ACTIVE_WORKSPACE_SYMLINK);
    return ACTIVE_WORKSPACE_SYMLINK;
  } catch {
    return null;
  }
}

export function unlinkActiveWorkspace() {
  try {
    const st = fs.lstatSync(ACTIVE_WORKSPACE_SYMLINK);
    if (st.isSymbolicLink()) {
      fs.unlinkSync(ACTIVE_WORKSPACE_SYMLINK);
    }
  } catch {
    // Already removed
  }
}

export async function unmountSparsebundle({ mountPoint, force = false }) {
  const real = canonicalMountPoint(mountPoint);
  unlinkActiveWorkspace();

  if (!isMounted(real)) {
    try { fs.rmdirSync(real); } catch {}
    return { detached: true, alreadyUnmounted: true };
  }

  // Fast path: try clean detach immediately (~150ms when app exited cleanly)
  if (!force) {
    try {
      execFileSync('hdiutil', ['detach', real], { stdio: ['ignore', 'pipe', 'pipe'] });
      try { fs.rmdirSync(real); } catch {}
      return { detached: true, alreadyUnmounted: false, killedLingeringPids: [] };
    } catch {
      // Resource busy — fall through to open-FD process cleanup
    }
  }

  // Terminate any lingering processes holding open file descriptors inside the vault
  const pids = listOpenPids(real);
  if (pids.length > 0) {
    for (const pid of pids) {
      try { process.kill(pid, 'SIGTERM'); } catch {}
    }
    await sleep(1000);
    const remaining = listOpenPids(real);
    for (const pid of remaining) {
      try { process.kill(pid, 'SIGKILL'); } catch {}
    }
    await sleep(250);
  }

  try {
    execFileSync('hdiutil', ['detach', ...(force ? ['-force'] : []), real], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    // Fallback to -force so the user NEVER leaves plaintext mounted on exit
    execFileSync('hdiutil', ['detach', '-force', real], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  }

  try { fs.rmdirSync(real); } catch {}
  return { detached: true, alreadyUnmounted: false, killedLingeringPids: pids };
}

export function listMountedVaults() {
  const root = path.join(os.homedir(), 'Library', 'Caches', 'dsh-vault-mounts');
  if (!fs.existsSync(root)) return [];
  const entries = fs.readdirSync(root);
  return entries
    .map((e) => path.join(root, e))
    .filter((mp) => isMounted(mp));
}
