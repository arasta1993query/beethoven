import { apiFetch } from '../api/client';
import { statusBadgeClass } from '../utils/statusBadge';

export interface ExecutionPageProps {
  projectDetail: any;
  busy: boolean;
  nowTick: number;
  execMilestoneTab: string;
  setExecMilestoneTab: (tab: string) => void;
  liveLogs: string[];
  onClearLiveLogs: () => void;
  onSelectTask: (taskId: string) => void;
  runAction: (fn: () => Promise<void>) => Promise<void>;
}

export function ExecutionPage({
  projectDetail,
  busy,
  nowTick,
  execMilestoneTab,
  setExecMilestoneTab,
  liveLogs,
  onClearLiveLogs,
  onSelectTask,
  runAction,
}: ExecutionPageProps) {
  return (
    <>
      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div>
            <h2 style={{ margin: 0 }}>{projectDetail.project.name}</h2>
            <div className="muted">
              Milestone: <strong>{projectDetail.project.current_milestone}</strong> | Repo:{' '}
              <code>{projectDetail.project.repo_path}</code> | Branch:{' '}
              <code>{projectDetail.project.dev_branch}</code> | Workers:{' '}
              {projectDetail.project.max_concurrent_workers}
            </div>
          </div>
          <div className="row">
            {projectDetail.project.status === 'AWAITING_PLAN_APPROVAL' && (
              <button
                className="success"
                disabled={busy}
                onClick={() =>
                  runAction(() =>
                    apiFetch(`/projects/${projectDetail.project.id}/plan/approve`, {
                      method: 'POST',
                      body: JSON.stringify({ startImmediately: true }),
                    }),
                  )
                }
              >
                Approve Plan &amp; Start
              </button>
            )}
            {projectDetail.project.status === 'ACTIVE' ? (
              <button
                disabled={busy}
                onClick={() =>
                  runAction(() =>
                    apiFetch(`/projects/${projectDetail.project.id}/pause`, {
                      method: 'POST',
                    }),
                  )
                }
              >
                Pause Scheduling
              </button>
            ) : (
              ['PAUSED', 'AWAITING_HUMAN'].includes(projectDetail.project.status) && (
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
                  Resume Autonomous Dev
                </button>
              )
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

      {(() => {
        const allTasks: any[] = projectDetail.tasks || [];
        const activeStatuses = new Set([
          'IMPLEMENTING',
          'VERIFYING',
          'WAITING_FOR_REVIEW',
          'REVIEWING',
          'FIXING',
          'UPDATING_DOCUMENTATION',
          'COMMITTING',
          'PUSHING',
          'READY',
          'QUEUED',
          'AWAITING_APPROVAL',
          'AWAITING_HUMAN',
          'FAILED',
        ]);
        const inFlightStatuses = new Set([
          'IMPLEMENTING',
          'VERIFYING',
          'WAITING_FOR_REVIEW',
          'REVIEWING',
          'FIXING',
          'UPDATING_DOCUMENTATION',
          'COMMITTING',
          'PUSHING',
        ]);
        const activeTasks = allTasks.filter((t) => activeStatuses.has(t.status));
        const runningCount = allTasks.filter((t) => inFlightStatuses.has(t.status)).length;

        const orderedMilestoneKeys: string[] = [];
        const seenMs = new Set<string>();
        for (const m of projectDetail.milestones || []) {
          if (
            m.milestone_key &&
            allTasks.some((t) => (t.milestone || 'General') === m.milestone_key)
          ) {
            orderedMilestoneKeys.push(m.milestone_key);
            seenMs.add(m.milestone_key);
          }
        }
        for (const t of allTasks) {
          const key = t.milestone || 'General';
          if (!seenMs.has(key)) {
            orderedMilestoneKeys.push(key);
            seenMs.add(key);
          }
        }

        const effectiveTab =
          execMilestoneTab === 'ACTIVE' ||
          execMilestoneTab === 'ALL' ||
          orderedMilestoneKeys.includes(execMilestoneTab)
            ? execMilestoneTab
            : 'ACTIVE';

        const filteredTasks =
          effectiveTab === 'ACTIVE'
            ? activeTasks
            : effectiveTab === 'ALL'
              ? allTasks
              : allTasks.filter((t) => (t.milestone || 'General') === effectiveTab);

        return (
          <>
            <div className="card">
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
                <h4 style={{ margin: 0 }}>
                  Tasks ({filteredTasks.length}
                  {effectiveTab !== 'ALL' ? ` of ${allTasks.length}` : ''})
                </h4>
                <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  <button
                    className={effectiveTab === 'ACTIVE' ? 'primary' : ''}
                    onClick={() => setExecMilestoneTab('ACTIVE')}
                  >
                    {runningCount > 0 && <span className="spinner" />}
                    Active ({activeTasks.length})
                  </button>
                  {orderedMilestoneKeys.map((mKey) => {
                    const mTasks = allTasks.filter((t) => (t.milestone || 'General') === mKey);
                    const mDone = mTasks.filter((t) => t.status === 'COMPLETED').length;
                    const mAllDone = mTasks.length > 0 && mDone === mTasks.length;
                    const mRunning = mTasks.some((t) => inFlightStatuses.has(t.status));
                    return (
                      <button
                        key={mKey}
                        className={effectiveTab === mKey ? 'primary' : ''}
                        onClick={() => setExecMilestoneTab(mKey)}
                      >
                        {mRunning && <span className="spinner" />}
                        {mKey} ({mDone}/{mTasks.length}
                        {mAllDone ? ' ✓' : ''})
                      </button>
                    );
                  })}
                  <button
                    className={effectiveTab === 'ALL' ? 'primary' : ''}
                    onClick={() => setExecMilestoneTab('ALL')}
                  >
                    All ({allTasks.length})
                  </button>
                </div>
              </div>

              {filteredTasks.length === 0 ? (
                <p className="muted" style={{ margin: '8px 0' }}>
                  {effectiveTab === 'ACTIVE'
                    ? 'No active tasks right now. Select a milestone tab above to inspect completed tasks.'
                    : `No tasks in ${effectiveTab}.`}
                </p>
              ) : (
                <table>
                  <thead>
                    <tr>
                      <th>ID</th>
                      <th>Title</th>
                      <th>Status</th>
                      <th>Model / Effort</th>
                      <th>Deps</th>
                      <th>Reviews</th>
                      <th>Worktree / Branch</th>
                      <th>Commit</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredTasks.map((t: any) => {
                      const cModel = t.codex_model || projectDetail.project.codex_model || 'codex';
                      const cEffort =
                        t.codex_effort || projectDetail.project.codex_effort || 'medium';
                      const rModel =
                        t.review_model || projectDetail.project.claude_model || 'claude';
                      const rEffort =
                        t.review_effort || projectDetail.project.claude_effort || 'medium';
                      return (
                        <tr
                          key={t.id}
                          style={{ cursor: 'pointer' }}
                          onClick={() => onSelectTask(t.id)}
                        >
                          <td>
                            <strong>{t.task_key}</strong>
                          </td>
                          <td>{t.title}</td>
                          <td>
                            <span className={statusBadgeClass(t.status)}>
                              {t.awaiting_claude_cooldown ? 'WAITING REVIEW' : t.status}
                            </span>
                          </td>
                          <td style={{ whiteSpace: 'nowrap' }}>
                            <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                              <span className="badge info" style={{ fontSize: 10 }}>
                                {cModel} ({cEffort})
                              </span>
                              <span className="badge purple" style={{ fontSize: 10 }}>
                                {rModel} ({rEffort})
                              </span>
                            </div>
                          </td>
                          <td className="muted">{(t.dependencies || []).join(', ') || '—'}</td>
                          <td>
                            {t.review_attempts}/
                            {t.max_review_attempts || projectDetail.project.max_review_attempts}
                          </td>
                          <td className="muted">{t.branch_name || '—'}</td>
                          <td className="muted">
                            {t.commit_hash ? t.commit_hash.slice(0, 8) : '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>

            {filteredTasks.length > 0 && (
              <div className="card">
                <h4>
                  Task Dependency Graph{' '}
                  <span className="muted" style={{ fontWeight: 400, fontSize: 12 }}>
                    (
                    {effectiveTab === 'ACTIVE'
                      ? 'Active Tasks'
                      : effectiveTab === 'ALL'
                        ? 'All Milestones'
                        : effectiveTab}
                    )
                  </span>
                </h4>
                <div className="row" style={{ alignItems: 'stretch' }}>
                  {filteredTasks.map((t: any) => (
                    <div
                      key={t.id}
                      className="card"
                      style={{ margin: 0, minWidth: 190, cursor: 'pointer', flex: '0 1 auto' }}
                      onClick={() => onSelectTask(t.id)}
                    >
                      <div className="row" style={{ justifyContent: 'space-between' }}>
                        <strong>{t.task_key}</strong>
                        <span className={statusBadgeClass(t.status)}>{t.status}</span>
                      </div>
                      <div style={{ fontSize: 12, marginTop: 4 }}>{t.title}</div>
                      <div className="muted" style={{ marginTop: 4 }}>
                        {(t.dependencies || []).length > 0
                          ? `Depends on: ${(t.dependencies || []).join(', ')}`
                          : 'Root task (no prerequisites)'}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        );
      })()}

      <div className="grid-2">
        <div className="card">
          <h4>Active Git Worktrees ({projectDetail.worktrees?.length || 0})</h4>
          {(projectDetail.worktrees || []).map((w: any, i: number) => (
            <div key={i} className="muted" style={{ marginBottom: 4 }}>
              <code>{w.path}</code> ({w.branch || 'detached'})
            </div>
          ))}
        </div>
        <div className="card">
          <h4>Agent Sessions ({projectDetail.sessions?.length || 0})</h4>
          {(projectDetail.sessions || []).slice(0, 8).map((s: any) => (
            <div key={s.id} className="muted" style={{ marginBottom: 4 }}>
              <strong>{s.agent_type}</strong>/{s.role}:{' '}
              <code>{s.external_session_id || 'pending'}</code> [{s.status}]
            </div>
          ))}
        </div>
      </div>

      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <h4 style={{ margin: 0 }}>Live Agent Output &amp; Events</h4>
          <button onClick={onClearLiveLogs}>Clear</button>
        </div>
        <pre>{liveLogs.join('\n') || 'Listening for live events...'}</pre>
      </div>
    </>
  );
}
