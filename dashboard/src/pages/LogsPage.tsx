import { useState } from 'react';
import { apiFetch } from '../api/client';
import { statusBadgeClass } from '../utils/statusBadge';

export interface LogsPageProps {
  projectName: string;
  dbLogs: { executions: any[]; reviews: any[] };
}

export function LogsPage({ projectName, dbLogs }: LogsPageProps) {
  const [logFilter, setLogFilter] = useState<'all' | 'claude' | 'codex' | 'reviews'>('all');
  const [loadedExecLogs, setLoadedExecLogs] = useState<Record<string, any>>({});

  return (
    <div className="card">
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
        <div>
          <h3 style={{ margin: 0 }}>Persisted Agent Prompts &amp; Conversations — {projectName}</h3>
          <div className="muted">
            Stored permanently in SQLite (survives browser refresh &amp; system restarts).
          </div>
        </div>
        <div className="row" style={{ gap: 6 }}>
          <button
            className={logFilter === 'all' ? 'primary' : ''}
            onClick={() => setLogFilter('all')}
          >
            All ({dbLogs.executions.length})
          </button>
          <button
            className={logFilter === 'claude' ? 'primary' : ''}
            onClick={() => setLogFilter('claude')}
          >
            Claude
          </button>
          <button
            className={logFilter === 'codex' ? 'primary' : ''}
            onClick={() => setLogFilter('codex')}
          >
            Codex
          </button>
          <button
            className={logFilter === 'reviews' ? 'primary' : ''}
            onClick={() => setLogFilter('reviews')}
          >
            Reviews &amp; Fixes ({dbLogs.reviews.length})
          </button>
        </div>
      </div>

      {logFilter === 'reviews' ? (
        dbLogs.reviews.length === 0 ? (
          <p className="muted">No code reviews recorded yet.</p>
        ) : (
          dbLogs.reviews.map((r: any) => (
            <div key={r.id} className="card" style={{ background: '#0d1117' }}>
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
                <div>
                  <strong>{r.task_key}</strong> — Review Attempt #{r.attempt_number}{' '}
                  <span className={statusBadgeClass(r.decision)}>{r.decision}</span>
                </div>
                <span className="muted">{new Date(r.created_at).toLocaleString()}</span>
              </div>
              <p dir="auto" style={{ margin: '4px 0 8px' }}>
                {r.summary}
              </p>
              {r.issues?.length > 0 && (
                <ul>
                  {r.issues.map((iss: any, i: number) => (
                    <li key={i}>
                      <strong>[{iss.severity}]</strong> {iss.file}: {iss.description}
                    </li>
                  ))}
                </ul>
              )}
              {r.fix_prompt && (
                <details open>
                  <summary>Corrective Prompt Sent from Claude → Codex</summary>
                  <pre dir="auto">{r.fix_prompt}</pre>
                </details>
              )}
            </div>
          ))
        )
      ) : (
        dbLogs.executions
          .filter((ex) => logFilter === 'all' || ex.agent_type === logFilter)
          .map((ex: any) => {
            const sec = ex.duration_ms ? `${Math.round(ex.duration_ms / 1000)}s` : 'running';
            return (
              <div key={ex.id} className="card" style={{ background: '#0d1117' }}>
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
                  <button
                    onClick={async () => {
                      if (loadedExecLogs[ex.id]) return;
                      const res = await apiFetch<{ log: any }>(`/executions/${ex.id}/log`);
                      setLoadedExecLogs((prev) => ({ ...prev, [ex.id]: res.log }));
                    }}
                  >
                    {loadedExecLogs[ex.id]
                      ? 'Full Log Loaded ✓'
                      : 'Load Full Prompt & Output (JSON)'}
                  </button>
                  {ex.log_file_path && (
                    <span className="muted" style={{ fontSize: 11 }}>
                      Stored in JSON file
                    </span>
                  )}
                </div>

                {loadedExecLogs[ex.id] ? (
                  <div style={{ marginTop: 8 }}>
                    <details open>
                      <summary>Full Prompt Sent to {ex.agent_type.toUpperCase()}</summary>
                      <pre dir="auto">{loadedExecLogs[ex.id].prompt}</pre>
                    </details>
                    {loadedExecLogs[ex.id].parsedOutput && (
                      <details style={{ marginTop: 6 }}>
                        <summary>Structured Output</summary>
                        <pre dir="auto">
                          {JSON.stringify(loadedExecLogs[ex.id].parsedOutput, null, 2)}
                        </pre>
                      </details>
                    )}
                    {(loadedExecLogs[ex.id].rawStdout || loadedExecLogs[ex.id].rawStderr) && (
                      <details style={{ marginTop: 6 }}>
                        <summary>Raw Output / Stderr</summary>
                        {loadedExecLogs[ex.id].rawStdout && (
                          <pre dir="auto">
                            {String(loadedExecLogs[ex.id].rawStdout).slice(-12000)}
                          </pre>
                        )}
                        {loadedExecLogs[ex.id].rawStderr && (
                          <pre dir="auto">
                            {String(loadedExecLogs[ex.id].rawStderr).slice(-4000)}
                          </pre>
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
          })
      )}
    </div>
  );
}
