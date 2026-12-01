import { resumeProject } from '../api/projectsApi';

export interface CooldownBannersProps {
  project: any;
  nowTick: number;
  busy: boolean;
  runAction: (fn: () => Promise<void>) => Promise<void>;
}

export function CooldownBanners({ project, nowTick, busy, runAction }: CooldownBannersProps) {
  const activeTimers: Array<{ label: string; until: string; note: string }> = [];

  if (project.claude_cooldown_until && Date.parse(project.claude_cooldown_until) > nowTick) {
    activeTimers.push({
      label: 'Claude 5-Hour Cooldown (Codex keeps working!)',
      until: project.claude_cooldown_until,
      note: 'Reviews & docs auto-resume when timer finishes; Codex continues implementing tasks.',
    });
  }
  if (project.codex_cooldown_until && Date.parse(project.codex_cooldown_until) > nowTick) {
    activeTimers.push({
      label: 'Codex Cooldown (Claude keeps working!)',
      until: project.codex_cooldown_until,
      note: 'Implementation auto-resumes when timer finishes; Claude continues reviewing tasks.',
    });
  }
  if (project.status === 'PAUSED' && project.auto_resume_at) {
    activeTimers.push({
      label: 'Project Auto-Resume Scheduled',
      until: project.auto_resume_at,
      note: project.pause_reason || 'Quota limit reached — no manual approval needed.',
    });
  }

  if (activeTimers.length === 0) return null;

  return (
    <>
      {activeTimers.map((tm, idx) => {
        const targetMs = Date.parse(tm.until);
        const remainSec = Math.max(0, Math.floor((targetMs - nowTick) / 1000));
        const hrs = Math.floor(remainSec / 3600);
        const mins = Math.floor((remainSec % 3600) / 60);
        const secs = remainSec % 60;
        const countdown =
          hrs > 0 ? `${hrs}h ${mins}m ${secs}s` : mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;

        return (
          <div
            key={idx}
            style={{
              marginTop: 10,
              padding: '10px 12px',
              borderRadius: 6,
              background: '#2a1f0d',
              border: '1px solid #d29922',
              color: '#f2cc60',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 12,
              flexWrap: 'wrap',
            }}
          >
            <div>
              <strong>⏳ {tm.label}:</strong> {tm.note}
              <div style={{ fontSize: 12, opacity: 0.9, marginTop: 2 }}>
                Exact resume time: <strong>{new Date(targetMs).toLocaleTimeString()}</strong> (in{' '}
                <strong>{countdown}</strong>) — automatic, no manual approval needed.
              </div>
            </div>
            <button
              className="primary"
              disabled={busy}
              onClick={() => runAction(() => resumeProject(project.id))}
            >
              Resume / Clear Cooldown
            </button>
          </div>
        );
      })}
    </>
  );
}
