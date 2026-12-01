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
    <nav className="tabs" aria-label="Workspace sections">
      <button
        className={tab === 'roadmap' ? 'active' : ''}
        onClick={() => onSelectTab('roadmap')}
        disabled={!hasProject}
      >
        Roadmap &amp; Milestones
        <span className="tab-count">{milestonesCount}</span>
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
        Agent Logs
        <span className="tab-count">{executionsCount}</span>
      </button>
      <button
        className={tab === 'refinement' ? 'active' : ''}
        onClick={() => onSelectTab('refinement')}
        disabled={!hasProject}
      >
        Refinement Studio
      </button>
      <button
        className={tab === 'settings' ? 'active' : ''}
        onClick={() => onSelectTab('settings')}
        disabled={!hasProject}
      >
        Settings
      </button>
      <button
        className={tab === 'telegram' ? 'active' : ''}
        onClick={() => onSelectTab('telegram')}
      >
        Telegram Bot
      </button>
      <button
        className={tab === 'approvals' ? 'active' : ''}
        onClick={() => onSelectTab('approvals')}
      >
        Approvals
        {pendingApprovalsCount > 0 && <span className="tab-count">{pendingApprovalsCount}</span>}
      </button>
      <button
        className={tab === 'notifications' ? 'active' : ''}
        onClick={() => onSelectTab('notifications')}
      >
        Notifications
        {unreadNotifsCount > 0 && <span className="tab-count">{unreadNotifsCount}</span>}
      </button>
    </nav>
  );
}
