export interface TopBarProps {
  agentsHealth: any;
  pendingApprovalsCount: number;
  unreadNotifsCount: number;
  onToggleActivity: () => void;
  onOpenApprovals: () => void;
  onOpenNotifications: () => void;
  onSignOut: () => void;
}

export function TopBar({
  agentsHealth,
  pendingApprovalsCount,
  unreadNotifsCount,
  onToggleActivity,
  onOpenApprovals,
  onOpenNotifications,
  onSignOut,
}: TopBarProps) {
  const activeCount = agentsHealth?.activeProcesses?.length || 0;

  return (
    <header className="topbar">
      <div className="row">
        <h1>Beethoven</h1>
        <span className="muted">Claude Code + Codex Orchestrator</span>
      </div>
      <div className="badges">
        <span className={agentsHealth?.claude?.authenticated ? 'badge ok' : 'badge err'}>
          Claude: {agentsHealth?.claude?.authenticated ? 'Ready' : 'Auth Needed'}
        </span>
        <span className={agentsHealth?.codex?.authenticated ? 'badge ok' : 'badge err'}>
          Codex: {agentsHealth?.codex?.authenticated ? 'Ready' : 'Auth Needed'}
        </span>
        <button className={activeCount > 0 ? 'primary' : ''} onClick={onToggleActivity}>
          {activeCount > 0 && <span className="spinner" />}
          Live Activity ({activeCount})
        </button>
        <button onClick={onOpenApprovals}>Approvals ({pendingApprovalsCount})</button>
        <button onClick={onOpenNotifications}>Alerts ({unreadNotifsCount})</button>
        <button onClick={onSignOut}>Sign Out</button>
      </div>
    </header>
  );
}
