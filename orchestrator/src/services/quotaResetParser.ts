export interface QuotaResetParseResult {
  resetAt: Date;
  source: 'json_epoch' | 'json_iso' | 'relative' | 'clock_time' | 'fallback';
  rawHint?: string;
}

const SAFETY_BUFFER_MS = 90_000; // +90s buffer so the quota window has definitely rolled over
const FALLBACK_DELAY_MS = 15 * 60_000; // 15 minutes fallback if CLI gave no reset hint
const MAX_REASONABLE_DELAY_MS = 24 * 60 * 60_000; // cap sanity check at 24h

function clampAndBuffer(candidateMs: number, nowMs: number, addBuffer = true): Date {
  const buffered = addBuffer ? candidateMs + SAFETY_BUFFER_MS : candidateMs;
  const minMs = nowMs + 30_000; // at least 30s in the future
  const maxMs = nowMs + MAX_REASONABLE_DELAY_MS;
  return new Date(Math.min(Math.max(buffered, minMs), maxMs));
}

/**
 * Resolve a wall-clock hour:minute in an optional IANA timezone (e.g. "Asia/Tehran", "UTC", "America/Los_Angeles")
 * to the next UTC Date >= now.
 */
function resolveNextClockTime(
  hour24: number,
  minute: number,
  timeZone: string | undefined,
  now: Date,
): Date | null {
  if (hour24 < 0 || hour24 > 23 || minute < 0 || minute > 59) return null;

  // Validate timezone if provided; fall back to local system timezone if invalid
  let tz: string | undefined = timeZone;
  if (tz) {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(now);
    } catch {
      tz = undefined;
    }
  }

  if (!tz) {
    const target = new Date(now.getTime());
    target.setHours(hour24, minute, 0, 0);
    if (target.getTime() <= now.getTime()) {
      target.setDate(target.getDate() + 1);
    }
    return target;
  }

  // Extract current wall-clock parts in the target IANA timezone
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const getParts = (d: Date) => {
    const parts = fmt.formatToParts(d);
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? '0');
    let h = get('hour');
    if (h === 24) h = 0;
    return {
      year: get('year'),
      month: get('month'),
      day: get('day'),
      hour: h,
      minute: get('minute'),
      second: get('second'),
    };
  };

  const cur = getParts(now);
  // Compute the timezone's UTC offset at `now`: localWallAsUtc - nowUtc
  const curWallAsUtc = Date.UTC(cur.year, cur.month - 1, cur.day, cur.hour, cur.minute, cur.second);
  const offsetMs = curWallAsUtc - now.getTime();

  let targetWallAsUtc = Date.UTC(cur.year, cur.month - 1, cur.day, hour24, minute, 0);
  if (targetWallAsUtc <= curWallAsUtc) {
    targetWallAsUtc += 24 * 60 * 60_000;
  }
  let candidate = new Date(targetWallAsUtc - offsetMs);

  // One refinement pass in case DST changed between now and target
  const check = getParts(candidate);
  const checkWallAsUtc = Date.UTC(
    check.year,
    check.month - 1,
    check.day,
    check.hour,
    check.minute,
    check.second,
  );
  const diffMs = targetWallAsUtc - checkWallAsUtc;
  if (Math.abs(diffMs) > 1000 && Math.abs(diffMs) <= 2 * 60 * 60_000) {
    candidate = new Date(candidate.getTime() + diffMs);
  }
  return candidate;
}

/**
 * Extracts the exact quota/rate-limit reset timestamp from Claude Code CLI or Codex CLI output.
 * Adds a +90s safety buffer so auto-resume fires cleanly after the quota window resets.
 */
export function parseQuotaResetAt(
  stdout: string,
  stderr: string,
  now: Date = new Date(),
): QuotaResetParseResult {
  const combined = `${stderr || ''}\n${stdout || ''}`;
  const nowMs = now.getTime();

  // 1. JSON numeric epoch fields: "resetsAt": 1796058000 (seconds or ms), "resets_at", "reset_at"
  const epochMatch = combined.match(/"(?:resetsAt|resets_at|reset_at|resetAt)"\s*:\s*(\d{10,13})/);
  if (epochMatch?.[1]) {
    const rawNum = Number(epochMatch[1]);
    const ms = epochMatch[1].length >= 13 ? rawNum : rawNum * 1000;
    if (Number.isFinite(ms) && ms > nowMs - 60_000) {
      return {
        resetAt: clampAndBuffer(ms, nowMs),
        source: 'json_epoch',
        rawHint: epochMatch[0],
      };
    }
  }

  // 2. JSON ISO-8601 string fields: "resetsAt": "2026-11-30T17:30:00Z"
  const isoMatch = combined.match(
    /"(?:resetsAt|resets_at|reset_at|resetAt)"\s*:\s*"(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2}))"/,
  );
  if (isoMatch?.[1]) {
    const ms = Date.parse(isoMatch[1]);
    if (Number.isFinite(ms) && ms > nowMs - 60_000) {
      return {
        resetAt: clampAndBuffer(ms, nowMs),
        source: 'json_iso',
        rawHint: isoMatch[1],
      };
    }
  }

  // 3. Relative durations: "in 2 hours 15 minutes", "in 2h 30m", "in 45 minutes", "in 90 seconds", "Retry-After: 3600"
  const retryAfterMatch = combined.match(/retry[- ]after\s*[:=]\s*(\d+)/i);
  if (retryAfterMatch?.[1]) {
    const secs = Number(retryAfterMatch[1]);
    if (Number.isFinite(secs) && secs > 0) {
      return {
        resetAt: clampAndBuffer(nowMs + secs * 1000, nowMs),
        source: 'relative',
        rawHint: retryAfterMatch[0],
      };
    }
  }

  const relHmMatch = combined.match(
    /(?:resets?|try\s+again|available|wait)\s+(?:in\s+)?(\d+)\s*(?:hours?|hrs?|h)\s*(?:and\s+)?(\d+)\s*(?:minutes?|mins?|m)\b/i,
  );
  if (relHmMatch) {
    const ms = (Number(relHmMatch[1]) * 60 + Number(relHmMatch[2])) * 60_000;
    return {
      resetAt: clampAndBuffer(nowMs + ms, nowMs),
      source: 'relative',
      rawHint: relHmMatch[0],
    };
  }

  const relSingleMatch = combined.match(
    /(?:resets?|try\s+again|available|wait)\s+(?:in\s+)?(\d+)\s*(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b/i,
  );
  if (relSingleMatch) {
    const val = Number(relSingleMatch[1]);
    const unit = relSingleMatch[2].toLowerCase();
    const mult = unit.startsWith('h') ? 3600_000 : unit.startsWith('m') ? 60_000 : 1000;
    return {
      resetAt: clampAndBuffer(nowMs + val * mult, nowMs),
      source: 'relative',
      rawHint: relSingleMatch[0],
    };
  }

  // 4. Clock times:
  //    Claude: "resets 9pm (Asia/Tehran)", "resets 10:30pm (UTC)", "resets Nov 30, 9pm (Asia/Tehran)"
  //    Codex/generic: "try again at 21:00", "resets at 9:15 PM"
  const clockMatch = combined.match(
    /(?:resets?|try\s+again|available)\s+(?:at\s+)?(?:[A-Za-z]{3,9}\s+\d{1,2},?\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?(?:\s*\(([A-Za-z0-9_/+.-]+)\))?/i,
  );
  if (clockMatch && (clockMatch[2] !== undefined || clockMatch[3] !== undefined)) {
    let hour = Number(clockMatch[1]);
    const minute = clockMatch[2] ? Number(clockMatch[2]) : 0;
    const ampm = clockMatch[3]?.toLowerCase();
    const tz = clockMatch[4];

    if (ampm === 'pm' && hour < 12) hour += 12;
    if (ampm === 'am' && hour === 12) hour = 0;

    const resolved = resolveNextClockTime(hour, minute, tz, now);
    if (resolved) {
      return {
        resetAt: clampAndBuffer(resolved.getTime(), nowMs),
        source: 'clock_time',
        rawHint: clockMatch[0].trim(),
      };
    }
  }

  // 5. Safe fallback (15 minutes)
  return {
    resetAt: new Date(nowMs + FALLBACK_DELAY_MS),
    source: 'fallback',
  };
}
