import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { query } from '../db/pool.js';
import {
  extractJsonObjectFromText,
  wrapPromptWithJsonSchemaFallback,
} from '../adapters/genericCliAdapter.js';
import type {
  AgentExecutionResult,
  AgentRunOptions,
  CliAuthStatus,
  IAgentProviderAdapter,
} from '../adapters/types.js';
import { ensureBeethovenTmpDirSync } from './tmpManager.js';

const execFileAsync = promisify(execFile);

export interface CustomCliProviderRow {
  id: string;
  display_name: string;
  binary: string;
  command_template: string;
  prompt_mode: 'stdin' | 'arg';
  version_command: string;
  login_command: string;
  install_command: string | null;
  created_at: string;
  updated_at: string;
}

export interface UpsertCustomProviderInput {
  id?: string;
  displayName: string;
  binary: string;
  commandTemplate: string;
  promptMode?: 'stdin' | 'arg';
  versionCommand?: string;
  loginCommand?: string;
  installCommand?: string | null;
}

function makeCustomSlug(name: string, explicitId?: string): string {
  const base = (explicitId || name)
    .toLowerCase()
    .replace(/^custom_/, '')
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  if (!base) throw new Error('Invalid custom provider name/id');
  return `custom_${base}`;
}

export async function listCustomProviders(): Promise<CustomCliProviderRow[]> {
  try {
    const res = await query<CustomCliProviderRow>(
      `SELECT * FROM custom_cli_providers ORDER BY created_at ASC`,
    );
    return res.rows;
  } catch {
    return [];
  }
}

export async function getCustomProvider(id: string): Promise<CustomCliProviderRow | null> {
  try {
    const res = await query<CustomCliProviderRow>(
      `SELECT * FROM custom_cli_providers WHERE id = $1`,
      [id],
    );
    return res.rows[0] ?? null;
  } catch {
    return null;
  }
}

export async function upsertCustomProvider(
  input: UpsertCustomProviderInput,
): Promise<CustomCliProviderRow> {
  const id = makeCustomSlug(input.displayName, input.id);
  const displayName = input.displayName.trim();
  const binary = input.binary.trim();
  const commandTemplate = input.commandTemplate.trim();
  if (!displayName || !binary || !commandTemplate) {
    throw new Error('displayName, binary, and commandTemplate are required');
  }
  const promptMode: 'stdin' | 'arg' =
    input.promptMode === 'arg' || commandTemplate.includes('{{prompt}}') ? 'arg' : 'stdin';
  const versionCommand = (input.versionCommand || `${binary} --version`).trim();
  const loginCommand = (input.loginCommand || binary).trim();
  const installCommand = input.installCommand?.trim() || null;

  const res = await query<CustomCliProviderRow>(
    `INSERT INTO custom_cli_providers
       (id, display_name, binary, command_template, prompt_mode, version_command, login_command, install_command, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
     ON CONFLICT (id) DO UPDATE SET
       display_name = excluded.display_name,
       binary = excluded.binary,
       command_template = excluded.command_template,
       prompt_mode = excluded.prompt_mode,
       version_command = excluded.version_command,
       login_command = excluded.login_command,
       install_command = excluded.install_command,
       updated_at = NOW()
     RETURNING *`,
    [id, displayName, binary, commandTemplate, promptMode, versionCommand, loginCommand, installCommand],
  );
  return res.rows[0];
}

export async function deleteCustomProvider(id: string): Promise<boolean> {
  const res = await query(`DELETE FROM custom_cli_providers WHERE id = $1`, [id]);
  return (res.rowCount ?? 0) > 0;
}

function splitCommandArgs(template: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < template.length; i++) {
    const ch = template[i];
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

function buildCustomEnv(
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

export class CustomCliAdapter implements IAgentProviderAdapter {
  constructor(private readonly row: CustomCliProviderRow) {}

  async checkAuthStatus(): Promise<CliAuthStatus> {
    const tokens = splitCommandArgs(this.row.version_command || `${this.row.binary} --version`);
    const bin = tokens[0] || this.row.binary;
    const args = tokens.slice(1);
    try {
      const { stdout } = await execFileAsync(bin, args, {
        timeout: 8_000,
        env: buildCustomEnv(),
      });
      const version = stdout.trim().split('\n')[0] || 'installed';
      return {
        available: true,
        authenticated: true,
        method: 'custom_cli',
        version,
        binaryPath: this.row.binary,
        details: `Custom CLI installed (${version}). Template: ${this.row.command_template}`,
      };
    } catch {
      return {
        available: false,
        authenticated: false,
        method: 'not_installed',
        version: 'not installed',
        binaryPath: this.row.binary,
        details: `Binary "${this.row.binary}" not found in PATH.`,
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

    const rawTokens = splitCommandArgs(this.row.command_template);
    const bin = rawTokens[0] || this.row.binary;
    let promptSubstituted = false;
    const args = rawTokens.slice(1).map((tok) => {
      if (tok.includes('{{prompt}}')) {
        promptSubstituted = true;
        return tok.replace('{{prompt}}', effectivePrompt);
      }
      if (tok.includes('{{model}}')) {
        return tok.replace('{{model}}', options.model || '');
      }
      return tok;
    });

    if (this.row.prompt_mode === 'arg' && !promptSubstituted) {
      args.push(effectivePrompt);
      promptSubstituted = true;
    }

    return new Promise<AgentExecutionResult>((resolve) => {
      let stdout = '';
      let stderr = '';
      let settled = false;

      const child = spawn(bin, args, {
        cwd: options.workingDir,
        env: buildCustomEnv(options.tmpDir, options.extraEnv),
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      if (child.pid && options.onSpawn) {
        options.onSpawn(child.pid, child);
      }

      if (!promptSubstituted) {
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
            errorMessage: `${this.row.display_name} timed out`,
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
        const isRateLimit = /rate limit|quota|too many requests|429|usage limit/.test(combined);
        const isAuth = /unauthorized|invalid api key|not logged in|401/.test(combined);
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
          errorMessage: code === 0 ? undefined : stderr.trim() || `${bin} exited with ${code}`,
        });
      });
    });
  }
}
