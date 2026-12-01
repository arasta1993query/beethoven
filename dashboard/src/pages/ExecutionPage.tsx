import { approvePlan } from '../features/execution/api/executionApi';
import { TaskDependencyGraph } from '../features/execution/components/TaskDependencyGraph';
import {
  EXECUTION_ACTIVE_STATUSES,
  EXECUTION_IN_FLIGHT_STATUSES,
  TaskTable,
} from '../features/execution/components/TaskTable';
import { WorktreeSessionsPanel } from '../features/execution/components/WorktreeSessionsPanel';
import { pauseProject, resumeProject } from '../features/projects/api/projectsApi';
import { CooldownBanners } from '../features/projects/components/CooldownBanners';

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
  const allTasks: any[] = projectDetail.tasks || [];
  const activeTasks = allTasks.filter((t) => EXECUTION_ACTIVE_STATUSES.has(t.status));
  const runningCount = allTasks.filter((t) => EXECUTION_IN_FLIGHT_STATUSES.has(t.status)).length;

  const orderedMilestoneKeys: string[] = [];
  const seenMs = new Set<string>();
  for (const m of projectDetail.milestones || []) {
    if (m.milestone_key && allTasks.some((t) => (t.milestone || 'General') === m.milestone_key)) {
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
                onClick={() => runAction(() => approvePlan(projectDetail.project.id, true))}
              >
                Approve Plan &amp; Start
              </button>
            )}
            {projectDetail.project.status === 'ACTIVE' ? (
              <button
                disabled={busy}
                onClick={() => runAction(() => pauseProject(projectDetail.project.id))}
              >
                Pause Scheduling
              </button>
            ) : (
              ['PAUSED', 'AWAITING_HUMAN'].includes(projectDetail.project.status) && (
                <button
                  className="primary"
                  disabled={busy}
                  onClick={() => runAction(() => resumeProject(projectDetail.project.id))}
                >
                  Resume Autonomous Dev
                </button>
              )
            )}
          </div>
        </div>
        <CooldownBanners
          project={projectDetail.project}
          nowTick={nowTick}
          busy={busy}
          runAction={runAction}
        />
      </div>

      <TaskTable
        project={projectDetail.project}
        allTasks={allTasks}
        activeTasks={activeTasks}
        filteredTasks={filteredTasks}
        orderedMilestoneKeys={orderedMilestoneKeys}
        effectiveTab={effectiveTab}
        runningCount={runningCount}
        onSelectMilestoneTab={setExecMilestoneTab}
        onSelectTask={onSelectTask}
      />

      <TaskDependencyGraph
        tasks={filteredTasks}
        effectiveTab={effectiveTab}
        onSelectTask={onSelectTask}
      />

      <WorktreeSessionsPanel
        worktrees={projectDetail.worktrees || []}
        sessions={projectDetail.sessions || []}
        liveLogs={liveLogs}
        onClearLiveLogs={onClearLiveLogs}
      />
    </>
  );
}
