import { spawn, execFile } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { config } from '../config/env.js';
import { redactSecrets } from '../services/security.js';
import { ensureBeethovenTmpDirSync } from '../services/tmpManager.js';
import {
  type AgentExecutionResult,
  type AgentRunOptions,
  type CliAuthStatus,
  type ICodexAdapter,
  classifyAgentError,
} from './types.js';

const execFileAsync = promisify(execFile);

/**
 * Dynamically discovers installed developer SDK cache directories (Flutter, Dart pub-cache,
 * .NET NuGet, npm/pnpm/yarn, Gradle, Cargo, Go) plus Beethoven's NVMe TMPDIR so Codex's
 * `workspace-write` sandbox can run builds/tests directly without copying 2GB SDKs into /tmp.
 */
function detectWritableSdkCacheDirs(): string[] {
  const home = os.homedir();
  const candidates = new Set<string>([
    ensureBeethovenTmpDirSync(),
    process.env.PUB_CACHE || path.join(home, '.pub-cache'),
    process.env.NUGET_PACKAGES || path.join(home, '.nuget'),
    path.join(home, '.dotnet'),
    path.join(home, '.npm'),
    path.join(home, '.cache', 'pnpm'),
    path.join(home, '.cache', 'yarn'),
    process.env.GRADLE_USER_HOME || path.join(home, '.gradle'),
    path.join(home, '.config', 'flutter'),
    path.join(home, '.flutter-devtools'),
    process.env.CARGO_HOME || path.join(home, '.cargo'),
    path.join(home, 'go', 'pkg'),
  ]);

  // Dynamically locate Flutter SDK's bin/cache and flutter_tools/gradle from PATH or FLUTTER_ROOT
  if (process.env.FLUTTER_ROOT) {
    candidates.add(path.join(process.env.FLUTTER_ROOT, 'bin', 'cache'));
    candidates.add(path.join(process.env.FLUTTER_ROOT, 'packages', 'flutter_tools', 'gradle'));
  }
  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    const flutterBin = path.join(dir, 'flutter');
    try {
      if (fsSync.existsSync(flutterBin)) {
        const realBin = fsSync.realpathSync(flutterBin);
        const flutterRoot = path.dirname(path.dirname(realBin));
        candidates.add(path.join(flutterRoot, 'bin', 'cache'));
        candidates.add(path.join(flutterRoot, 'packages', 'flutter_tools', 'gradle'));
      }
    } catch {
      // ignore
    }
  }

  const existing: string[] = [];
  for (const dir of candidates) {
    try {
      if (dir && fsSync.existsSync(dir)) {
        existing.push(dir);
      }
    } catch {
      // ignore
    }
  }
  return existing;
}

function formatTomlStringArray(items: string[]): string {
  return `[${items.map((s) => JSON.stringify(s)).join(',')}]`;
}

interface CodexQuotaCheck {
  exhausted: boolean;
  resetsAt?: number;
  usedPercent?: number;
  creditBalance?: string;
}

/**
 * Inspects Codex CLI's local session rollout JSONL under ~/.codex/sessions/YYYY/MM/DD
 * to read the authoritative `rate_limits` telemetry (which `codex exec --json` does not emit to stdout).
 * Blocks Codex immediately when the 5-hour (or 7-day) included quota hits 100% so paid credits are never consumed.
 */
async function checkCodexIncludedQuota(
  threadId?: string,
  minEventTimestampMs = 0,
): Promise<CodexQuotaCheck> {
  try {
    const sessionsRoot = path.join(os.homedir(), '.codex', 'sessions');
    const now = new Date();
    const candidateDirs: string[] = [];
    for (const dayOffset of [0, -1]) {
      const d = new Date(now.getTime() + dayOffset * 86_400_000);
      const y = String(d.getFullYear());
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      candidateDirs.push(path.join(sessionsRoot, y, m, day));
    }

    let targetFile: string | null = null;
    let latestMtime = 0;

    for (const dir of candidateDirs) {
      let entries: string[];
      try {
        entries = await fs.readdir(dir);
      } catch {
        continue;
      }
      for (const name of entries) {
        if (!name.endsWith('.jsonl')) continue;
        const full = path.join(dir, name);
        if (threadId && name.includes(threadId)) {
          targetFile = full;
          break;
        }
        if (!threadId) {
          try {
            const st = await fs.stat(full);
            if (st.mtimeMs > latestMtime) {
              latestMtime = st.mtimeMs;
              targetFile = full;
            }
          } catch {
            // ignore
          }
        }
      }
      if (threadId && targetFile) break;
    }

    if (!targetFile) return { exhausted: false };

    const fh = await fs.open(targetFile, 'r');
    try {
      const st = await fh.stat();
      const readLen = Math.min(st.size, 96 * 1024);
      const buf = Buffer.alloc(readLen);
      await fh.read(buf, 0, readLen, Math.max(0, st.size - readLen));
      const lines = buf.toString('utf8').split('\n').reverse();

      for (const line of lines) {
        if (!line.includes('rate_limits')) continue;
        try {
          const obj = JSON.parse(line) as any;
          if (minEventTimestampMs > 0 && typeof obj?.timestamp === 'string') {
            const evtMs = Date.parse(obj.timestamp);
            if (Number.isFinite(evtMs) && evtMs < minEventTimestampMs) {
              // Ignore stale rate_limits from before the current run (e.g. user manually reset quota!)
              continue;
            }
          }
          const rl = obj?.payload?.rate_limits;
          if (!rl) continue;
          const primary = rl.primary;
          const secondary = rl.secondary;
          const balance = rl.credits?.balance ? String(rl.credits.balance) : undefined;
          const nowSec = Math.floor(Date.now() / 1000);

          if (
            primary &&
            typeof primary.used_percent === 'number' &&
            primary.used_percent >= 100 &&
            typeof primary.resets_at === 'number' &&
            primary.resets_at > nowSec
          ) {
            return {
              exhausted: true,
              resetsAt: primary.resets_at,
              usedPercent: primary.used_percent,
              creditBalance: balance,
            };
          }
          if (
            secondary &&
            typeof secondary.used_percent === 'number' &&
            secondary.used_percent >= 100 &&
            typeof secondary.resets_at === 'number' &&
            secondary.resets_at > nowSec
          ) {
            return {
              exhausted: true,
              resetsAt: secondary.resets_at,
              usedPercent: secondary.used_percent,
              creditBalance: balance,
            };
          }
          return { exhausted: false, usedPercent: primary?.used_percent, creditBalance: balance };
        } catch {
          // continue
        }
      }
    } finally {
      await fh.close();
    }
  } catch {
    // Non-fatal; never crash adapter if session dir is inaccessible
  }
  return { exhausted: false };
}

export class CodexCliAdapter implements ICodexAdapter {
  private readonly binaryPath: string;

  constructor(binaryPath?: string) {
    this.binaryPath = binaryPath || config.codexCliPath;
  }

  private buildEnv(customTmpDir?: string, extraEnv?: Record<string, string>): NodeJS.ProcessEnv {
    const tmpDir = customTmpDir || ensureBeethovenTmpDirSync();
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      CI: 'true',
      FLUTTER_SUPPRESS_ANALYTICS: 'true',
      DART_SUPPRESS_ANALYTICS: 'true',
      TMPDIR: tmpDir,
      TEMP: tmpDir,
      TMP: tmpDir,
      ...(extraEnv || {}),
    };
    // Never leak Beethoven admin credentials to spawned agents
    delete env.BEETHOVEN_API_TOKEN;
    delete env.DASHBOARD_ADMIN_PASSWORD;
    delete env.DASHBOARD_ADMIN_USER;
    // Never automatically switch to paid API billing unless explicitly opted in.
    if (!config.useOpenAiApiKey) {
      delete env.OPENAI_API_KEY;
    } else if (config.openAiApiKey) {
      env.OPENAI_API_KEY = config.openAiApiKey;
    }
    return env;
  }

  async checkAuthStatus(): Promise<CliAuthStatus> {
    try {
      const { stdout: verOut } = await execFileAsync(this.binaryPath, ['--version'], {
        timeout: 10_000,
        env: this.buildEnv(),
      });
      const version = verOut.trim().split('\n')[0] || 'unknown';

      const { stdout: loginOut, stderr: loginErr } = await execFileAsync(
        this.binaryPath,
        ['login', 'status'],
        {
          timeout: 10_000,
          env: this.buildEnv(),
        },
      );
      const combined = `${loginOut}\n${loginErr}`.trim();
      const loggedIn = /logged\s+in/i.test(combined);
      const apiKeyActive = config.useOpenAiApiKey && Boolean(config.openAiApiKey);
      return {
        available: true,
        authenticated: loggedIn || apiKeyActive,
        method: apiKeyActive
          ? 'api_key (opt-in)'
          : loggedIn
            ? 'chatgpt_subscription'
            : 'none',
        version,
        binaryPath: this.binaryPath,
        details: combined || 'Checked via `codex login status`',
      };
    } catch (err) {
      return {
        available: false,
        authenticated: false,
        method: 'none',
        version: 'unknown',
        binaryPath: this.binaryPath,
        details: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async run(options: AgentRunOptions): Promise<AgentExecutionResult> {
    const startedAt = Date.now();
    const timeoutMs = options.timeoutMs ?? config.agentTimeoutMs;
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'beethoven-codex-'));
    const lastMessageFile = path.join(tmpDir, 'last-message.txt');
    const schemaFile = path.join(tmpDir, 'schema.json');

    const args: string[] = ['exec'];
    const model = options.model || config.defaultCodexModel;
    const writableCacheDirs = options.readOnly
      ? []
      : Array.from(
          new Set([
            ...detectWritableSdkCacheDirs(),
            ...(options.tmpDir ? [options.tmpDir] : []),
          ]),
        );

    if (options.resumeSessionId) {
      args.push('resume', '--json', '-o', lastMessageFile);
      if (!options.readOnly) {
        args.push(
          '-c',
          'sandbox_mode="workspace-write"',
          '-c',
          'approval_policy="never"',
          '-c',
          'sandbox_workspace_write.network_access=true',
        );
        if (writableCacheDirs.length > 0) {
          args.push(
            '-c',
            `sandbox_workspace_write.writable_roots=${formatTomlStringArray(writableCacheDirs)}`,
          );
        }
      }
      if (options.effort && ['low', 'medium', 'high'].includes(options.effort)) {
        args.push('-c', `model_reasoning_effort="${options.effort}"`);
      }
      if (model) args.push('-m', model);
      if (options.jsonSchema) {
        await fs.writeFile(schemaFile, JSON.stringify(options.jsonSchema), 'utf8');
        args.push('--output-schema', schemaFile);
      }
      // Pass '-' so Codex reads the prompt from stdin (avoids Linux spawn E2BIG on large prompts)
      args.push(options.resumeSessionId, '-');
    } else {
      args.push('--json', '-C', options.workingDir, '-o', lastMessageFile);
      if (options.readOnly) {
        args.push('-s', 'read-only');
      } else {
        // --approve-for-me automatically enables the workspace-write sandbox
        args.push('--approve-for-me', '-c', 'sandbox_workspace_write.network_access=true');
        if (writableCacheDirs.length > 0) {
          args.push(
            '-c',
            `sandbox_workspace_write.writable_roots=${formatTomlStringArray(writableCacheDirs)}`,
          );
        }
      }
      if (options.effort && ['low', 'medium', 'high'].includes(options.effort)) {
        args.push('-c', `model_reasoning_effort="${options.effort}"`);
      }
      if (model) args.push('-m', model);
      if (options.jsonSchema) {
        await fs.writeFile(schemaFile, JSON.stringify(options.jsonSchema), 'utf8');
        args.push('--output-schema', schemaFile);
      }
      args.push('-');
    }

    return new Promise<AgentExecutionResult>((resolve) => {
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      let overageBlocked = false;
      let overageResetsAt: number | undefined;
      let overageBalance: string | undefined;
      let settled = false;
      let detectedSessionId: string | undefined = options.resumeSessionId;

      const child = spawn(this.binaryPath, args, {
        cwd: options.workingDir,
        env: this.buildEnv(options.tmpDir, options.extraEnv),
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      child.stdin.on('error', () => {
        // Ignore EPIPE if child exits early
      });
      child.stdin.end(options.prompt, 'utf8');

      if (child.pid && options.onSpawn) {
        options.onSpawn(child.pid, child);
      }

      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGTERM');
        setTimeout(() => child.kill('SIGKILL'), 5_000).unref();
      }, timeoutMs);

      // Watchdog: poll Codex's local session rollout JSONL every 3s and stop immediately
      // if 5-hour included quota reaches 100% so paid credits are never consumed.
      const quotaWatchdog = !config.useOpenAiApiKey
        ? setInterval(() => {
            if (settled || overageBlocked) return;
            checkCodexIncludedQuota(detectedSessionId, startedAt)
              .then((q) => {
                if (q.exhausted && !settled && !overageBlocked) {
                  overageBlocked = true;
                  overageResetsAt = q.resetsAt;
                  overageBalance = q.creditBalance;
                  child.kill('SIGTERM');
                  setTimeout(() => child.kill('SIGKILL'), 3_000).unref();
                }
              })
              .catch(() => {});
          }, 3_000)
        : null;
      quotaWatchdog?.unref();

      let lineBuf = '';
      child.stdout.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        stdout += text;
        lineBuf += text;
        const lines = lineBuf.split('\n');
        lineBuf = lines.pop() ?? '';
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            const evt = JSON.parse(trimmed) as Record<string, unknown>;
            if (typeof evt.thread_id === 'string') {
              detectedSessionId = evt.thread_id;
            } else if (typeof evt.session_id === 'string') {
              detectedSessionId = evt.session_id;
            }
          } catch {
            // Non-JSON line
          }
        }
        options.onStdout?.(redactSecrets(text));
      });

      child.stderr.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        stderr += text;
        options.onStderr?.(redactSecrets(text));
      });

      const cleanupTmp = async () => {
        await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
      };

      child.on('error', async (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (quotaWatchdog) clearInterval(quotaWatchdog);
        await cleanupTmp();
        resolve({
          status: 'failed',
          exitCode: null,
          sessionId: detectedSessionId,
          textOutput: '',
          rawStdout: redactSecrets(stdout),
          rawStderr: redactSecrets(stderr),
          durationMs: Date.now() - startedAt,
          errorMessage: `Failed to spawn Codex CLI: ${err.message}`,
        });
      });

      child.on('close', async (code, signal) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (quotaWatchdog) clearInterval(quotaWatchdog);

        let lastMessage = '';
        try {
          lastMessage = (await fs.readFile(lastMessageFile, 'utf8')).trim();
        } catch {
          // Fallback to parsing stdout JSONL
        }
        await cleanupTmp();

        const durationMs = Date.now() - startedAt;
        const cleanStdout = redactSecrets(stdout);
        const cleanStderr = redactSecrets(stderr);

        if (timedOut) {
          resolve({
            status: 'timed_out',
            exitCode: code,
            sessionId: detectedSessionId,
            textOutput: redactSecrets(lastMessage),
            rawStdout: cleanStdout,
            rawStderr: cleanStderr,
            durationMs,
            errorMessage: `Codex CLI timed out after ${timeoutMs}ms`,
          });
          return;
        }

        if (overageBlocked) {
          resolve({
            status: 'rate_limited',
            exitCode: code,
            sessionId: detectedSessionId,
            textOutput: '',
            rawStdout: cleanStdout,
            rawStderr: cleanStderr,
            durationMs,
            errorMessage: `Codex 5-hour included quota reached 100% — stopped immediately to protect credit balance${overageBalance ? ` ($${overageBalance})` : ''}.${overageResetsAt ? ` "resetsAt": ${overageResetsAt}` : ''}`,
          });
          return;
        }

        if (signal === 'SIGTERM' || signal === 'SIGKILL') {
          resolve({
            status: 'cancelled',
            exitCode: code,
            sessionId: detectedSessionId,
            textOutput: redactSecrets(lastMessage),
            rawStdout: cleanStdout,
            rawStderr: cleanStderr,
            durationMs,
            errorMessage: `Codex CLI cancelled (${signal})`,
          });
          return;
        }

        if (code !== 0) {
          const classified = classifyAgentError(cleanStdout, cleanStderr);
          resolve({
            status: classified.status,
            exitCode: code,
            sessionId: detectedSessionId,
            textOutput: redactSecrets(lastMessage),
            rawStdout: cleanStdout,
            rawStderr: cleanStderr,
            durationMs,
            errorMessage:
              classified.reason || cleanStderr.trim() || `Codex CLI exited with code ${code}`,
          });
          return;
        }

        let structuredOutput: unknown;
        if (options.jsonSchema && lastMessage) {
          try {
            structuredOutput = JSON.parse(lastMessage);
          } catch {
            // leave undefined
          }
        }

        resolve({
          status: 'succeeded',
          exitCode: code,
          sessionId: detectedSessionId,
          textOutput: redactSecrets(lastMessage || stdout.trim()),
          structuredOutput,
          rawStdout: cleanStdout,
          rawStderr: cleanStderr,
          durationMs,
        });
      });
    });
  }
}
