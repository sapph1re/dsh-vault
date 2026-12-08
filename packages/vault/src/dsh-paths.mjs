import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export const DEFAULT_APP_PATH = '/Applications/DeepSeek Harness.app';

export function resolveDshInstallation(overrideAppPath = process.env.DSH_APP_PATH) {
  const appPath = overrideAppPath || DEFAULT_APP_PATH;
  const exists = fs.existsSync(appPath);
  const electronBin = path.join(appPath, 'Contents', 'MacOS', 'DeepSeek Harness');
  const cliBin = path.join(appPath, 'Contents', 'Resources', 'runtime', 'cli', 'bin', 'dsh');
  const infoPlist = path.join(appPath, 'Contents', 'Info.plist');

  let version = null;
  if (fs.existsSync(infoPlist) && process.platform === 'darwin') {
    try {
      version = execFileSync(
        'defaults',
        ['read', infoPlist, 'CFBundleShortVersionString'],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
      ).trim();
    } catch {
      version = null;
    }
  }

  return {
    appPath,
    exists,
    electronBin: fs.existsSync(electronBin) ? electronBin : null,
    cliBin: fs.existsSync(cliBin) ? cliBin : null,
    version,
  };
}
