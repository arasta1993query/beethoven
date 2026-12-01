import { apiFetch } from '../api/client';
import { statusBadgeClass } from '../utils/statusBadge';

export interface ApprovalsPageProps {
  approvals: any[];
  busy: boolean;
  runAction: (fn: () => Promise<void>) => Promise<void>;
}

export function ApprovalsPage({ approvals, busy, runAction }: ApprovalsPageProps) {
  return (
    <div className="card">
      <h3>Human Approval Gates</h3>
      {approvals.length === 0 && <p className="muted">No approvals recorded.</p>}
      {approvals.map((a) => (
        <div key={a.id} className="card">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <div>
              <strong>{a.title}</strong>{' '}
              <span className={statusBadgeClass(a.status)}>{a.status}</span>
              <div className="muted">
                Project: {a.project_name} {a.task_key ? `| Task: ${a.task_key}` : ''} | Gate:{' '}
                {a.gate_type}
              </div>
            </div>
            {a.status === 'pending' && (
              <div className="row">
                <button
                  className="success"
                  disabled={busy}
                  onClick={() =>
                    runAction(() =>
                      apiFetch(`/approvals/${a.id}/resolve`, {
                        method: 'POST',
                        body: JSON.stringify({ decision: 'approved' }),
                      }),
                    )
                  }
                >
                  Approve
                </button>
                <button
                  className="danger"
                  disabled={busy}
                  onClick={() =>
                    runAction(() =>
                      apiFetch(`/approvals/${a.id}/resolve`, {
                        method: 'POST',
                        body: JSON.stringify({ decision: 'rejected' }),
                      }),
                    )
                  }
                >
                  Reject
                </button>
              </div>
            )}
          </div>
          <p style={{ whiteSpace: 'pre-wrap' }}>{a.description}</p>
        </div>
      ))}
    </div>
  );
}
