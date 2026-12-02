import { spawn } from 'node:child_process';
import path from 'node:path';
import { config } from '../config/env.js';
import { eventBus } from './logger.js';
import { redactSecrets, validateVerificationCommand } from './security.js';
import { ensureBeethovenTmpDirSync } from './tmpManager.js';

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
  tmpDir?: string;
  projectId?: string;
  taskId?: string;
  taskKey?: string;
}): Promise<VerificationSummary> {
  const timeoutMs = params.timeoutMs ?? config.verificationTimeoutMs;
  const trimmedCommands = params.commands.map((c) => c.trim()).filter(Boolean);
  const results: CommandVerificationResult[] = new Array(trimmedCommands.length);
  const runTag = Date.now().toString(36);

  // Group commands by their primary target subdirectory so independent stacks
  // (e.g. backend/, mobile/, panel/, web/) run IN PARALLEL across CPU cores,
  // while commands targeting the same directory run sequentially to avoid lock contention.
  const groupsByDir = new Map<string, Array<{ index: number; command: string }>>();
  for (let i = 0; i < trimmedCommands.length; i++) {
    const command = trimmedCommands[i];
    const policy = validateVerificationCommand(command, params.allowedPrefixes);
    const dirKey =
      policy.valid && policy.parsed && policy.parsed.steps.length > 0
        ? policy.parsed.steps[0].subdir || '.'
        : `__invalid_${i}`;
    const bucket = groupsByDir.get(dirKey) || [];
    bucket.push({ index: i, command });
    groupsByDir.set(dirKey, bucket);
  }

  const runSingleCommand = async (index: number, command: string): Promise<void> => {
    const cmdIndex = index + 1;
    const itemKey = `verify:${params.taskId || 'proj'}:${runTag}:${cmdIndex}`;

    const emitCmd = (
      status: 'running' | 'done' | 'error',
      extra: { exitCode?: number | null; durationMs?: number; output?: string; error?: string },
    ) => {
      eventBus.emitEvent({
        type: 'verification.command',
        projectId: params.projectId,
        taskId: params.taskId,
        payload: {
          itemKey,
          taskKey: params.taskKey,
          command,
          status,
          ...extra,
        },
      });
    };

    const policy = validateVerificationCommand(command, params.allowedPrefixes);
    if (!policy.valid || !policy.parsed) {
      results[index] = {
        command,
        passed: false,
        exitCode: null,
        stdout: '',
        stderr: '',
        durationMs: 0,
        policyRejected: true,
        error: policy.reason,
      };
      emitCmd('error', { exitCode: null, durationMs: 0, error: policy.reason });
      return;
    }

    emitCmd('running', { output: '' });

    const baseDir = path.resolve(params.workingDir);
    let combinedStdout = '';
    let combinedStderr = '';
    let totalDurationMs = 0;
    let lastExitCode: number | null = 0;
    let passed = true;
    let errorMsg: string | undefined;
    let lastEmitMs = 0;

    for (const step of policy.parsed.steps) {
      const effectiveCwd = step.subdir ? path.resolve(baseDir, step.subdir) : baseDir;
      if (effectiveCwd !== baseDir && !effectiveCwd.startsWith(baseDir + path.sep)) {
        passed = false;
        lastExitCode = null;
        errorMsg = `Resolved subdirectory escapes worktree: ${step.subdir}`;
        break;
      }
      const stepRes = await executeSafeCommand(
        step.command,
        effectiveCwd,
        timeoutMs,
        params.tmpDir,
        (liveOut) => {
          const now = Date.now();
          if (now - lastEmitMs < 600) return;
          lastEmitMs = now;
          const preview = [combinedStdout, liveOut].filter(Boolean).join('\n').slice(-3000);
          emitCmd('running', { output: redactSecrets(preview) });
        },
      );
      totalDurationMs += stepRes.durationMs;
      if (stepRes.stdout) combinedStdout += (combinedStdout ? '\n' : '') + stepRes.stdout;
      if (stepRes.stderr) combinedStderr += (combinedStderr ? '\n' : '') + stepRes.stderr;
      lastExitCode = stepRes.exitCode;
      if (!stepRes.passed) {
        passed = false;
        errorMsg = stepRes.error;
        break;
      }
    }

    const finalOut = [combinedStdout, combinedStderr].filter(Boolean).join('\n').slice(-4000);
    emitCmd(passed ? 'done' : 'error', {
      exitCode: lastExitCode,
      durationMs: totalDurationMs,
      output: finalOut,
      error: errorMsg,
    });

    results[index] = {
      command,
      passed,
      exitCode: lastExitCode,
      stdout: combinedStdout.slice(-64_000),
      stderr: combinedStderr.slice(-64_000),
      durationMs: totalDurationMs,
      error: errorMsg,
    };
  };

  await Promise.all(
    Array.from(groupsByDir.values()).map(async (group) => {
      for (const entry of group) {
        await runSingleCommand(entry.index, entry.command);
      }
    }),
  );

  const allPassed = results.every((r) => r.passed);
  if (results.length > 0) {
    const summaryLines = results.map((r) => {
      const header = `- \`${r.command}\`: ${r.passed ? 'PASS' : 'FAIL'} (exit=${r.exitCode}, ${Math.round(r.durationMs / 1000)}s)${
        r.error ? ` ERROR: ${r.error}` : ''
      }`;
      if (r.passed) {
        const tail = r.stdout.trim().split('\n').slice(-4).join('\n');
        return tail ? `${header}\n  ${tail}` : header;
      }
      const errTail = [r.stdout.slice(-1200), r.stderr.slice(-1200)].filter(Boolean).join('\n');
      return errTail ? `${header}\n${errTail}` : header;
    });
    eventBus.emitEvent({
      type: 'verification.summary',
      projectId: params.projectId,
      taskId: params.taskId,
      payload: {
        taskKey: params.taskKey,
        allPassed,
        summaryText: summaryLines.join('\n'),
      },
    });
  }

  return {
    allPassed,
    results,
  };
}

function executeSafeCommand(
  command: string,
  cwd: string,
  timeoutMs: number,
  customTmpDir?: string,
  onOutput?: (combinedTail: string) => void,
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

    const tmpDir = customTmpDir || ensureBeethovenTmpDirSync();
    const child = spawn(bin, args, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        CI: 'true',
        FLUTTER_SUPPRESS_ANALYTICS: 'true',
        DART_SUPPRESS_ANALYTICS: 'true',
        TMPDIR: tmpDir,
        TEMP: tmpDir,
        TMP: tmpDir,
      },
    });

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 3_000).unref();
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
      if (stdout.length > 64_000) stdout = stdout.slice(-64_000);
      if (onOutput) onOutput([stdout.slice(-2000), stderr.slice(-1000)].filter(Boolean).join('\n'));
    });

    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
      if (stderr.length > 64_000) stderr = stderr.slice(-64_000);
      if (onOutput) onOutput([stdout.slice(-2000), stderr.slice(-1000)].filter(Boolean).join('\n'));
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
