import { useState } from 'react';
import { apiFetch } from '../api/client';
import { statusBadgeClass } from '../utils/statusBadge';

export interface RoadmapPageProps {
  projectDetail: any;
  busy: boolean;
  thinkingSec: number;
  nowTick: number;
  runAction: (fn: () => Promise<void>) => Promise<void>;
  setBannerSuccess: (msg: string) => void;
  onGoToExecution: () => void;
}

export function RoadmapPage({
  projectDetail,
  busy,
  thinkingSec,
  nowTick,
  runAction,
  setBannerSuccess,
  onGoToExecution,
}: RoadmapPageProps) {
  const [runningMilestoneKey, setRunningMilestoneKey] = useState<string | null>(null);

  return (
    <>
      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div>
            <h2 style={{ margin: 0 }}>Roadmap &amp; Milestones — {projectDetail.project.name}</h2>
            <div className="muted">
              Claude scans your roadmap/tasks docs and codebase to detect completed vs remaining
              milestones.
              {projectDetail.project.auto_continue_milestones && (
                <span className="badge ok" style={{ marginLeft: 8 }}>
                  DO IT ALL ACTIVE
                </span>
              )}
            </div>
          </div>
          <div className="row">
            <button
              disabled={busy}
              onClick={() =>
                runAction(async () => {
                  setBannerSuccess('');
                  const out = await apiFetch<any>(
                    `/projects/${projectDetail.project.id}/roadmap/discover`,
                    { method: 'POST' },
                  );
                  setBannerSuccess(
                    `Detected ${out.milestones?.length ?? 0} milestones from: ${(out.detectedFiles || []).join(', ') || 'repository docs'}`,
                  );
                })
              }
            >
              {busy ? `Scanning (${thinkingSec}s)...` : 'Scan Roadmap with Claude'}
            </button>
            {projectDetail.project.auto_continue_milestones ? (
              <button
                className="danger"
                disabled={busy}
                onClick={() =>
                  runAction(async () => {
                    await apiFetch(`/projects/${projectDetail.project.id}/roadmap/stop-auto`, {
                      method: 'POST',
                    });
                    setBannerSuccess('Auto-continue stopped (active tasks will finish safely).');
                  })
                }
              >
                Stop Auto-Continue
              </button>
            ) : (
              <button
                className="success"
                disabled={busy}
                onClick={() =>
                  runAction(async () => {
                    setBannerSuccess('');
                    await apiFetch(`/projects/${projectDetail.project.id}/roadmap/do-it-all`, {
                      method: 'POST',
                    });
                    setBannerSuccess(
                      'Do It All started! Beethoven will run remaining milestones automatically (in parallel where safe).',
                    );
                    onGoToExecution();
                  })
                }
              >
                {busy ? `Planning (${thinkingSec}s)...` : 'Do It All (Auto)'}
              </button>
            )}
          </div>
        </div>
        {(() => {
          const p = projectDetail.project;
          const activeTimers: Array<{ label: string; until: string; note: string }> = [];
          if (p.claude_cooldown_until && Date.parse(p.claude_cooldown_until) > nowTick) {
            activeTimers.push({
              label: 'Claude 5-Hour Cooldown (Codex keeps working!)',
              until: p.claude_cooldown_until,
              note: 'Reviews & docs auto-resume when timer finishes; Codex continues implementing tasks.',
            });
          }
          if (p.codex_cooldown_until && Date.parse(p.codex_cooldown_until) > nowTick) {
            activeTimers.push({
              label: 'Codex Cooldown (Claude keeps working!)',
              until: p.codex_cooldown_until,
              note: 'Implementation auto-resumes when timer finishes; Claude continues reviewing tasks.',
            });
          }
          if (p.status === 'PAUSED' && p.auto_resume_at) {
            activeTimers.push({
              label: 'Project Auto-Resume Scheduled',
              until: p.auto_resume_at,
              note: p.pause_reason || 'Quota limit reached — no manual approval needed.',
            });
          }
          if (activeTimers.length === 0) return null;
          return activeTimers.map((tm, idx) => {
            const targetMs = Date.parse(tm.until);
            const remainSec = Math.max(0, Math.floor((targetMs - nowTick) / 1000));
            const hrs = Math.floor(remainSec / 3600);
            const mins = Math.floor((remainSec % 3600) / 60);
            const secs = remainSec % 60;
            const countdown =
              hrs > 0
                ? `${hrs}h ${mins}m ${secs}s`
                : mins > 0
                  ? `${mins}m ${secs}s`
                  : `${secs}s`;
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
                    Exact resume time:{' '}
                    <strong>{new Date(targetMs).toLocaleTimeString()}</strong> (in{' '}
                    <strong>{countdown}</strong>) — automatic, no manual approval needed.
                  </div>
                </div>
                <button
                  className="primary"
                  disabled={busy}
                  onClick={() =>
                    runAction(() =>
                      apiFetch(`/projects/${projectDetail.project.id}/resume`, {
                        method: 'POST',
                      }),
                    )
                  }
                >
                  Resume / Clear Cooldown
                </button>
              </div>
            );
          });
        })()}
      </div>

      {(projectDetail.milestones || []).length === 0 ? (
        <div className="card">
          <p className="muted">
            No milestones scanned yet. Click <strong>Scan Roadmap with Claude</strong> to
            automatically detect your project's roadmap, completed work, and remaining milestones.
          </p>
        </div>
      ) : (
        <div className="grid-2">
          <div className="card">
            <h4>
              Remaining &amp; Active Milestones (
              {(projectDetail.milestones || []).filter((m: any) => m.status !== 'completed').length}
              )
            </h4>
            {(projectDetail.milestones || [])
              .filter((m: any) => m.status !== 'completed')
              .map((m: any) => {
                const mTasks = (projectDetail.tasks || []).filter(
                  (t: any) => t.milestone === m.milestone_key,
                );
                const doneTasks = mTasks.filter((t: any) => t.status === 'COMPLETED').length;
                const activeSubTasks = mTasks.filter((t: any) =>
                  [
                    'IMPLEMENTING',
                    'VERIFYING',
                    'REVIEWING',
                    'FIXING',
                    'UPDATING_DOCUMENTATION',
                    'COMMITTING',
                    'PUSHING',
                  ].includes(t.status),
                );
                const isRunning =
                  m.status === 'in_progress' || runningMilestoneKey === m.milestone_key;
                return (
                  <div
                    key={m.id}
                    className="card"
                    style={{
                      background: isRunning ? '#151226' : '#0d1117',
                      borderColor: isRunning ? '#bc8cff' : '#30363d',
                      marginBottom: 10,
                    }}
                  >
                    <div className="row" style={{ justifyContent: 'space-between' }}>
                      <div>
                        {isRunning && <span className="spinner" />}
                        <strong>
                          {m.milestone_key}: {m.title}
                        </strong>{' '}
                        <span className={statusBadgeClass(m.status.toUpperCase())}>
                          {isRunning ? 'in_progress' : m.status}
                        </span>
                        {m.parallelizable && (
                          <span className="badge info" style={{ marginLeft: 6 }}>
                            parallelizable
                          </span>
                        )}
                      </div>
                      <button
                        className="primary"
                        disabled={busy || isRunning}
                        onClick={() =>
                          runAction(async () => {
                            setBannerSuccess('');
                            setRunningMilestoneKey(m.milestone_key);
                            try {
                              await apiFetch(
                                `/projects/${projectDetail.project.id}/milestones/${encodeURIComponent(m.milestone_key)}/run`,
                                { method: 'POST' },
                              );
                              setBannerSuccess(`Started milestone ${m.milestone_key}!`);
                              onGoToExecution();
                            } finally {
                              setRunningMilestoneKey(null);
                            }
                          })
                        }
                      >
                        {isRunning ? (
                          <>
                            <span className="spinner" />
                            {runningMilestoneKey === m.milestone_key
                              ? `Planning (${thinkingSec}s)...`
                              : 'Running...'}
                          </>
                        ) : (
                          'Run This Milestone'
                        )}
                      </button>
                    </div>
                    {isRunning && (
                      <div className="muted" style={{ color: '#bc8cff', marginTop: 6 }}>
                        {activeSubTasks.length > 0
                          ? `Active: ${activeSubTasks.map((t: any) => `${t.task_key} (${t.status})`).join(', ')}`
                          : runningMilestoneKey === m.milestone_key
                            ? `Claude is generating tasks for ${m.milestone_key}... (${thinkingSec}s)`
                            : 'Orchestrating tasks...'}
                      </div>
                    )}
                    <p dir="auto" className="muted" style={{ margin: '6px 0' }}>
                      {m.description}
                    </p>
                    <div className="muted" style={{ fontSize: 11 }}>
                      Deps: {(m.dependencies || []).join(', ') || 'None'}
                      {m.source_doc ? ` | Source: ${m.source_doc}` : ''}
                      {mTasks.length > 0 ? ` | Tasks: ${doneTasks}/${mTasks.length}` : ''}
                    </div>
                  </div>
                );
              })}
          </div>

          <div className="card">
            <h4>
              Completed Milestones (
              {(projectDetail.milestones || []).filter((m: any) => m.status === 'completed').length}
              )
            </h4>
            {(projectDetail.milestones || [])
              .filter((m: any) => m.status === 'completed')
              .map((m: any) => (
                <div
                  key={m.id}
                  className="card"
                  style={{ background: '#0d1117', borderColor: '#234d2c', marginBottom: 10 }}
                >
                  <div className="row" style={{ justifyContent: 'space-between' }}>
                    <strong>
                      ✓ {m.milestone_key}: {m.title}
                    </strong>
                    <span className="badge ok">completed</span>
                  </div>
                  <p dir="auto" className="muted" style={{ margin: '6px 0' }}>
                    {m.description}
                  </p>
                  {m.source_doc && (
                    <div className="muted" style={{ fontSize: 11 }}>
                      Source: {m.source_doc}
                    </div>
                  )}
                </div>
              ))}
          </div>
        </div>
      )}
    </>
  );
}
