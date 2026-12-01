import { statusBadgeClass } from '../../../utils/statusBadge';

export interface ExecutionLogCardProps {
  execution: any;
  loadedLog?: any;
  onLoadFullLog: (executionId: string) => void;
}

export function ExecutionLogCard({
  execution: ex,
  loadedLog,
  onLoadFullLog,
}: ExecutionLogCardProps) {
  const sec = ex.duration_ms ? `${Math.round(ex.duration_ms / 1000)}s` : 'running';

  return (
    <div className="card" style={{ background: '#0d1117' }}>
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
        <div>
          <span
            className={`badge ${ex.agent_type === 'claude' ? 'purple' : 'info'}`}
            style={{ marginRight: 6 }}
          >
            {ex.agent_type.toUpperCase()}
          </span>
          <strong>{ex.phase}</strong>
          {ex.task_key && (
            <span className="muted" style={{ marginLeft: 8 }}>
              [{ex.task_key}: {ex.task_title}]
            </span>
          )}
          <span
            className={statusBadgeClass(
              ex.status === 'succeeded'
                ? 'COMPLETED'
                : ex.status === 'running'
                  ? 'IMPLEMENTING'
                  : 'FAILED',
            )}
            style={{ marginLeft: 8 }}
          >
            {ex.status} ({sec})
          </span>
        </div>
        <span className="muted">{new Date(ex.started_at).toLocaleString()}</span>
      </div>

      <div className="row" style={{ marginTop: 6, gap: 8 }}>
        <button onClick={() => onLoadFullLog(ex.id)}>
          {loadedLog ? 'Full Log Loaded ✓' : 'Load Full Prompt & Output (JSON)'}
        </button>
        {ex.log_file_path && (
          <span className="muted" style={{ fontSize: 11 }}>
            Stored in JSON file
          </span>
        )}
      </div>

      {loadedLog ? (
        <div style={{ marginTop: 8 }}>
          <details open>
            <summary>Full Prompt Sent to {ex.agent_type.toUpperCase()}</summary>
            <pre dir="auto">{loadedLog.prompt}</pre>
          </details>
          {loadedLog.parsedOutput && (
            <details style={{ marginTop: 6 }}>
              <summary>Structured Output</summary>
              <pre dir="auto">{JSON.stringify(loadedLog.parsedOutput, null, 2)}</pre>
            </details>
          )}
          {(loadedLog.rawStdout || loadedLog.rawStderr) && (
            <details style={{ marginTop: 6 }}>
              <summary>Raw Output / Stderr</summary>
              {loadedLog.rawStdout && (
                <pre dir="auto">{String(loadedLog.rawStdout).slice(-12000)}</pre>
              )}
              {loadedLog.rawStderr && (
                <pre dir="auto">{String(loadedLog.rawStderr).slice(-4000)}</pre>
              )}
            </details>
          )}
        </div>
      ) : (
        ex.prompt_preview && (
          <pre dir="auto" style={{ marginTop: 6, maxHeight: 110, fontSize: 11 }}>
            {ex.prompt_preview}
          </pre>
        )
      )}

      {ex.error_message && (
        <div style={{ color: '#f85149', fontSize: 12, marginTop: 6 }}>
          Error: {ex.error_message}
        </div>
      )}
    </div>
  );
}
