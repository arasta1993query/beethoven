import { spawn } from 'node:child_process';
import path from 'node:path';
import { config } from '../config/env.js';
import { redactSecrets, validateVerificationCommand } from './security.js';

export interface CommandVerificationResult {
  command: string;
  passed: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  policyRejected?: boolean;
  error?: string;
}

export interface VerificationSummary {
  allPassed: boolean;
  results: CommandVerificationResult[];
}

export async function runVerificationCommands(params: {
  workingDir: string;
  commands: string[];
  allowedPrefixes: string[];
  timeoutMs?: number;
}): Promise<VerificationSummary> {
  const timeoutMs = params.timeoutMs ?? config.verificationTimeoutMs;
  const results: CommandVerificationResult[] = [];

  for (const rawCommand of params.commands) {
    const command = rawCommand.trim();
    if (!command) continue;

    const policy = validateVerificationCommand(command, params.allowedPrefixes);
    if (!policy.valid || !policy.parsed) {
      results.push({
        command,
        passed: false,
        exitCode: null,
        stdout: '',
        stderr: '',
        durationMs: 0,
        policyRejected: true,
        error: policy.reason,
      });
      continue;
    }

    const baseDir = path.resolve(params.workingDir);
    const effectiveCwd = policy.parsed.subdir
      ? path.resolve(baseDir, policy.parsed.subdir)
      : baseDir;
    if (effectiveCwd !== baseDir && !effectiveCwd.startsWith(baseDir + path.sep)) {
      results.push({
        command,
        passed: false,
        exitCode: null,
        stdout: '',
        stderr: '',
        durationMs: 0,
        policyRejected: true,
        error: `Resolved subdirectory escapes worktree: ${policy.parsed.subdir}`,
      });
      continue;
    }

    const result = await executeSafeCommand(policy.parsed.command, effectiveCwd, timeoutMs);
    results.push({ ...result, command });
  }

  return {
    allPassed: results.every((r) => r.passed),
    results,
  };
}

function executeSafeCommand(
  command: string,
  cwd: string,
  timeoutMs: number,
): Promise<CommandVerificationResult> {
  const startedAt = Date.now();
  // Split command safely without shell metacharacters (already validated by policy)
  const parts = tokenizeCommand(command);
  const bin = parts[0];
  const args = parts.slice(1);

  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const child = spawn(bin, args, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, CI: 'true' },
    });

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 3_000).unref();
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
      if (stdout.length > 64_000) stdout = stdout.slice(-64_000);
    });

    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
      if (stderr.length > 64_000) stderr = stderr.slice(-64_000);
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({
        command,
        passed: false,
        exitCode: null,
        stdout: redactSecrets(stdout),
        stderr: redactSecrets(stderr),
        durationMs: Date.now() - startedAt,
        error: err.message,
      });
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({
        command,
        passed: !timedOut && code === 0,
        exitCode: code,
        stdout: redactSecrets(stdout),
        stderr: redactSecrets(stderr),
        durationMs: Date.now() - startedAt,
        error: timedOut ? `Timed out after ${timeoutMs}ms` : undefined,
      });
    });
  });
}

function tokenizeCommand(cmd: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = '';
      }
    } else {
      current += ch;
    }
  }
  if (current) tokens.push(current);
  return tokens;
}
