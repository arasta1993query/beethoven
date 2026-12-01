export interface WorktreeSessionsPanelProps {
  worktrees: any[];
  sessions: any[];
  liveLogs: string[];
  onClearLiveLogs: () => void;
}

export function WorktreeSessionsPanel({
  worktrees,
  sessions,
  liveLogs,
  onClearLiveLogs,
}: WorktreeSessionsPanelProps) {
  return (
    <>
      <div className="grid-2">
        <div className="card">
          <h4>Active Git Worktrees ({worktrees.length})</h4>
          {worktrees.map((w: any, i: number) => (
            <div key={i} className="muted" style={{ marginBottom: 4 }}>
              <code>{w.path}</code> ({w.branch || 'detached'})
            </div>
          ))}
        </div>
        <div className="card">
          <h4>Agent Sessions ({sessions.length})</h4>
          {sessions.slice(0, 8).map((s: any) => (
            <div key={s.id} className="muted" style={{ marginBottom: 4 }}>
              <strong>{s.agent_type}</strong>/{s.role}:{' '}
              <code>{s.external_session_id || 'pending'}</code> [{s.status}]
            </div>
          ))}
        </div>
      </div>

      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <h4 style={{ margin: 0 }}>Live Agent Output &amp; Events</h4>
          <button onClick={onClearLiveLogs}>Clear</button>
        </div>
        <pre>{liveLogs.join('\n') || 'Listening for live events...'}</pre>
      </div>
    </>
  );
}
