import type { DashboardTab } from '../../../utils/router';

export interface DashboardTabsProps {
  tab: DashboardTab;
  hasProject: boolean;
  milestonesCount: number;
  executionsCount: number;
  pendingApprovalsCount: number;
  unreadNotifsCount: number;
  onSelectTab: (tab: DashboardTab) => void;
}

export function DashboardTabs({
  tab,
  hasProject,
  milestonesCount,
  executionsCount,
  pendingApprovalsCount,
  unreadNotifsCount,
  onSelectTab,
}: DashboardTabsProps) {
  return (
    <div className="tabs">
      <button
        className={tab === 'roadmap' ? 'active' : ''}
        onClick={() => onSelectTab('roadmap')}
        disabled={!hasProject}
      >
        Roadmap &amp; Milestones ({milestonesCount})
      </button>
      <button
        className={tab === 'execution' ? 'active' : ''}
        onClick={() => onSelectTab('execution')}
      >
        Active Execution
      </button>
      <button
        className={tab === 'analytics' ? 'active' : ''}
        onClick={() => onSelectTab('analytics')}
        disabled={!hasProject}
      >
        Analytics &amp; Cost
      </button>
      <button
        className={tab === 'logs' ? 'active' : ''}
        onClick={() => onSelectTab('logs')}
        disabled={!hasProject}
      >
        Agent Logs ({executionsCount})
      </button>
      <button
        className={tab === 'refinement' ? 'active' : ''}
        onClick={() => onSelectTab('refinement')}
        disabled={!hasProject}
      >
        Refinement Studio (No-Code)
      </button>
      <button
        className={tab === 'settings' ? 'active' : ''}
        onClick={() => onSelectTab('settings')}
        disabled={!hasProject}
      >
        Project Settings
      </button>
      <button
        className={tab === 'approvals' ? 'active' : ''}
        onClick={() => onSelectTab('approvals')}
      >
        Human Approvals ({pendingApprovalsCount})
      </button>
      <button
        className={tab === 'notifications' ? 'active' : ''}
        onClick={() => onSelectTab('notifications')}
      >
        Notifications ({unreadNotifsCount})
      </button>
    </div>
  );
}
