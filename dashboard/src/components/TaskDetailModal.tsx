import { useEffect, useState } from 'react';
import { apiFetch } from '../api/client';

interface TaskDetailProps {
  taskId: string;
  onClose: () => void;
  onUpdated: () => void;
}

export function TaskDetailModal({ taskId, onClose, onUpdated }: TaskDetailProps) {
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [manualSessionId, setManualSessionId] = useState('');
  const [manualMsg, setManualMsg] = useState('');
  const [manualReply, setManualReply] = useState('');
  const [editPrompt, setEditPrompt] = useState('');

  async function load() {
    try {
      const res = await apiFetch<any>(`/tasks/${taskId}`);
      setData(res);
      setEditPrompt(res.task?.implementation_prompt || '');
      if (res.sessions?.length && !manualSessionId) {
        setManualSessionId(res.sessions[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  useEffect(() => {
    void load();
  }, [taskId]);

  async function action(fn: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await fn();
      await load();
      onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  if (!data) {
    return (
      <div className="modal-backdrop" onClick={onClose}>
        <div className="modal" onClick={(e) => e.stopPropagation()}>
          <p>{error || 'Loading task details...'}</p>
        </div>
      </div>
    );
  }

  const { task, executions, reviews, transitions, sessions } = data;
  const canEdit = ['PLANNING', 'TASK_READY', 'AWAITING_HUMAN', 'FAILED'].includes(task.status);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
          <div>
            <h2 style={{ margin: 0 }}>
              {task.task_key}: {task.title}
            </h2>
            <div className="muted">
              Status: <strong>{task.status}</strong> | Branch: {task.branch_name || '—'} | Commit:{' '}
              {task.commit_hash ? task.commit_hash.slice(0, 10) : '—'} | Review attempts:{' '}
              {task.review_attempts}
            </div>
          </div>
          <button onClick={onClose}>Close</button>
        </div>

        {error && <div className="card" style={{ borderColor: '#f85149' }}>{error}</div>}

        <div className="row" style={{ marginBottom: 14 }}>
          <button
            disabled={busy}
            className="primary"
            onClick={() => action(() => apiFetch(`/tasks/${taskId}/retry`, { method: 'POST', body: JSON.stringify({ resetSession: false }) }))}
          >
            Retry (Keep Session)
          </button>
          <button
            disabled={busy}
            onClick={() => action(() => apiFetch(`/tasks/${taskId}/retry`, { method: 'POST', body: JSON.stringify({ resetSession: true }) }))}
          >
            Reassign (Fresh Session)
          </button>
          <button
            disabled={busy}
            className="danger"
            onClick={() => action(() => apiFetch(`/tasks/${taskId}/cancel`, { method: 'POST' }))}
          >
            Cancel Active
          </button>
          <button
            disabled={busy}
            onClick={() => {
              if (window.confirm(`Skip task ${task.task_key}? Dependent tasks will be unblocked.`)) {
                void action(() =>
                  apiFetch(`/tasks/${taskId}/skip`, {
                    method: 'POST',
                    body: JSON.stringify({ confirm: true, reason: 'Skipped from dashboard' }),
                  }),
                );
              }
            }}
          >
            Skip Task
          </button>
        </div>

        <div className="card">
          <h4>Implementation Prompt & Acceptance Criteria</h4>
          <p className="muted">{task.description}</p>
          <textarea
            rows={4}
            value={editPrompt}
            disabled={!canEdit}
            onChange={(e) => setEditPrompt(e.target.value)}
          />
          {canEdit && (
            <button
              style={{ marginTop: 8 }}
              disabled={busy}
              onClick={() =>
                action(() =>
                  apiFetch(`/tasks/${taskId}`, {
                    method: 'PATCH',
                    body: JSON.stringify({ implementationPrompt: editPrompt }),
                  }),
                )
              }
            >
              Save Prompt Changes
            </button>
          )}
          <ul>
            {(task.acceptance_criteria || []).map((c: string, i: number) => (
              <li key={i}>{c}</li>
            ))}
          </ul>
          <div className="muted">
            Dependencies: {(task.dependencies || []).join(', ') || 'None'} | Allowed files:{' '}
            {(task.allowed_files || []).join(', ') || 'Any'}
          </div>
        </div>

        {sessions?.length > 0 && (
          <div className="card">
            <h4>Manual Message to Existing Agent Session</h4>
            <div className="row">
              <select
                style={{ maxWidth: 360 }}
                value={manualSessionId}
                onChange={(e) => setManualSessionId(e.target.value)}
              >
                {sessions.map((s: any) => (
                  <option key={s.id} value={s.id}>
                    {s.agent_type} ({s.role}) — {s.external_session_id || s.id.slice(0, 8)} [{s.status}]
                  </option>
                ))}
              </select>
              <input
                placeholder="Send a manual instruction to this session..."
                value={manualMsg}
                onChange={(e) => setManualMsg(e.target.value)}
              />
              <button
                disabled={busy || !manualMsg.trim()}
                className="primary"
                onClick={() =>
                  action(async () => {
                    const out = await apiFetch<any>(`/sessions/${manualSessionId}/message`, {
                      method: 'POST',
                      body: JSON.stringify({ message: manualMsg }),
                    });
                    setManualReply(out.result?.textOutput || JSON.stringify(out.result));
                    setManualMsg('');
                  })
                }
              >
                Send
              </button>
            </div>
            {manualReply && <pre style={{ marginTop: 8 }}>{manualReply}</pre>}
          </div>
        )}

        <div className="card">
          <h4>Claude Reviews & Diffs ({reviews.length})</h4>
          {reviews.length === 0 && <p className="muted">No reviews recorded yet.</p>}
          {reviews.map((r: any) => (
            <div key={r.id} style={{ borderTop: '1px solid #30363d', paddingTop: 10, marginTop: 10 }}>
              <div className="row">
                <strong>Attempt #{r.attempt_number}</strong>
                <span className={`badge ${r.decision === 'approved' ? 'ok' : 'err'}`}>
                  {r.decision}
                </span>
                <span className="muted">{new Date(r.created_at).toLocaleString()}</span>
              </div>
              <p>{r.summary}</p>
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
                <>
                  <div className="muted">Corrective Prompt sent to Codex:</div>
                  <pre>{r.fix_prompt}</pre>
                </>
              )}
              {r.verification_results?.length > 0 && (
                <details>
                  <summary>Verification Results ({r.verification_results.length})</summary>
                  <pre>{JSON.stringify(r.verification_results, null, 2)}</pre>
                </details>
              )}
              {r.git_diff && (
                <details>
                  <summary>Git Diff ({(r.changed_files || []).length} files)</summary>
                  <pre>{r.git_diff}</pre>
                </details>
              )}
            </div>
          ))}
        </div>

        <div className="card">
          <h4>Agent Executions ({executions.length})</h4>
          {executions.map((ex: any) => (
            <details key={ex.id} style={{ marginBottom: 8 }}>
              <summary>
                <strong>{ex.agent_type}</strong> / {ex.phase} — {ex.status} ({ex.duration_ms ?? 0}ms)
              </summary>
              <div className="muted">Prompt:</div>
              <pre>{ex.prompt}</pre>
              {ex.raw_stdout && (
                <>
                  <div className="muted">Stdout:</div>
                  <pre>{ex.raw_stdout}</pre>
                </>
              )}
              {ex.raw_stderr && (
                <>
                  <div className="muted">Stderr:</div>
                  <pre>{ex.raw_stderr}</pre>
                </>
              )}
            </details>
          ))}
        </div>

        <div className="card">
          <h4>State Transitions ({transitions.length})</h4>
          <table>
            <thead>
              <tr>
                <th>Time</th>
                <th>From</th>
                <th>To</th>
                <th>Actor</th>
                <th>Reason</th>
              </tr>
            </thead>
            <tbody>
              {transitions.map((tr: any) => (
                <tr key={tr.id}>
                  <td className="muted">{new Date(tr.created_at).toLocaleTimeString()}</td>
                  <td>{tr.from_state || '—'}</td>
                  <td><strong>{tr.to_state}</strong></td>
                  <td>{tr.actor}</td>
                  <td>{tr.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
