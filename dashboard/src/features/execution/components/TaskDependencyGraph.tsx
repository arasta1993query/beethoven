import { statusBadgeClass } from '../../../utils/statusBadge';

export interface TaskDependencyGraphProps {
  tasks: any[];
  effectiveTab: string;
  onSelectTask: (taskId: string) => void;
}

export function TaskDependencyGraph({
  tasks,
  effectiveTab,
  onSelectTask,
}: TaskDependencyGraphProps) {
  if (tasks.length === 0) return null;

  const label =
    effectiveTab === 'ACTIVE'
      ? 'Active Tasks'
      : effectiveTab === 'ALL'
        ? 'All Milestones'
        : effectiveTab;

  return (
    <div className="card">
      <h4>
        Task Dependency Graph{' '}
        <span className="muted" style={{ fontWeight: 400, fontSize: 12 }}>
          ({label})
        </span>
      </h4>
      <div className="row" style={{ alignItems: 'stretch' }}>
        {tasks.map((t: any) => (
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
  );
}
