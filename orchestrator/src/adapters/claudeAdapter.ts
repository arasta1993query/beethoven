import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { config } from '../config/env.js';
import { recordClaudeRateLimit } from '../services/agentQuotaService.js';
import { redactSecrets } from '../services/security.js';
import {
  type AgentExecutionResult,
  type AgentRunOptions,
  type CliAuthStatus,
  type IClaudeAdapter,
  classifyAgentError,
} from './types.js';

const execFileAsync = promisify(execFile);

export class ClaudeCliAdapter implements IClaudeAdapter {
  private readonly binaryPath: string;

  constructor(binaryPath?: string) {
    this.binaryPath = binaryPath || config.claudeCliPath;
  }

  private buildEnv(): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env };
    // Never automatically switch to paid API billing unless explicitly opted in.
    if (!config.useAnthropicApiKey) {
      delete env.ANTHROPIC_API_KEY;
    } else if (config.anthropicApiKey) {
      env.ANTHROPIC_API_KEY = config.anthropicApiKey;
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

      let authOut = '';
      try {
        const res = await execFileAsync(this.binaryPath, ['auth', 'status'], {
          timeout: 10_000,
          env: this.buildEnv(),
        });
        authOut = res.stdout;
      } catch (authErr: unknown) {
        // claude auth status exits with code 1 when loggedIn is false while still outputting JSON
        authOut =
          typeof (authErr as { stdout?: unknown })?.stdout === 'string'
            ? ((authErr as { stdout: string }).stdout)
            : '';
      }
      const parsed = authOut.trim()
        ? (JSON.parse(authOut.trim()) as {
            loggedIn?: boolean;
            authMethod?: string;
            email?: string;
          })
        : { loggedIn: false, authMethod: 'none' };
      const apiKeyActive = config.useAnthropicApiKey && Boolean(config.anthropicApiKey);
      return {
        available: true,
        authenticated: Boolean(parsed.loggedIn) || apiKeyActive,
        method: apiKeyActive ? 'api_key (opt-in)' : parsed.authMethod || 'none',
        version,
        binaryPath: this.binaryPath,
        details: parsed.loggedIn
          ? 'Authenticated via official Claude Code CLI'
          : apiKeyActive
            ? 'Authenticated via opt-in ANTHROPIC_API_KEY'
            : 'Not logged in. Run `claude auth login` interactively on the server.',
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

    // Use stream-json + verbose + include-partial-messages so Claude emits live thinking,
    // tool_use, and streaming JSON progress (including --json-schema StructuredOutput) in real time
    const args: string[] = [
      '--print',
      '--output-format',
      'stream-json',
      '--verbose',
      '--include-partial-messages',
    ];

    if (options.resumeSessionId) {
      args.push('--resume', options.resumeSessionId);
    } else if (options.sessionId) {
      args.push('--session-id', options.sessionId);
    }

    const model = options.model || config.defaultClaudeModel;
    if (model) {
      args.push('--model', model);
    }

    if (options.effort && ['low', 'medium', 'high', 'xhigh', 'max'].includes(options.effort)) {
      args.push('--effort', options.effort);
    }

    if (options.jsonSchema) {
      args.push('--json-schema', JSON.stringify(options.jsonSchema));
    }

    if (options.systemPrompt) {
      args.push('--append-system-prompt', options.systemPrompt);
    }

    if (options.readOnly) {
      // Strictly prevent Claude from editing feature code or running shell commands during planning/review
      args.push('--tools', 'Read,Glob,Grep');
    } else if (options.allowedTools && options.allowedTools.length > 0) {
      args.push('--allowedTools', options.allowedTools.join(','));
    }

    return new Promise<AgentExecutionResult>((resolve) => {
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      let overageBlocked = false;
      let overageResetsAt: number | null = null;
      let settled = false;

      // Pipe prompt via stdin to avoid Linux MAX_ARG_STRLEN (spawn E2BIG) on large diffs/prompts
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

      let stdoutLineBuf = '';
      let streamBytes = 0;
      let streamKind: 'structured_json' | 'thinking' | 'text' = 'text';
      let streamToolName: string | undefined;
      let streamPreview = '';
      let liveOutputTokens = 0;
      let lastProgressEmitAt = 0;
      let lastEmittedKind: string | null = null;

      const handleStdoutLine = (rawLine: string) => {
        const trimmed = rawLine.trim();
        if (!trimmed) return;
        if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
          try {
            const parsed = JSON.parse(trimmed) as Record<string, any>;
            if (parsed.type === 'stream_event') {
              const ev = parsed.event;
              if (ev?.type === 'content_block_start') {
                const cbType = ev.content_block?.type;
                streamPreview = '';
                if (cbType === 'thinking') {
                  streamKind = 'thinking';
                  streamToolName = undefined;
                } else if (cbType === 'tool_use') {
                  streamKind = 'structured_json';
                  streamToolName =
                    typeof ev.content_block?.name === 'string'
                      ? ev.content_block.name
                      : 'StructuredOutput';
                } else if (cbType === 'text') {
                  streamKind = 'text';
                  streamToolName = undefined;
                }
              } else if (ev?.type === 'content_block_delta') {
                const delta = ev.delta || {};
                let chunkStr = '';
                if (delta.type === 'input_json_delta') {
                  streamKind = 'structured_json';
                  chunkStr = String(delta.partial_json || '');
                } else if (delta.type === 'thinking_delta') {
                  streamKind = 'thinking';
                  chunkStr = String(delta.thinking || '');
                } else if (delta.type === 'text_delta') {
                  streamKind = 'text';
                  chunkStr = String(delta.text || '');
                }
                if (chunkStr) {
                  streamBytes += Buffer.byteLength(chunkStr, 'utf8');
                  streamPreview = (streamPreview + chunkStr).slice(-700);
                }
              } else if (ev?.type === 'message_delta' && ev.usage?.output_tokens) {
                liveOutputTokens = Number(ev.usage.output_tokens) || liveOutputTokens;
              }
              const now = Date.now();
              if (
                streamBytes > 0 &&
                (streamKind !== lastEmittedKind || now - lastProgressEmitAt >= 900)
              ) {
                lastProgressEmitAt = now;
                lastEmittedKind = streamKind;
                options.onStdout?.(
                  `${JSON.stringify({
                    type: 'stream_progress',
                    kind: streamKind,
                    toolName: streamToolName,
                    bytes: streamBytes,
                    approxTokens: liveOutputTokens || Math.max(1, Math.round(streamBytes / 4)),
                    preview: redactSecrets(streamPreview.trim().slice(-500)),
                  })}\n`,
                );
              }
              return;
            }
            if (parsed.type === 'rate_limit_event' && parsed.rate_limit_info) {
              const info = parsed.rate_limit_info as Record<string, any>;
              recordClaudeRateLimit(info);
              const fiveHour = info.unifiedWindows?.five_hour;
              const hitFiveHourLimit =
                Boolean(info.isUsingOverage) ||
                Boolean(info.overageInUse) ||
                fiveHour?.status === 'rejected' ||
                (typeof fiveHour?.utilization === 'number' && fiveHour.utilization >= 1) ||
                (info.rateLimitType === 'five_hour' && info.status === 'rejected');
              if (hitFiveHourLimit && !overageBlocked) {
                overageBlocked = true;
                const rawReset = fiveHour?.resetsAt ?? info.resetsAt;
                overageResetsAt = typeof rawReset === 'number' ? rawReset : null;
                stdout += `${rawLine}\n`;
                options.onStdout?.(redactSecrets(`${rawLine}\n`));
                child.kill('SIGTERM');
                setTimeout(() => child.kill('SIGKILL'), 3_000).unref();
                return;
              }
            }
          } catch {
            // Fall through and treat as regular line
          }
        }
        // Keep all non-partial lines (system, assistant, user, result) in stdout
        stdout += `${rawLine}\n`;
        options.onStdout?.(redactSecrets(`${rawLine}\n`));
      };

      child.stdout.on('data', (chunk: Buffer) => {
        stdoutLineBuf += chunk.toString('utf8');
        let nlIdx: number;
        while ((nlIdx = stdoutLineBuf.indexOf('\n')) !== -1) {
          const line = stdoutLineBuf.slice(0, nlIdx);
          stdoutLineBuf = stdoutLineBuf.slice(nlIdx + 1);
          handleStdoutLine(line);
        }
      });

      child.stderr.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        stderr += text;
        options.onStderr?.(redactSecrets(text));
      });

      child.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({
          status: 'failed',
          exitCode: null,
          textOutput: '',
          rawStdout: redactSecrets(stdout),
          rawStderr: redactSecrets(stderr),
          durationMs: Date.now() - startedAt,
          errorMessage: `Failed to spawn Claude CLI: ${err.message}`,
        });
      });

      child.on('close', (code, signal) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (stdoutLineBuf.trim()) {
          handleStdoutLine(stdoutLineBuf);
          stdoutLineBuf = '';
        }
        const durationMs = Date.now() - startedAt;
        const cleanStdout = redactSecrets(stdout);
        const cleanStderr = redactSecrets(stderr);

        if (timedOut) {
          resolve({
            status: 'timed_out',
            exitCode: code,
            textOutput: '',
            rawStdout: cleanStdout,
            rawStderr: cleanStderr,
            durationMs,
            errorMessage: `Claude CLI timed out after ${timeoutMs}ms`,
          });
          return;
        }

        if (overageBlocked) {
          resolve({
            status: 'rate_limited',
            exitCode: code,
            sessionId: options.resumeSessionId || options.sessionId,
            textOutput: '',
            rawStdout: cleanStdout,
            rawStderr: cleanStderr,
            durationMs,
            errorMessage: `Claude 5-hour quota exhausted — stopped immediately to prevent paid overage/extra-usage credit.${overageResetsAt ? ` "resetsAt": ${overageResetsAt}` : ''}`,
          });
          return;
        }

        if (signal === 'SIGTERM' || signal === 'SIGKILL') {
          resolve({
            status: 'cancelled',
            exitCode: code,
            textOutput: '',
            rawStdout: cleanStdout,
            rawStderr: cleanStderr,
            durationMs,
            errorMessage: `Claude CLI cancelled (${signal})`,
          });
          return;
        }

        // Parse Claude JSON / stream-json output envelope (prefer the final type==="result" line)
        let parsedEnvelope: Record<string, unknown> | undefined;
        const lines = stdout.trim().split('\n').reverse();
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            const obj = JSON.parse(trimmed) as Record<string, unknown>;
            if (obj.type === 'result') {
              parsedEnvelope = obj;
              break;
            }
            if (!parsedEnvelope) parsedEnvelope = obj;
          } catch {
            // continue
          }
        }

        const sessionId =
          typeof parsedEnvelope?.session_id === 'string'
            ? parsedEnvelope.session_id
            : options.resumeSessionId || options.sessionId;
        const isError = Boolean(parsedEnvelope?.is_error);
        const textOutput =
          typeof parsedEnvelope?.result === 'string'
            ? parsedEnvelope.result
            : stdout.trim();
        let structuredOutput = parsedEnvelope?.structured_output;

        if (structuredOutput === undefined && options.jsonSchema && textOutput) {
          try {
            structuredOutput = JSON.parse(textOutput);
          } catch {
            // Try extracting fenced JSON block if model wrapped it
            const match = textOutput.match(/```json\s*([\s\S]*?)```/i);
            if (match?.[1]) {
              try {
                structuredOutput = JSON.parse(match[1]);
              } catch {
                // leave undefined
              }
            }
          }
        }

        if (code !== 0 || isError) {
          const classified = classifyAgentError(cleanStdout, cleanStderr);
          resolve({
            status: classified.status,
            exitCode: code,
            sessionId,
            textOutput: redactSecrets(textOutput),
            structuredOutput,
            rawStdout: cleanStdout,
            rawStderr: cleanStderr,
            durationMs,
            errorMessage:
              classified.reason ||
              (typeof parsedEnvelope?.result === 'string' && parsedEnvelope.result) ||
              cleanStderr.trim() ||
              `Claude CLI exited with code ${code}`,
          });
          return;
        }

        resolve({
          status: 'succeeded',
          exitCode: code,
          sessionId,
          textOutput: redactSecrets(textOutput),
          structuredOutput,
          rawStdout: cleanStdout,
          rawStderr: cleanStderr,
          durationMs,
        });
      });
    });
  }
}
