import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { query } from '../db/pool.js';
import { logger } from './logger.js';

export interface WindowQuota {
  usedPercent: number;
  remainingPercent: number;
  resetsAtMs?: number;
}

export interface AgentQuotaStatus {
  agent: 'claude' | 'codex';
  fiveHour?: WindowQuota;
  sevenDay?: WindowQuota;
  cooldownUntilMs?: number;
  recent5hRuns: number;
  recent5hTokens: number;
  updatedAt?: string;
}

interface StoredClaudeQuota {
  fiveHourUsedPct?: number;
  fiveHourResetsAtMs?: number;
  sevenDayUsedPct?: number;
  sevenDayResetsAtMs?: number;
  updatedAt: string;
}

let cachedClaudeQuota: StoredClaudeQuota | null = null;

function toEpochMs(val: unknown): number | undefined {
  if (typeof val === 'number' && Number.isFinite(val)) {
    return val > 1e12 ? val : val * 1000;
  }
  if (typeof val === 'string' && val.trim()) {
    const num = Number(val);
    if (Number.isFinite(num)) return num > 1e12 ? num : num * 1000;
    const parsed = Date.parse(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

export function recordClaudeRateLimit(info: Record<string, any>): void {
  try {
    const five = info.unifiedWindows?.five_hour;
    const seven = info.unifiedWindows?.seven_day;
    const snapshot: StoredClaudeQuota = {
      updatedAt: new Date().toISOString(),
    };

    if (five && typeof five.utilization === 'number') {
      snapshot.fiveHourUsedPct = Math.max(0, Math.min(100, Math.round(five.utilization * 100)));
      snapshot.fiveHourResetsAtMs = toEpochMs(five.resetsAt ?? info.resetsAt);
    } else if (info.rateLimitType === 'five_hour' && typeof info.utilization === 'number') {
      snapshot.fiveHourUsedPct = Math.max(0, Math.min(100, Math.round(info.utilization * 100)));
      snapshot.fiveHourResetsAtMs = toEpochMs(info.resetsAt);
    }

    if (seven && typeof seven.utilization === 'number') {
      snapshot.sevenDayUsedPct = Math.max(0, Math.min(100, Math.round(seven.utilization * 100)));
      snapshot.sevenDayResetsAtMs = toEpochMs(seven.resetsAt);
    }

    if (snapshot.fiveHourUsedPct === undefined && snapshot.sevenDayUsedPct === undefined) {
      return;
    }

    cachedClaudeQuota = snapshot;
    void query(
      `INSERT INTO app_settings (key, value, updated_at)
       VALUES ('claude_latest_quota', $1, NOW())
       ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = NOW()`,
      [JSON.stringify(snapshot)],
    ).catch((err) => {
      logger.debug({ err }, 'Failed to persist claude_latest_quota');
    });
  } catch {
    // non-fatal telemetry capture
  }
}

async function loadClaudeStoredQuota(): Promise<StoredClaudeQuota | null> {
  if (cachedClaudeQuota) return cachedClaudeQuota;
  try {
    const res = await query<{ value: string }>(
      `SELECT value FROM app_settings WHERE key = 'claude_latest_quota'`,
    );
    if (!res.rows[0]?.value) return null;
    cachedClaudeQuota = JSON.parse(res.rows[0].value) as StoredClaudeQuota;
    return cachedClaudeQuota;
  } catch {
    return null;
  }
}

async function readLatestCodexQuota(): Promise<{
  fiveHour?: WindowQuota;
  sevenDay?: WindowQuota;
  updatedAt?: string;
}> {
  try {
    const sessionsRoot = path.join(os.homedir(), '.codex', 'sessions');
    const now = new Date();
    const files: Array<{ full: string; mtimeMs: number }> = [];

    for (const dayOffset of [0, -1]) {
      const d = new Date(now.getTime() + dayOffset * 86_400_000);
      const dir = path.join(
        sessionsRoot,
        String(d.getFullYear()),
        String(d.getMonth() + 1).padStart(2, '0'),
        String(d.getDate()).padStart(2, '0'),
      );
      try {
        const entries = await fs.readdir(dir);
        for (const f of entries) {
          if (!f.startsWith('rollout-') || !f.endsWith('.jsonl')) continue;
          const full = path.join(dir, f);
          const st = await fs.stat(full).catch(() => null);
          if (st) files.push({ full, mtimeMs: st.mtimeMs });
        }
      } catch {
        // day folder may not exist
      }
    }

    files.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const file of files.slice(0, 5)) {
      const fh = await fs.open(file.full, 'r');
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
            const rl = obj?.payload?.rate_limits;
            if (!rl) continue;
            const out: { fiveHour?: WindowQuota; sevenDay?: WindowQuota; updatedAt?: string } = {
              updatedAt: typeof obj?.timestamp === 'string' ? obj.timestamp : undefined,
            };
            const nowMs = Date.now();
            if (rl.primary && typeof rl.primary.used_percent === 'number') {
              const resetsAtMs = toEpochMs(rl.primary.resets_at);
              const isReset = resetsAtMs !== undefined && resetsAtMs <= nowMs;
              const used = isReset ? 0 : Math.max(0, Math.min(100, Math.round(rl.primary.used_percent)));
              out.fiveHour = {
                usedPercent: used,
                remainingPercent: Math.max(0, 100 - used),
                resetsAtMs: isReset ? undefined : resetsAtMs,
              };
            }
            if (rl.secondary && typeof rl.secondary.used_percent === 'number') {
              const resetsAtMs = toEpochMs(rl.secondary.resets_at);
              const isReset = resetsAtMs !== undefined && resetsAtMs <= nowMs;
              const used = isReset ? 0 : Math.max(0, Math.min(100, Math.round(rl.secondary.used_percent)));
              out.sevenDay = {
                usedPercent: used,
                remainingPercent: Math.max(0, 100 - used),
                resetsAtMs: isReset ? undefined : resetsAtMs,
              };
            }
            if (out.fiveHour || out.sevenDay) return out;
          } catch {
            // malformed line
          }
        }
      } finally {
        await fh.close();
      }
    }
  } catch {
    // codex sessions unavailable
  }
  return {};
}

export async function getAgentQuotaSummary(): Promise<{
  claude: AgentQuotaStatus;
  codex: AgentQuotaStatus;
}> {
  const nowMs = Date.now();
  const fiveHoursAgoIso = new Date(nowMs - 5 * 3600 * 1000).toISOString();

  const [claudeStored, codexLive, cooldownRes, recentRes] = await Promise.all([
    loadClaudeStoredQuota(),
    readLatestCodexQuota(),
    query<{ claude_cooldown_until: string | null; codex_cooldown_until: string | null }>(
      `SELECT claude_cooldown_until, codex_cooldown_until FROM projects`,
    ),
    query<{ agent_type: string; runs: number; tokens: number }>(
      `SELECT agent_type, COUNT(*) as runs, COALESCE(SUM(total_tokens), 0) as tokens
       FROM agent_executions
       WHERE started_at >= $1
       GROUP BY agent_type`,
      [fiveHoursAgoIso],
    ),
  ]);

  let claudeCooldownMs: number | undefined;
  let codexCooldownMs: number | undefined;
  for (const row of cooldownRes.rows) {
    if (row.claude_cooldown_until) {
      const ms = Date.parse(row.claude_cooldown_until);
      if (Number.isFinite(ms) && ms > nowMs && (!claudeCooldownMs || ms > claudeCooldownMs)) {
        claudeCooldownMs = ms;
      }
    }
    if (row.codex_cooldown_until) {
      const ms = Date.parse(row.codex_cooldown_until);
      if (Number.isFinite(ms) && ms > nowMs && (!codexCooldownMs || ms > codexCooldownMs)) {
        codexCooldownMs = ms;
      }
    }
  }

  const recentByAgent = new Map(recentRes.rows.map((r) => [r.agent_type, r]));
  const claudeRecent = recentByAgent.get('claude');
  const codexRecent = recentByAgent.get('codex');

  let claudeFiveHour: WindowQuota | undefined;
  let claudeSevenDay: WindowQuota | undefined;
  if (claudeStored) {
    if (claudeStored.fiveHourUsedPct !== undefined) {
      const isReset =
        claudeStored.fiveHourResetsAtMs !== undefined && claudeStored.fiveHourResetsAtMs <= nowMs;
      const used = isReset ? 0 : claudeStored.fiveHourUsedPct;
      claudeFiveHour = {
        usedPercent: used,
        remainingPercent: Math.max(0, 100 - used),
        resetsAtMs: isReset ? undefined : claudeStored.fiveHourResetsAtMs,
      };
    }
    if (claudeStored.sevenDayUsedPct !== undefined) {
      const isReset =
        claudeStored.sevenDayResetsAtMs !== undefined && claudeStored.sevenDayResetsAtMs <= nowMs;
      const used = isReset ? 0 : claudeStored.sevenDayUsedPct;
      claudeSevenDay = {
        usedPercent: used,
        remainingPercent: Math.max(0, 100 - used),
        resetsAtMs: isReset ? undefined : claudeStored.sevenDayResetsAtMs,
      };
    }
  }

  return {
    claude: {
      agent: 'claude',
      fiveHour: claudeFiveHour,
      sevenDay: claudeSevenDay,
      cooldownUntilMs: claudeCooldownMs,
      recent5hRuns: Number(claudeRecent?.runs || 0),
      recent5hTokens: Number(claudeRecent?.tokens || 0),
      updatedAt: claudeStored?.updatedAt,
    },
    codex: {
      agent: 'codex',
      fiveHour: codexLive.fiveHour,
      sevenDay: codexLive.sevenDay,
      cooldownUntilMs: codexCooldownMs,
      recent5hRuns: Number(codexRecent?.runs || 0),
      recent5hTokens: Number(codexRecent?.tokens || 0),
      updatedAt: codexLive.updatedAt,
    },
  };
}
