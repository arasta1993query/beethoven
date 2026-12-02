import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { ensureBeethovenTmpDirSync } from '../services/tmpManager.js';
import type {
  AgentExecutionResult,
  AgentRunOptions,
  CliAuthStatus,
  IAgentProviderAdapter,
} from './types.js';

const execFileAsync = promisify(execFile);

export type AgentProviderId = 'claude' | 'codex' | 'gemini' | 'antigravity' | 'opencode';

export interface ProviderDefinition {
  id: AgentProviderId;
  displayName: string;
  binary: string;
  loginCommand: string;
  apiKeyHint: string;
  docsUrl: string;
  capabilities: {
    supportsSessionResume: boolean;
    supportsNativeJsonSchema: boolean;
    supportsReadOnly: boolean;
    supportsEffort: boolean;
  };
  defaultModels: Array<{ id: string; label: string }>;
}

export const PROVIDER_DEFINITIONS: Record<AgentProviderId, ProviderDefinition> = {
  claude: {
    id: 'claude',
    displayName: 'Claude Code (Anthropic)',
    binary: 'claude',
    loginCommand: 'claude login',
    apiKeyHint: 'Or export ANTHROPIC_API_KEY in your shell / Claude config (Beethoven does not store your key)',
    docsUrl: 'https://docs.anthropic.com/en/docs/claude-code',
    capabilities: {
      supportsSessionResume: true,
      supportsNativeJsonSchema: true,
      supportsReadOnly: true,
      supportsEffort: true,
    },
    defaultModels: [
      { id: 'opus', label: 'Claude Opus (latest)' },
      { id: 'sonnet', label: 'Claude Sonnet (latest)' },
      { id: 'haiku', label: 'Claude Haiku (latest)' },
    ],
  },
  codex: {
    id: 'codex',
    displayName: 'OpenAI Codex CLI',
    binary: 'codex',
    loginCommand: 'codex login',
    apiKeyHint: 'Or run `codex login --with-api-key` (Beethoven does not store your key)',
    docsUrl: 'https://github.com/openai/codex',
    capabilities: {
      supportsSessionResume: true,
      supportsNativeJsonSchema: false,
      supportsReadOnly: false,
      supportsEffort: true,
    },
    defaultModels: [
      { id: 'gpt-5.4', label: 'GPT-5.4' },
      { id: 'gpt-5.3-codex', label: 'GPT-5.3 Codex' },
      { id: 'gpt-5.1-codex-mini', label: 'GPT-5.1 Codex Mini' },
    ],
  },
  gemini: {
    id: 'gemini',
    displayName: 'Google Gemini CLI',
    binary: 'gemini',
    loginCommand: 'gemini',
    apiKeyHint: 'Run `gemini` to sign in with Google Account, or set GEMINI_API_KEY in your shell',
    docsUrl: 'https://github.com/google-gemini/gemini-cli',
    capabilities: {
      supportsSessionResume: false,
      supportsNativeJsonSchema: false,
      supportsReadOnly: false,
      supportsEffort: false,
    },
    defaultModels: [
      { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro' },
      { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash' },
    ],
  },
  antigravity: {
    id: 'antigravity',
    displayName: 'Google Antigravity CLI (agy)',
    binary: 'agy',
    loginCommand: 'agy',
    apiKeyHint: 'Launch `agy` on first run and follow the sign-in prompts with your Google / Antigravity account',
    docsUrl: 'https://antigravity.google/docs/cli/reference',
    capabilities: {
      supportsSessionResume: true,
      supportsNativeJsonSchema: true,
      supportsReadOnly: true,
      supportsEffort: true,
    },
    defaultModels: [
      { id: '', label: 'Antigravity Default' },
    ],
  },
  opencode: {
    id: 'opencode',
    displayName: 'OpenCode (Multi-Provider / OpenRouter / Ollama)',
    binary: 'opencode',
    loginCommand: 'opencode auth login',
    apiKeyHint: 'Configure OpenRouter, DeepSeek, Ollama, OpenAI, or Anthropic directly inside `opencode auth login`',
    docsUrl: 'https://opencode.ai',
    capabilities: {
      supportsSessionResume: false,
      supportsNativeJsonSchema: false,
      supportsReadOnly: false,
      supportsEffort: false,
    },
    defaultModels: [
      { id: '', label: 'OpenCode Configured Default' },
    ],
  },
};

export function extractJsonObjectFromText(text: string): unknown | undefined {
  const trimmed = (text || '').trim();
  if (!trimmed) return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    // try fenced ```json ... ```
  }
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch) {
    try {
      return JSON.parse(fenceMatch[1].trim());
    } catch {
      // continue
    }
  }
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    try {
      return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
    } catch {
      // continue
    }
  }
  return undefined;
}

export function wrapPromptWithJsonSchemaFallback(
  prompt: string,
  jsonSchema?: Record<string, unknown>,
  readOnly?: boolean,
): string {
  const parts: string[] = [prompt];
  if (readOnly) {
    parts.push(
      '\nREAD-ONLY CONSTRAINT: Do NOT modify, create, or delete any files in the repository. Inspect only.',
    );
  }
  if (jsonSchema) {
    parts.push(
      '\nSTRICT OUTPUT FORMAT: Return ONLY a single valid JSON object (no markdown commentary outside JSON) conforming to this JSON Schema:',
      JSON.stringify(jsonSchema),
    );
  }
  return parts.join('\n');
}

function buildSanitizedEnv(
  customTmpDir?: string,
  extraEnv?: Record<string, string>,
): NodeJS.ProcessEnv {
  const tmpDir = customTmpDir || ensureBeethovenTmpDirSync();
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    CI: 'true',
    TMPDIR: tmpDir,
    TEMP: tmpDir,
    TMP: tmpDir,
    ...(extraEnv || {}),
  };
  delete env.BEETHOVEN_API_TOKEN;
  delete env.DASHBOARD_ADMIN_PASSWORD;
  delete env.DASHBOARD_ADMIN_USER;
  return env;
}

export class GenericCliAdapter implements IAgentProviderAdapter {
  constructor(private readonly def: ProviderDefinition) {}

  async checkAuthStatus(): Promise<CliAuthStatus> {
    try {
      const { stdout } = await execFileAsync(this.def.binary, ['--version'], {
        timeout: 8_000,
        env: buildSanitizedEnv(),
      });
      const version = stdout.trim().split('\n')[0] || 'installed';
      return {
        available: true,
        authenticated: true,
        method: 'cli_native',
        version,
        binaryPath: this.def.binary,
        details: `Installed (${version}). Run \`${this.def.loginCommand}\` if sign-in is needed.`,
      };
    } catch {
      return {
        available: false,
        authenticated: false,
        method: 'not_installed',
        version: 'not installed',
        binaryPath: this.def.binary,
        details: `CLI "${this.def.binary}" not found in PATH. ${this.def.apiKeyHint}`,
      };
    }
  }

  async run(options: AgentRunOptions): Promise<AgentExecutionResult> {
    const startedAt = Date.now();
    const effectivePrompt = wrapPromptWithJsonSchemaFallback(
      options.prompt,
      options.jsonSchema,
      options.readOnly,
    );

    const args: string[] = [];
    let passPromptViaStdin = false;

    if (this.def.id === 'gemini') {
      if (options.model) args.push('-m', options.model);
      if (!options.readOnly) args.push('--yolo');
      args.push('-p', effectivePrompt);
    } else if (this.def.id === 'opencode') {
      args.push('run');
      if (options.model) args.push('-m', options.model);
      args.push(effectivePrompt);
    } else if (this.def.id === 'antigravity') {
      args.push('-p', options.prompt);
      if (options.model) args.push('--model', options.model);
      if (options.effort) args.push('--effort', String(options.effort));
      if (options.resumeSessionId) args.push('--conversation', options.resumeSessionId);
      if (options.readOnly) {
        args.push('--mode', 'plan');
      } else {
        args.push('--dangerously-skip-permissions');
      }
      if (options.jsonSchema) {
        args.push('--output-format', 'json', '--json-schema', JSON.stringify(options.jsonSchema));
      }
    } else {
      passPromptViaStdin = true;
    }

    return new Promise<AgentExecutionResult>((resolve) => {
      let stdout = '';
      let stderr = '';
      let settled = false;

      const child = spawn(this.def.binary, args, {
        cwd: options.workingDir,
        env: buildSanitizedEnv(options.tmpDir, options.extraEnv),
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      if (child.pid && options.onSpawn) {
        options.onSpawn(child.pid, child);
      }

      if (passPromptViaStdin) {
        child.stdin.write(effectivePrompt, 'utf8');
      }
      child.stdin.end();

      const timeoutMs = options.timeoutMs ?? 20 * 60 * 1000;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          try {
            child.kill('SIGTERM');
          } catch {
            // ignore
          }
          resolve({
            status: 'timed_out',
            exitCode: null,
            textOutput: stdout.trim(),
            rawStdout: stdout,
            rawStderr: stderr,
            durationMs: Date.now() - startedAt,
            errorMessage: `${this.def.displayName} timed out after ${Math.round(timeoutMs / 1000)}s`,
          });
        }
      }, timeoutMs);

      child.stdout.on('data', (chunk: Buffer) => {
        const str = chunk.toString('utf8');
        stdout += str;
        options.onStdout?.(str);
      });

      child.stderr.on('data', (chunk: Buffer) => {
        const str = chunk.toString('utf8');
        stderr += str;
        options.onStderr?.(str);
      });

      child.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({
          status: 'failed',
          exitCode: null,
          textOutput: stdout.trim(),
          rawStdout: stdout,
          rawStderr: `${stderr}\n${err.message}`.trim(),
          durationMs: Date.now() - startedAt,
          errorMessage: err.message,
        });
      });

      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const combined = `${stdout}\n${stderr}`.toLowerCase();
        const isRateLimit =
          /rate limit|quota|too many requests|429|resource_exhausted|usage limit/.test(combined);
        const isAuth = /unauthorized|invalid api key|not logged in|authentication failed|401/.test(
          combined,
        );

        const textOutput = stdout.trim();
        const structuredOutput = options.jsonSchema
          ? extractJsonObjectFromText(textOutput)
          : undefined;

        resolve({
          status:
            code === 0
              ? 'succeeded'
              : isAuth
                ? 'auth_expired'
                : isRateLimit
                  ? 'rate_limited'
                  : 'failed',
          exitCode: code,
          textOutput,
          structuredOutput,
          rawStdout: stdout,
          rawStderr: stderr,
          durationMs: Date.now() - startedAt,
          errorMessage: code === 0 ? undefined : stderr.trim() || `${this.def.binary} exited with ${code}`,
        });
      });
    });
  }
}
