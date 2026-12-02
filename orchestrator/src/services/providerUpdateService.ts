import { spawn } from 'node:child_process';
import { query } from '../db/pool.js';
import { notificationService } from '../notifications/notificationService.js';
import { eventBus, logger } from './logger.js';
import {
  ensureBuiltinProviderProfiles,
  getProviderProfile,
  listProviderProfiles,
} from './providerProfileService.js';

const NPM_PACKAGE_BY_PROVIDER: Record<string, string> = {
  claude: '@anthropic-ai/claude-code',
  codex: '@openai/codex',
  gemini: '@google/gemini-cli',
  opencode: 'opencode-ai',
};

export function extractSemver(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const m = raw.match(/\b(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/);
  return m ? m[1] : null;
}

export function compareSemver(a: string, b: string): number {
  const parse = (v: string) =>
    v
      .split('-')[0]
      .split('.')
      .map((n) => Number.parseInt(n, 10) || 0);
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) {
      return (pa[i] || 0) > (pb[i] || 0) ? 1 : -1;
    }
  }
  return 0;
}

function extractNpmPackageFromInstallCmd(installCmd: string | null | undefined): string | null {
  if (!installCmd) return null;
  const m = installCmd.match(/npm\s+(?:i|install)\s+(?:-g|--global)\s+([^\s;|&]+)/i);
  return m ? m[1].replace(/@latest$/, '') : null;
}

async function fetchNpmLatestVersion(pkgName: string): Promise<string | null> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6_000);
    const res = await fetch(`https://registry.npmjs.org/${encodeURIComponent(pkgName)}/latest`, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const data = (await res.json()) as { version?: string };
    return typeof data.version === 'string' ? data.version.trim() : null;
  } catch {
    return null;
  }
}

async function fetchAntigravityLatestVersion(): Promise<string | null> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6_000);
    const res = await fetch('https://antigravity.google/docs/changelog.md', {
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const text = await res.text();
    const cliSectionIdx = text.indexOf('## Antigravity CLI');
    if (cliSectionIdx < 0) return null;
    const slice = text.slice(cliSectionIdx, cliSectionIdx + 2000);
    return extractSemver(slice);
  } catch {
    return null;
  }
}

export interface ProviderUpdateCheckItem {
  providerId: string;
  displayName: string;
  installedVersion: string | null;
  latestVersion: string | null;
  updateAvailable: boolean;
}

export async function checkAllProviderUpdates(options?: {
  notifyOnNewUpdate?: boolean;
}): Promise<ProviderUpdateCheckItem[]> {
  await ensureBuiltinProviderProfiles();
  const profiles = await listProviderProfiles();
  const results: ProviderUpdateCheckItem[] = [];

  for (const p of profiles) {
    const installed = extractSemver(p.detected_cli_version);
    if (!installed) {
      results.push({
        providerId: p.provider_id,
        displayName: p.display_name,
        installedVersion: null,
        latestVersion: null,
        updateAvailable: false,
      });
      continue;
    }

    let latest: string | null = null;
    const npmPkg =
      NPM_PACKAGE_BY_PROVIDER[p.provider_id] || extractNpmPackageFromInstallCmd(p.install_cmd);
    if (npmPkg) {
      latest = await fetchNpmLatestVersion(npmPkg);
    } else if (p.provider_id === 'antigravity') {
      latest = await fetchAntigravityLatestVersion();
    }

    const updateAvailable = Boolean(latest && compareSemver(latest, installed) > 0);
    const prevLatest = (p as any).latest_available_version || null;

    await query(
      `UPDATE provider_command_profiles
       SET latest_available_version = $1,
           update_available = $2,
           last_update_check_at = NOW(),
           updated_at = NOW()
       WHERE provider_id = $3`,
      [latest, updateAvailable ? 1 : 0, p.provider_id],
    ).catch(() => {});

    if (updateAvailable && latest && options?.notifyOnNewUpdate && prevLatest !== latest) {
      await notificationService
        .notify({
          eventType: 'provider_update_available',
          severity: 'info',
          title: `⬆ Update available for ${p.display_name} (${installed} → ${latest})`,
          message: `A newer CLI release (${latest}) is available for ${p.display_name}. Open Global Settings → AI CLI Providers and click "Update CLI" to upgrade and auto-verify commands.`,
        })
        .catch(() => {});
    }

    results.push({
      providerId: p.provider_id,
      displayName: p.display_name,
      installedVersion: installed,
      latestVersion: latest,
      updateAvailable,
    });
  }

  logger.info(
    { checked: results.length, updatesAvailable: results.filter((r) => r.updateAvailable).length },
    'Provider CLI update check completed',
  );
  return results;
}

export async function runProviderCliUpdate(providerId: string): Promise<{
  ok: boolean;
  exitCode: number | null;
  output: string;
  durationMs: number;
  updateCommand: string | null;
}> {
  const profile = await getProviderProfile(providerId);
  if (!profile) {
    return {
      ok: false,
      exitCode: 1,
      output: `Provider "${providerId}" not found.`,
      durationMs: 0,
      updateCommand: null,
    };
  }

  let updateCommand: string | null = null;
  if (providerId === 'claude') {
    updateCommand = 'claude update';
  } else if (providerId === 'antigravity') {
    updateCommand = 'agy update';
  } else {
    updateCommand = profile.install_cmd?.trim() || null;
  }

  // If using `npm install -g` and global npm prefix is not writable (e.g. /usr/local),
  // install into ~/.local so non-root users never hit EACCES.
  if (updateCommand && /\bnpm\s+(?:i|install)\s+(?:-g|--global)\b/i.test(updateCommand)) {
    updateCommand = `if [ -w "$(npm prefix -g 2>/dev/null || echo /nonexistent)" ]; then ${updateCommand}; else ${updateCommand.replace(/\bnpm\s+(?:i|install)\s+(?:-g|--global)\b/i, 'npm install -g --prefix "$HOME/.local"')}; fi`;
  }

  if (!updateCommand) {
    return {
      ok: false,
      exitCode: 1,
      output: `No update/install command configured for ${profile.display_name}.`,
      durationMs: 0,
      updateCommand: null,
    };
  }

  const startedAt = Date.now();
  return new Promise((resolve) => {
    let output = `$ ${updateCommand}\n`;
    const child = spawn('bash', ['-lc', updateCommand], {
      env: { ...process.env, CI: 'true' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const onChunk = (buf: Buffer) => {
      const chunk = buf.toString('utf8');
      output += chunk;
      eventBus.emitEvent({
        type: 'provider.install.output',
        payload: { providerId, chunk },
      });
    };

    child.stdout.on('data', onChunk);
    child.stderr.on('data', onChunk);

    const timer = setTimeout(() => {
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      resolve({
        ok: false,
        exitCode: null,
        output: `${output}\n[Update timed out after 5 minutes]`,
        durationMs: Date.now() - startedAt,
        updateCommand,
      });
    }, 5 * 60 * 1000);

    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({
        ok: false,
        exitCode: null,
        output: `${output}\n${err.message}`,
        durationMs: Date.now() - startedAt,
        updateCommand,
      });
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({
        ok: code === 0,
        exitCode: code,
        output,
        durationMs: Date.now() - startedAt,
        updateCommand,
      });
    });
  });
}
