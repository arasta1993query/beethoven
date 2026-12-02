export interface TopBarProps {
  agentsHealth: any;
  pendingApprovalsCount: number;
  unreadNotifsCount: number;
  isTelegramActive?: boolean;
  isGlobalSettingsActive?: boolean;
  onToggleActivity: () => void;
  onOpenGlobalSettings: () => void;
  onOpenTelegram: () => void;
  onOpenApprovals: () => void;
  onOpenNotifications: () => void;
  onSignOut: () => void;
}

export function TopBar({
  agentsHealth,
  pendingApprovalsCount,
  unreadNotifsCount,
  isTelegramActive,
  isGlobalSettingsActive,
  onToggleActivity,
  onOpenGlobalSettings,
  onOpenTelegram,
  onOpenApprovals,
  onOpenNotifications,
  onSignOut,
}: TopBarProps) {
  const activeCount = agentsHealth?.activeProcesses?.length || 0;
  const claudeReady = Boolean(agentsHealth?.claude?.authenticated);
  const codexReady = Boolean(agentsHealth?.codex?.authenticated);

  return (
    <header className="topbar">
      <div className="brand">
        <div className="brand-mark" aria-hidden="true">
          B
        </div>
        <h1>Beethoven</h1>
        <span className="brand-subtitle">Claude Code + Codex Orchestrator</span>
      </div>
      <div className="badges">
        <span className={claudeReady ? 'badge ok' : 'badge err'}>
          <span className={`status-dot ${claudeReady ? 'ok' : 'err'}`} />
          Claude: {claudeReady ? 'Ready' : 'Auth Needed'}
        </span>
        <span className={codexReady ? 'badge ok' : 'badge err'}>
          <span className={`status-dot ${codexReady ? 'ok' : 'err'}`} />
          Codex: {codexReady ? 'Ready' : 'Auth Needed'}
        </span>
        <button className={activeCount > 0 ? 'primary' : ''} onClick={onToggleActivity}>
          {activeCount > 0 && <span className="spinner" />}
          Live Activity
          <span className="tab-count">{activeCount}</span>
        </button>
        <button className={isGlobalSettingsActive ? 'primary' : ''} onClick={onOpenGlobalSettings}>
          Global Settings
        </button>
        <button className={isTelegramActive ? 'primary' : ''} onClick={onOpenTelegram}>
          Telegram Bot
        </button>
        <button onClick={onOpenApprovals}>
          Approvals
          {pendingApprovalsCount > 0 && <span className="tab-count">{pendingApprovalsCount}</span>}
        </button>
        <button onClick={onOpenNotifications}>
          Alerts
          {unreadNotifsCount > 0 && <span className="tab-count">{unreadNotifsCount}</span>}
        </button>
        <button onClick={onSignOut}>Sign Out</button>
      </div>
    </header>
  );
}
