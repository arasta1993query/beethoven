import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { query } from '../db/pool.js';
import { extractJsonObjectFromText } from '../adapters/genericCliAdapter.js';
import type { IAgentProviderAdapter } from '../adapters/types.js';
import {
  getProviderProfile,
  type ProviderCommandProfileRow,
  updateProviderProfile,
} from './providerProfileService.js';

const execFileAsync = promisify(execFile);

const FLAG_DRIFT_PATTERNS: RegExp[] = [
  /\b(?:unknown|unrecognized|invalid|unexpected)\s+(?:option|flag|argument|subcommand|command)\b/i,
  /\bflag provided but not defined\b/i,
  /\boption\s+['"`]?--?[a-z0-9-]+['"`]?\s+(?:is\s+)?(?:deprecated|removed|unknown|not recognized)/i,
  /\bno such option:\s*--?[a-z0-9-]+/i,
  /\berror:\s*unexpected argument\s+['"`]?--?[a-z0-9-]+/i,
];

export function detectCliFlagDriftError(stderr: string, stdout = ''): string | null {
  const combined = `${stderr || ''}\n${stdout || ''}`.trim();
  if (!combined) return null;
  for (const re of FLAG_DRIFT_PATTERNS) {
    const m = combined.match(re);
    if (m) {
      const line =
        combined
          .split('\n')
          .find((l) => re.test(l))
          ?.trim() || m[0];
      return `CLI flag/syntax drift detected: ${line.slice(0, 220)}`;
    }
  }
  return null;
}

export async function markProviderDrift(providerId: string, reason: string): Promise<void> {
  try {
    await query(
      `UPDATE provider_command_profiles
       SET profile_status = 'drift_detected',
           drift_reason = $1,
           updated_at = NOW()
       WHERE provider_id = $2`,
      [reason.slice(0, 500), providerId],
    );
  } catch {
    // non-fatal
  }
}

export async function dismissProviderDrift(providerId: string): Promise<ProviderCommandProfileRow | null> {
  await query(
    `UPDATE provider_command_profiles
     SET profile_status = 'verified',
         drift_reason = NULL,
         proposed_profile_json = NULL,
         dry_run_passed = 0,
         dry_run_output = NULL,
         last_verified_at = NOW(),
         updated_at = NOW()
     WHERE provider_id = $1`,
    [providerId],
  );
  return getProviderProfile(providerId);
}

async function collectCliHelp(binary: string): Promise<string> {
  const sections: string[] = [];
  const tryCmd = async (args: string[]) => {
    try {
      const { stdout, stderr } = await execFileAsync(binary, args, { timeout: 6_000 });
      const text = `${stdout || ''}\n${stderr || ''}`.trim();
      if (text) {
        sections.push(`=== ${binary} ${args.join(' ')} ===\n${text.slice(0, 4500)}`);
      }
    } catch (err: any) {
      const text = `${err?.stdout || ''}\n${err?.stderr || ''}`.trim();
      if (text) {
        sections.push(`=== ${binary} ${args.join(' ')} ===\n${text.slice(0, 4500)}`);
      }
    }
  };

  await tryCmd(['--help']);
  if (binary === 'codex') await tryCmd(['exec', '--help']);
  if (binary === 'opencode') await tryCmd(['run', '--help']);
  if (binary === 'claude') await tryCmd(['auth', '--help']);

  return sections.join('\n\n');
}

function splitSimpleArgs(cmd: string): string[] {
  const tokens: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur) {
        tokens.push(cur);
        cur = '';
      }
    } else {
      cur += ch;
    }
  }
  if (cur) tokens.push(cur);
  return tokens;
}

export async function runProfileDryRun(proposed: Record<string, any>): Promise<{
  passed: boolean;
  output: string;
}> {
  const logs: string[] = [];
  const binary = String(proposed.binary || '').trim();
  if (!binary) {
    return { passed: false, output: 'Proposed profile is missing "binary".' };
  }

  // 1. Verify version command
  const versionCmd = String(proposed.version_cmd || `${binary} --version`).trim();
  const vTokens = splitSimpleArgs(versionCmd);
  try {
    const { stdout } = await execFileAsync(vTokens[0] || binary, vTokens.slice(1), {
      timeout: 8_000,
    });
    logs.push(`✓ Version check (${versionCmd}): ${stdout.trim().split('\n')[0]}`);
  } catch (err: any) {
    logs.push(`✗ Version check failed (${versionCmd}): ${err?.message || 'exit non-zero'}`);
    return { passed: false, output: logs.join('\n') };
  }

  // 2. Verify read-only / headless template in an isolated empty temp directory
  const rawTemplate = String(
    proposed.run_readonly_template || proposed.run_headless_template || '',
  ).trim();
  if (!rawTemplate) {
    logs.push('✗ Missing run_readonly_template and run_headless_template.');
    return { passed: false, output: logs.join('\n') };
  }

  // Strip optional placeholders like --model {{model}}, --effort {{effort}}, -c model_reasoning_effort={{effort}}
  const cleanedTemplate = rawTemplate
    .replace(/(?:--model|-m)\s+\{\{model\}\}/g, '')
    .replace(/--effort\s+\{\{effort\}\}/g, '')
    .replace(/-c\s+model_reasoning_effort=\{\{effort\}\}/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  const dryPrompt = 'Reply with exactly: BEETHOVEN_DRY_RUN_OK';
  const rawTokens = splitSimpleArgs(cleanedTemplate);
  const bin = rawTokens[0] || binary;
  let substituted = false;
  const args = rawTokens.slice(1).map((tok) => {
    if (tok.includes('{{prompt}}')) {
      substituted = true;
      return tok.replace('{{prompt}}', dryPrompt);
    }
    return tok;
  });

  const promptMode = proposed.prompt_mode === 'stdin' ? 'stdin' : 'arg';
  if (promptMode === 'arg' && !substituted) {
    args.push(dryPrompt);
    substituted = true;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'beethoven-dryrun-'));
  try {
    // Initialize an empty git repo in the dry-run temp dir so git-aware CLIs (e.g. codex, aider) pass trusted-repo checks
    await execFileAsync('git', ['init', '-q'], { cwd: tmpDir, timeout: 5_000 }).catch(() => {});
    const res = await new Promise<{ code: number | null; stdout: string; stderr: string }>(
      (resolve) => {
        let stdout = '';
        let stderr = '';
        const child = spawn(bin, args, {
          cwd: tmpDir,
          env: { ...process.env, CI: 'true' },
          stdio: ['pipe', 'pipe', 'pipe'],
        });
        if (!substituted) {
          child.stdin.write(dryPrompt, 'utf8');
        }
        child.stdin.end();
        const timer = setTimeout(() => {
          try {
            child.kill('SIGTERM');
          } catch {
            // ignore
          }
          resolve({ code: null, stdout, stderr: `${stderr}\n[Dry-run timed out after 30s]` });
        }, 30_000);
        child.stdout.on('data', (c: Buffer) => (stdout += c.toString('utf8')));
        child.stderr.on('data', (c: Buffer) => (stderr += c.toString('utf8')));
        child.on('error', (err) => {
          clearTimeout(timer);
          resolve({ code: 1, stdout, stderr: err.message });
        });
        child.on('close', (code) => {
          clearTimeout(timer);
          resolve({ code, stdout, stderr });
        });
      },
    );

    const flagErr = detectCliFlagDriftError(res.stderr, res.stdout);
    if (res.code === 0 && !flagErr) {
      logs.push(`✓ Dry-run succeeded (exit 0) using: ${cleanedTemplate}`);
      if (res.stdout.trim()) {
        logs.push(`Output preview: ${res.stdout.trim().slice(0, 300)}`);
      }
      return { passed: true, output: logs.join('\n') };
    }
    logs.push(
      `✗ Dry-run failed (exit ${res.code ?? 'timeout'}): ${flagErr || res.stderr.trim().slice(0, 300) || res.stdout.trim().slice(0, 300)}`,
    );
    return { passed: false, output: logs.join('\n') };
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

export async function repairProviderProfileWithAdapter(params: {
  providerId: string;
  adapter: IAgentProviderAdapter;
  workingDir: string;
}): Promise<{
  proposedProfile: Record<string, unknown>;
  dryRunPassed: boolean;
  dryRunOutput: string;
}> {
  const current = await getProviderProfile(params.providerId);
  if (!current) {
    throw new Error(`Provider profile "${params.providerId}" not found`);
  }

  const helpText = await collectCliHelp(current.binary);
  const prompt = [
    `You are repairing a Beethoven CLI Provider Command Profile after a CLI version update or flag syntax error.`,
    `Provider ID: ${current.provider_id} (${current.display_name})`,
    `Drift Reason: ${(current as any).drift_reason || 'Manual verification / repair requested'}`,
    '',
    'CURRENT STORED PROFILE:',
    JSON.stringify(
      {
        display_name: current.display_name,
        binary: current.binary,
        install_cmd: current.install_cmd,
        version_cmd: current.version_cmd,
        auth_check_cmd: current.auth_check_cmd,
        auth_logged_in_regex: current.auth_logged_in_regex,
        login_cmd: current.login_cmd,
        logout_cmd: current.logout_cmd,
        run_headless_template: current.run_headless_template,
        run_readonly_template: current.run_readonly_template,
        run_json_schema_template: current.run_json_schema_template,
        resume_session_template: current.resume_session_template,
        list_models_cmd: current.list_models_cmd,
        quota_check_cmd: current.quota_check_cmd,
        output_format: current.output_format,
        prompt_mode: current.prompt_mode,
      },
      null,
      2,
    ),
    ...(helpText ? ['', 'FRESH LOCAL CLI --help OUTPUT:', helpText] : []),
    '',
    'Verify EVERY flag against the fresh --help output above, fix any broken/deprecated/renamed flags, and return ONLY the updated JSON object with the exact same keys.',
  ].join('\n');

  const result = await params.adapter.run({
    workingDir: params.workingDir,
    prompt,
    readOnly: true,
    effort: 'low',
    timeoutMs: 120_000,
  });

  if (result.status !== 'succeeded') {
    throw new Error(result.errorMessage || `Repair agent failed (${result.status})`);
  }

  const proposed = extractJsonObjectFromText(result.textOutput) as Record<string, unknown> | undefined;
  if (!proposed || typeof proposed !== 'object') {
    throw new Error('Repair agent did not return a valid JSON profile.');
  }

  const dryRun = await runProfileDryRun(proposed);

  await query(
    `UPDATE provider_command_profiles
     SET proposed_profile_json = $1::jsonb,
         dry_run_passed = $2,
         dry_run_output = $3,
         updated_at = NOW()
     WHERE provider_id = $4`,
    [JSON.stringify(proposed), dryRun.passed ? 1 : 0, dryRun.output, params.providerId],
  );

  return {
    proposedProfile: proposed,
    dryRunPassed: dryRun.passed,
    dryRunOutput: dryRun.output,
  };
}

export async function applyProposedProviderProfile(
  providerId: string,
): Promise<ProviderCommandProfileRow | null> {
  const current = (await getProviderProfile(providerId)) as
    | (ProviderCommandProfileRow & { proposed_profile_json?: Record<string, any> | null })
    | null;
  if (!current || !current.proposed_profile_json) {
    throw new Error('No proposed repair profile found for this provider.');
  }

  const p = current.proposed_profile_json;
  await updateProviderProfile(providerId, {
    display_name: p.display_name,
    binary: p.binary,
    install_cmd: p.install_cmd,
    version_cmd: p.version_cmd,
    auth_check_cmd: p.auth_check_cmd,
    auth_logged_in_regex: p.auth_logged_in_regex,
    login_cmd: p.login_cmd,
    logout_cmd: p.logout_cmd,
    run_headless_template: p.run_headless_template,
    run_readonly_template: p.run_readonly_template,
    run_json_schema_template: p.run_json_schema_template,
    resume_session_template: p.resume_session_template,
    list_models_cmd: p.list_models_cmd,
    quota_check_cmd: p.quota_check_cmd,
    output_format: p.output_format,
    prompt_mode: p.prompt_mode,
  });

  await query(
    `UPDATE provider_command_profiles
     SET profile_status = 'verified',
         drift_reason = NULL,
         proposed_profile_json = NULL,
         dry_run_passed = 0,
         dry_run_output = NULL,
         last_verified_at = NOW(),
         updated_at = NOW()
     WHERE provider_id = $1`,
    [providerId],
  );

  return getProviderProfile(providerId);
}
