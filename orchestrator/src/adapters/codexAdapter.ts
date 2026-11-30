import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { config } from '../config/env.js';
import { redactSecrets } from '../services/security.js';
import {
  type AgentExecutionResult,
  type AgentRunOptions,
  type CliAuthStatus,
  type ICodexAdapter,
  classifyAgentError,
} from './types.js';

const execFileAsync = promisify(execFile);

export class CodexCliAdapter implements ICodexAdapter {
  private readonly binaryPath: string;

  constructor(binaryPath?: string) {
    this.binaryPath = binaryPath || config.codexCliPath;
  }

  private buildEnv(): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env };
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

    if (options.resumeSessionId) {
      args.push('resume', '--json', '-o', lastMessageFile);
      if (!options.readOnly) {
        args.push('-c', 'sandbox_mode="workspace-write"', '-c', 'approval_policy="never"');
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
        args.push('--approve-for-me');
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
      let settled = false;
      let detectedSessionId: string | undefined = options.resumeSessionId;

      const child = spawn(this.binaryPath, args, {
        cwd: options.workingDir,
        env: this.buildEnv(),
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
