import { describe, expect, it } from 'vitest';
import { parseQuotaResetAt } from '../src/services/quotaResetParser.js';

describe('parseQuotaResetAt', () => {
  it('parses Claude 5-hour clock time with IANA timezone and adds +90s buffer', () => {
    // 2026-11-30T14:00:00Z = 17:30 Asia/Tehran (+03:30)
    const now = new Date('2026-11-30T14:00:00Z');
    const res = parseQuotaResetAt(
      '',
      "You've hit your limit · resets 9pm (Asia/Tehran)",
      now,
    );
    expect(res.source).toBe('clock_time');
    // 21:00 Asia/Tehran = 17:30:00Z, +90s buffer = 17:31:30Z
    expect(res.resetAt.toISOString()).toBe('2026-11-30T17:31:30.000Z');
  });

  it('rolls over clock time to next day when target hour already passed', () => {
    // 2026-11-30T20:00:00Z = 23:30 Asia/Tehran (+03:30)
    const now = new Date('2026-11-30T20:00:00Z');
    const res = parseQuotaResetAt('', 'resets 2am (Asia/Tehran)', now);
    expect(res.source).toBe('clock_time');
    // 02:00 Asia/Tehran on Dec 1 = 2026-11-30T22:30:00Z, +90s = 22:31:30Z
    expect(res.resetAt.toISOString()).toBe('2026-11-30T22:31:30.000Z');
  });

  it('parses JSON resetsAt epoch seconds', () => {
    const now = new Date('2026-11-30T14:00:00Z');
    const targetSec = Math.floor(Date.parse('2026-11-30T16:00:00Z') / 1000);
    const res = parseQuotaResetAt(`{"type":"rate_limit_event","resetsAt":${targetSec}}`, '', now);
    expect(res.source).toBe('json_epoch');
    expect(res.resetAt.toISOString()).toBe('2026-11-30T16:01:30.000Z');
  });

  it('parses relative hours and minutes', () => {
    const now = new Date('2026-11-30T14:00:00Z');
    const res = parseQuotaResetAt('', 'Usage limit reached. Try again in 2 hours 15 minutes.', now);
    expect(res.source).toBe('relative');
    expect(res.resetAt.toISOString()).toBe('2026-11-30T16:16:30.000Z');
  });

  it('falls back to +15m when no reset hint is present', () => {
    const now = new Date('2026-11-30T14:00:00Z');
    const res = parseQuotaResetAt('', '429 Too Many Requests', now);
    expect(res.source).toBe('fallback');
    expect(res.resetAt.toISOString()).toBe('2026-11-30T14:15:00.000Z');
  });
});
