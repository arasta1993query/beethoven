import type { ChildProcess } from 'node:child_process';

export type AgentType = 'claude' | 'codex';

export type ExecutionStatus =
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'timed_out'
  | 'rate_limited'
  | 'auth_expired';

export type EffortLevel = 'low' | 'medium' | 'high';

export interface AgentRunOptions {
  workingDir: string;
  prompt: string;
  sessionId?: string;
  resumeSessionId?: string;
  model?: string | null;
  effort?: EffortLevel | string | null;
  jsonSchema?: Record<string, unknown>;
  systemPrompt?: string;
  allowedTools?: string[];
  readOnly?: boolean;
  tmpDir?: string;
  extraEnv?: Record<string, string>;
  timeoutMs?: number;
  executionId?: string;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
  onSpawn?: (pid: number, child: ChildProcess) => void;
}

export interface AgentExecutionResult {
  status: ExecutionStatus;
  exitCode: number | null;
  sessionId?: string;
  textOutput: string;
  structuredOutput?: unknown;
  rawStdout: string;
  rawStderr: string;
  durationMs: number;
  errorMessage?: string;
}

export interface CliAuthStatus {
  available: boolean;
  authenticated: boolean;
  method: string;
  version: string;
  binaryPath: string;
  details?: string;
}

export interface IClaudeAdapter {
  run(options: AgentRunOptions): Promise<AgentExecutionResult>;
  checkAuthStatus(): Promise<CliAuthStatus>;
}

export interface ICodexAdapter {
  run(options: AgentRunOptions): Promise<AgentExecutionResult>;
  checkAuthStatus(): Promise<CliAuthStatus>;
}

const RATE_LIMIT_PATTERNS = [
  /rate\s*limit/i,
  /usage\s*limit/i,
  /quota\s*exceeded/i,
  /too\s*many\s*requests/i,
  /429\b/,
  /hit\s+your\s+limit/i,
  /limit\s+reached/i,
  /5[- ]hour\s+limit/i,
  /five[- ]hour\s+limit/i,
  /out\s+of\s+extra\s+usage/i,
  /session\s+limit\s+reached/i,
];

const AUTH_EXPIRED_PATTERNS = [
  /not\s+logged\s+in/i,
  /authentication\s+(failed|expired|required)/i,
  /unauthorized/i,
  /invalid\s+api\s+key/i,
  /please\s+run\s+.*login/i,
  /session\s+expired/i,
  /401\b/,
];

export function classifyAgentError(stdout: string, stderr: string): {
  status: ExecutionStatus;
  reason?: string;
} {
  const combined = `${stderr}\n${stdout}`;
  for (const p of RATE_LIMIT_PATTERNS) {
    if (p.test(combined)) {
      return { status: 'rate_limited', reason: 'Agent usage or rate limit reached' };
    }
  }
  for (const p of AUTH_EXPIRED_PATTERNS) {
    if (p.test(combined)) {
      return { status: 'auth_expired', reason: 'Agent authentication missing or expired' };
    }
  }
  return { status: 'failed' };
}
