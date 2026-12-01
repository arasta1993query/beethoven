import { useCallback, useEffect, useState } from 'react';
import { statusBadgeClass } from '../../../utils/statusBadge';
import { getTelegramAudit, type TelegramAuditEntry } from '../api/telegramApi';

export function TelegramAuditCard() {
  const [entries, setEntries] = useState<TelegramAuditEntry[]>([]);
  const [filterDecision, setFilterDecision] = useState<string>('all');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      const res = await getTelegramAudit(undefined, 100);
      setEntries(res.entries || []);
    } catch {
      // ignore transient errors
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 8000);
    return () => clearInterval(t);
  }, [load]);

  const filtered =
    filterDecision === 'all'
      ? entries
      : entries.filter((e) => (e.decision || '') === filterDecision);

  return (
    <div className="card">
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
        <div>
          <h3 style={{ margin: 0 }}>Governance &amp; Audit Log ({filtered.length})</h3>
          <div className="muted">
            Permanent record of every approval, rejection (with reason), refine/pause request, and
            council note — with actor name and role snapshot.
          </div>
        </div>
        <div className="row" style={{ gap: 6 }}>
          {(['all', 'approved', 'rejected', 'requested', 'note', 'executed'] as const).map((f) => (
            <button
              key={f}
              className={filterDecision === f ? 'primary' : ''}
              onClick={() => setFilterDecision(f)}
            >
              {f === 'all' ? 'All' : f}
            </button>
          ))}
        </div>
      </div>

      {loading ? (
        <p className="muted">
          <span className="spinner" /> Loading audit log...
        </p>
      ) : filtered.length === 0 ? (
        <p className="muted" style={{ marginBottom: 0 }}>
          No governance actions recorded yet.
        </p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Time</th>
              <th>Actor &amp; Role</th>
              <th>Project</th>
              <th>Action</th>
              <th>Decision</th>
              <th>Note / Reason / Content</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((e) => (
              <tr key={e.id}>
                <td className="muted" style={{ whiteSpace: 'nowrap' }}>
                  {new Date(e.created_at).toLocaleString()}
                </td>
                <td>
                  <strong>{e.actor_name}</strong>
                  <div className="muted" style={{ fontSize: 11 }}>
                    {e.actor_role}
                  </div>
                </td>
                <td>{e.project_name || '—'}</td>
                <td>
                  <code>{e.action_type}</code>
                </td>
                <td>
                  {e.decision ? (
                    <span className={statusBadgeClass(e.decision)}>{e.decision}</span>
                  ) : (
                    '—'
                  )}
                </td>
                <td dir="auto" style={{ maxWidth: 380, whiteSpace: 'pre-wrap' }}>
                  {e.content || '—'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
