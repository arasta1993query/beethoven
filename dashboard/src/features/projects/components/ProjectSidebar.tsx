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
      <button className="primary" onClick={onNewProject}>
        + Register / New Project
      </button>
      <div className="muted">Projects ({projects.length})</div>
      {projects.map((p) => (
        <div
          key={p.id}
          className={`project-item ${p.id === selectedProjectId ? 'selected' : ''}`}
          onClick={() => onSelectProject(p.id)}
        >
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <strong>{p.name}</strong>
            <span className={statusBadgeClass(p.status)}>{p.status}</span>
          </div>
          <div className="muted" style={{ marginTop: 4 }}>
            {p.completed_tasks ?? 0}/{p.total_tasks ?? 0} tasks | branch: {p.dev_branch}
          </div>
        </div>
      ))}
    </aside>
  );
}
