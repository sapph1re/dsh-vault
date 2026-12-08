#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const PIN_PATH = path.join(REPO_ROOT, 'pinned-dsh-version.json');

async function ghJson(url) {
  const headers = { 'User-Agent': 'dsh-vault-upgrade-auditor' };
  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }
  try {
    const res = await fetch(url, { headers });
    if (!res.ok) throw new Error(`GitHub API ${res.status} for ${url}`);
    return await res.json();
  } catch {
    // Fallback to curl (respects macOS system/env proxy settings automatically)
    const args = ['-sfL', '-H', 'User-Agent: dsh-vault-upgrade-auditor'];
    if (process.env.GITHUB_TOKEN) {
      args.push('-H', `Authorization: Bearer ${process.env.GITHUB_TOKEN}`);
    }
    args.push(url);
    const out = execFileSync('curl', args, { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 });
    return JSON.parse(out);
  }
}

export async function checkUpstream() {
  const pin = JSON.parse(fs.readFileSync(PIN_PATH, 'utf8'));
  const repo = pin.upstreamRepo || 'deepseek-ai/deepseek-harness';
  const releases = await ghJson(`https://api.github.com/repos/${repo}/releases?per_page=3`);
  const latest = releases[0];
  const latestTag = latest?.tag_name || '';
  const latestVersion = latestTag.replace(/^dsh-v/, '');
  const hasUpdate = latestVersion && latestVersion !== pin.pinnedVersion;

  let upgradeGuides = [];
  if (latestVersion) {
    try {
      const items = await ghJson(
        `https://api.github.com/repos/${repo}/contents/docs/upgrade-guide/v${latestVersion}`
      );
      if (Array.isArray(items)) {
        upgradeGuides = items
          .map((x) => x.name)
          .filter((n) => !n.endsWith('.yaml') && !n.endsWith('.zh.md'));
      }
    } catch {
      // Some alpha releases may not have an upgrade-guide folder yet
    }
  }

  return {
    repo,
    pinnedVersion: pin.pinnedVersion,
    latestTag,
    latestVersion,
    publishedAt: latest?.published_at || null,
    hasUpdate,
    upgradeGuides,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  checkUpstream()
    .then((report) => {
      if (process.argv.includes('--json')) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        console.log(`[upstream] Pinned: ${report.pinnedVersion} | Latest: ${report.latestVersion} (${report.publishedAt?.slice(0, 10) || '?'})`);
        console.log(`[upstream] Update available: ${report.hasUpdate ? 'YES' : 'no'}`);
        if (report.upgradeGuides.length) {
          console.log(`[upstream] Upgrade guides (${report.upgradeGuides.length}): ${report.upgradeGuides.join(', ')}`);
        }
      }
    })
    .catch((err) => {
      console.error(`[upstream] Error: ${err.message}`);
      process.exit(1);
    });
}
