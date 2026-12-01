import { statusBadgeClass } from '../../../utils/statusBadge';

export interface ProjectSidebarProps {
  projects: any[];
  selectedProjectId: string | null;
  onNewProject: () => void;
  onSelectProject: (projectId: string) => void;
}

export function ProjectSidebar({
  projects,
  selectedProjectId,
  onNewProject,
  onSelectProject,
}: ProjectSidebarProps) {
  return (
    <aside className="sidebar">
      <button className="primary" style={{ width: '100%' }} onClick={onNewProject}>
        + Register / New Project
      </button>
      <div className="sidebar-section-title">Projects ({projects.length})</div>
      {projects.map((p) => {
        const completed = Number(p.completed_tasks ?? 0);
        const total = Number(p.total_tasks ?? 0);
        const pct = total > 0 ? Math.min(100, Math.round((completed / total) * 100)) : 0;

        return (
          <div
            key={p.id}
            className={`project-item ${p.id === selectedProjectId ? 'selected' : ''}`}
            onClick={() => onSelectProject(p.id)}
          >
            <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'nowrap' }}>
              <strong style={{ fontSize: 13.5 }}>{p.name}</strong>
              <span className={statusBadgeClass(p.status)}>{p.status}</span>
            </div>
            <div
              className="row muted"
              style={{ marginTop: 6, justifyContent: 'space-between', fontSize: 11.5 }}
            >
              <span>
                {completed}/{total} tasks {total > 0 ? `(${pct}%)` : ''}
              </span>
              <code>{p.dev_branch}</code>
            </div>
            {total > 0 && (
              <div className="project-progress-track">
                <div className="project-progress-fill" style={{ width: `${pct}%` }} />
              </div>
            )}
          </div>
        );
      })}
    </aside>
  );
}
