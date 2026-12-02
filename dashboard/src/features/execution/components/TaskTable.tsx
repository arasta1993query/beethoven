import { statusBadgeClass } from '../../../utils/statusBadge';

export const EXECUTION_ACTIVE_STATUSES = new Set([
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

export const EXECUTION_IN_FLIGHT_STATUSES = new Set([
  'IMPLEMENTING',
  'VERIFYING',
  'WAITING_FOR_REVIEW',
  'REVIEWING',
  'FIXING',
  'UPDATING_DOCUMENTATION',
  'COMMITTING',
  'PUSHING',
]);

export interface TaskTableProps {
  project: any;
  allTasks: any[];
  activeTasks: any[];
  filteredTasks: any[];
  orderedMilestoneKeys: string[];
  effectiveTab: string;
  runningCount: number;
  onSelectMilestoneTab: (tab: string) => void;
  onSelectTask: (taskId: string) => void;
}

export function TaskTable({
  project,
  allTasks,
  activeTasks,
  filteredTasks,
  orderedMilestoneKeys,
  effectiveTab,
  runningCount,
  onSelectMilestoneTab,
  onSelectTask,
}: TaskTableProps) {
  return (
    <div className="card">
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
        <h4 style={{ margin: 0 }}>
          Tasks ({filteredTasks.length}
          {effectiveTab !== 'ALL' ? ` of ${allTasks.length}` : ''})
        </h4>
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          <button
            className={effectiveTab === 'ACTIVE' ? 'primary' : ''}
            onClick={() => onSelectMilestoneTab('ACTIVE')}
          >
            {runningCount > 0 && <span className="spinner" />}
            Active ({activeTasks.length})
          </button>
          {orderedMilestoneKeys.map((mKey) => {
            const mTasks = allTasks.filter((t) => (t.milestone || 'General') === mKey);
            const mDone = mTasks.filter((t) => t.status === 'COMPLETED').length;
            const mAllDone = mTasks.length > 0 && mDone === mTasks.length;
            const mRunning = mTasks.some((t) => EXECUTION_IN_FLIGHT_STATUSES.has(t.status));
            return (
              <button
                key={mKey}
                className={effectiveTab === mKey ? 'primary' : ''}
                onClick={() => onSelectMilestoneTab(mKey)}
              >
                {mRunning && <span className="spinner" />}
                {mKey} ({mDone}/{mTasks.length}
                {mAllDone ? ' ✓' : ''})
              </button>
            );
          })}
          <button
            className={effectiveTab === 'ALL' ? 'primary' : ''}
            onClick={() => onSelectMilestoneTab('ALL')}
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
              const cModel = t.codex_model || project.codex_model || 'codex';
              const cEffort = t.codex_effort || project.codex_effort || 'medium';
              const rModel = t.review_model || project.claude_model || 'claude';
              const rEffort = t.review_effort || project.claude_effort || 'medium';
              return (
                <tr key={t.id} style={{ cursor: 'pointer' }} onClick={() => onSelectTask(t.id)}>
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
                    {t.executor === 'human' ? (
                      <span className="badge warn" style={{ fontSize: 10 }}>
                        👤 HUMAN ACTION
                      </span>
                    ) : (
                      <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                        <span className="badge info" style={{ fontSize: 10 }}>
                          {cModel} ({cEffort})
                        </span>
                        <span className="badge purple" style={{ fontSize: 10 }}>
                          {rModel} ({rEffort})
                        </span>
                      </div>
                    )}
                  </td>
                  <td className="muted">{(t.dependencies || []).join(', ') || '—'}</td>
                  <td>
                    {t.review_attempts}/{t.max_review_attempts || project.max_review_attempts}
                  </td>
                  <td className="muted">{t.branch_name || '—'}</td>
                  <td className="muted">{t.commit_hash ? t.commit_hash.slice(0, 8) : '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}
