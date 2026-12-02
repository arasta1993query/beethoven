import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { query } from '../db/pool.js';
import {
  getDecryptedSecretsForRedaction,
  resolveSshTargetConfig,
} from './projectSettingsService.js';
import { redactSecrets, withEphemeralSshKey } from './vaultService.js';

const execFileAsync = promisify(execFile);

export interface BrokerTokenSession {
  projectId: string;
  taskId: string;
  issuedAt: number;
}

const activeBrokerTokens = new Map<string, BrokerTokenSession>();

export function issueBrokerToken(projectId: string, taskId: string): string {
  const token = `bth_ops_${crypto.randomBytes(24).toString('hex')}`;
  activeBrokerTokens.set(token, { projectId, taskId, issuedAt: Date.now() });
  return token;
}

export function revokeBrokerToken(token: string | null | undefined): void {
  if (!token) return;
  activeBrokerTokens.delete(token);
}

export function verifyBrokerToken(token: string | null | undefined): BrokerTokenSession | null {
  if (!token) return null;
  const session = activeBrokerTokens.get(token);
  if (!session) return null;
  // Auto-expire tokens older than 4 hours as defense-in-depth
  if (Date.now() - session.issuedAt > 4 * 60 * 60 * 1000) {
    activeBrokerTokens.delete(token);
    return null;
  }
  return session;
}

// Hard-blocked patterns: NEVER allowed through the broker under any circumstance.
const HARD_BLOCKED_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  { re: /(?:~|\/root|\/home\/[^/\s]+)\/\.ssh\b/i, reason: 'Access to SSH key directory is forbidden' },
  { re: /\b(?:id_rsa|id_ed25519|id_ecdsa|authorized_keys|known_hosts)\b/i, reason: 'Access to SSH key material is forbidden' },
  { re: /\.beethoven|master\.key|beethoven\.db/i, reason: 'Access to Beethoven Vault/DB is forbidden' },
  { re: /(?:^|[;&|]\s*)(?:printenv|env|set|export)(?:\s|$)/i, reason: 'Dumping environment variables is forbidden' },
  { re: /\/proc\/[^/\s]+\/environ|\/etc\/shadow\b/i, reason: 'Reading sensitive OS credential files is forbidden' },
  { re: /\brm\s+-[a-z]*r[a-z]*f[a-z]*\s+\/(?:\s|$)/i, reason: 'Destructive root filesystem command is forbidden' },
  { re: /\b(?:mkfs|dd\s+if=|shutdown|reboot|halt|poweroff)\b/i, reason: 'Destructive host control command is forbidden' },
  { re: /\b(?:base64\s+-d|eval\s+|xxd\s+)/i, reason: 'Obfuscated shell execution is forbidden' },
];

// Strictly safe single read-only command prefixes (no chaining/redirection allowed).
const READ_ONLY_PREFIXES = [
  'ls',
  'pwd',
  'whoami',
  'hostname',
  'uname',
  'df',
  'free',
  'uptime',
  'date',
  'ps',
  'docker ps',
  'docker images',
  'docker logs',
  'docker inspect',
  'docker compose ps',
  'docker compose logs',
  'systemctl status',
  'systemctl is-active',
  'journalctl',
  'ss ',
  'nginx -t',
  'curl -I',
  'curl -fsS http://127.0.0.1',
  'curl -fsS http://localhost',
  'echo BEETHOVEN_SSH_OK',
];

const SHELL_CHAIN_OR_REDIRECT_RE = /[;&|`$<>]|\n/;

export type BrokerPolicyDecision = 'allow_readonly' | 'allow_staging_mutate' | 'require_approval' | 'deny';

export function evaluateBrokerCommandPolicy(
  command: string,
  scope: 'staging' | 'production' | 'shared',
): { decision: BrokerPolicyDecision; reason: string } {
  const trimmed = command.trim();
  if (!trimmed) {
    return { decision: 'deny', reason: 'Empty command' };
  }

  for (const rule of HARD_BLOCKED_PATTERNS) {
    if (rule.re.test(trimmed)) {
      return { decision: 'deny', reason: rule.reason };
    }
  }

  const hasChaining = SHELL_CHAIN_OR_REDIRECT_RE.test(trimmed);
  const isReadOnly =
    !hasChaining &&
    READ_ONLY_PREFIXES.some(
      (prefix) => trimmed === prefix || trimmed.startsWith(`${prefix} `) || trimmed.startsWith(prefix),
    );

  if (isReadOnly) {
    return { decision: 'allow_readonly', reason: 'Read-only diagnostic command' };
  }

  if (scope === 'production') {
    return {
      decision: 'require_approval',
      reason: 'Mutating commands on production require explicit human approval',
    };
  }

  return {
    decision: 'allow_staging_mutate',
    reason: 'Allowed mutating command on non-production target',
  };
}

export interface BrokerExecResult {
  ok: boolean;
  policyDecision: BrokerPolicyDecision;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  redactedCount: number;
  error?: string;
}

async function logBrokerAudit(params: {
  projectId: string;
  taskId: string | null;
  targetName: string;
  command: string;
  policyDecision: BrokerPolicyDecision;
  exitCode: number | null;
  durationMs: number;
  redactedCount: number;
}): Promise<void> {
  try {
    await query(
      `INSERT INTO broker_audit_log
         (project_id, task_id, target_name, command, policy_decision, exit_code, duration_ms, redacted_count)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        params.projectId,
        params.taskId,
        params.targetName,
        params.command.slice(0, 2000),
        params.policyDecision,
        params.exitCode,
        params.durationMs,
        params.redactedCount,
      ],
    );
  } catch {
    // non-fatal audit write failure
  }
}

export async function executeBrokerSshCommand(params: {
  projectId: string;
  taskId: string | null;
  targetName: string;
  command: string;
  timeoutMs?: number;
  adminTest?: boolean;
}): Promise<BrokerExecResult> {
  const startedAt = Date.now();
  const target = await resolveSshTargetConfig(params.projectId, params.targetName);
  const policy = params.adminTest
    ? { decision: 'allow_readonly' as BrokerPolicyDecision, reason: 'Admin SSH connectivity test' }
    : evaluateBrokerCommandPolicy(params.command, target.scope);

  if (policy.decision === 'deny' || policy.decision === 'require_approval') {
    const durationMs = Date.now() - startedAt;
    await logBrokerAudit({
      projectId: params.projectId,
      taskId: params.taskId,
      targetName: params.targetName,
      command: params.command,
      policyDecision: policy.decision,
      exitCode: null,
      durationMs,
      redactedCount: 0,
    });
    return {
      ok: false,
      policyDecision: policy.decision,
      exitCode: null,
      stdout: '',
      stderr: '',
      durationMs,
      redactedCount: 0,
      error: policy.reason,
    };
  }

  const secretsToRedact = await getDecryptedSecretsForRedaction(params.projectId);
  secretsToRedact.push(target.privateKey);

  let rawStdout = '';
  let rawStderr = '';
  let exitCode: number | null = 0;

  try {
    await withEphemeralSshKey(target.privateKey, async (keyPath) => {
      try {
        const res = await execFileAsync(
          'ssh',
          [
            '-i',
            keyPath,
            '-p',
            String(target.port),
            '-o',
            'IdentitiesOnly=yes',
            '-o',
            'BatchMode=yes',
            '-o',
            'ConnectTimeout=15',
            '-o',
            'StrictHostKeyChecking=accept-new',
            `${target.user}@${target.host}`,
            '--',
            params.command,
          ],
          {
            timeout: params.timeoutMs ?? 60_000,
            maxBuffer: 2 * 1024 * 1024,
          },
        );
        rawStdout = res.stdout || '';
        rawStderr = res.stderr || '';
        exitCode = 0;
      } catch (err: any) {
        rawStdout = String(err?.stdout || '');
        rawStderr = String(err?.stderr || err?.message || 'SSH command failed');
        exitCode = typeof err?.code === 'number' ? err.code : 1;
      }
    });
  } catch (err: any) {
    rawStderr = err?.message || 'Failed to prepare ephemeral SSH key';
    exitCode = 1;
  }

  const redOut = redactSecrets(rawStdout, secretsToRedact);
  const redErr = redactSecrets(rawStderr, secretsToRedact);
  const totalRedacted = redOut.count + redErr.count;
  const durationMs = Date.now() - startedAt;

  await logBrokerAudit({
    projectId: params.projectId,
    taskId: params.taskId,
    targetName: params.targetName,
    command: params.command,
    policyDecision: policy.decision,
    exitCode,
    durationMs,
    redactedCount: totalRedacted,
  });

  return {
    ok: exitCode === 0,
    policyDecision: policy.decision,
    exitCode,
    stdout: redOut.redacted,
    stderr: redErr.redacted,
    durationMs,
    redactedCount: totalRedacted,
  };
}
