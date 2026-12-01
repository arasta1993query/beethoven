import { statusBadgeClass } from '../../../utils/statusBadge';

const IN_FLIGHT_TASK_STATUSES = new Set([
  'IMPLEMENTING',
  'VERIFYING',
  'REVIEWING',
  'FIXING',
  'UPDATING_DOCUMENTATION',
  'COMMITTING',
  'PUSHING',
]);

export interface ActiveMilestoneCardProps {
  milestone: any;
  tasks: any[];
  busy: boolean;
  thinkingSec: number;
  runningMilestoneKey: string | null;
  onRunMilestone: (milestoneKey: string) => void;
}

export function ActiveMilestoneCard({
  milestone: m,
  tasks,
  busy,
  thinkingSec,
  runningMilestoneKey,
  onRunMilestone,
}: ActiveMilestoneCardProps) {
  const doneTasks = tasks.filter((t: any) => t.status === 'COMPLETED').length;
  const activeSubTasks = tasks.filter((t: any) => IN_FLIGHT_TASK_STATUSES.has(t.status));
  const isRunning = m.status === 'in_progress' || runningMilestoneKey === m.milestone_key;

  return (
    <div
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
          onClick={() => onRunMilestone(m.milestone_key)}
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
        {tasks.length > 0 ? ` | Tasks: ${doneTasks}/${tasks.length}` : ''}
      </div>
    </div>
  );
}

export function CompletedMilestoneCard({ milestone: m }: { milestone: any }) {
  return (
    <div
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
  );
}
