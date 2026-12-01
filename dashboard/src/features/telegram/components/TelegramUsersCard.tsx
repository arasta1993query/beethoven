import type { TelegramUser } from '../api/telegramApi';

export interface TelegramUsersCardProps {
  users: TelegramUser[];
  busy: boolean;
  onUpdateUser: (
    chatId: string,
    payload: {
      status?: 'pending' | 'approved' | 'rejected';
      role?: 'readonly' | 'write';
      isAdmin?: boolean;
    },
  ) => Promise<void>;
  onRemoveUser: (chatId: string) => Promise<void>;
}

function displayName(u: TelegramUser): string {
  const full = [u.first_name, u.last_name].filter(Boolean).join(' ').trim();
  if (full && u.username) return `${full} (@${u.username})`;
  if (full) return full;
  if (u.username) return `@${u.username}`;
  return `Chat ${u.chat_id}`;
}

export function TelegramUsersCard({
  users,
  busy,
  onUpdateUser,
  onRemoveUser,
}: TelegramUsersCardProps) {
  const pendingUsers = users.filter((u) => u.status === 'pending');
  const approvedUsers = users.filter((u) => u.status === 'approved');
  const rejectedUsers = users.filter((u) => u.status === 'rejected');

  return (
    <>
      {pendingUsers.length > 0 && (
        <div className="card" style={{ borderColor: 'rgba(251, 191, 36, 0.45)' }}>
          <h3 style={{ marginTop: 0 }}>Pending Join Requests ({pendingUsers.length})</h3>
          <p className="muted" style={{ marginTop: -6 }}>
            New accounts default to <strong>Read-Only</strong> (even the very first user). Approve
            below and optionally promote your own account to Primary Admin.
          </p>
          <table>
            <thead>
              <tr>
                <th>Telegram Account</th>
                <th>Chat ID</th>
                <th>Requested</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {pendingUsers.map((u) => (
                <tr key={u.chat_id}>
                  <td>
                    <strong>{displayName(u)}</strong>
                  </td>
                  <td>
                    <code>{u.chat_id}</code>
                  </td>
                  <td className="muted">{new Date(u.created_at).toLocaleString()}</td>
                  <td>
                    <div className="row" style={{ gap: 6 }}>
                      <button
                        className="success"
                        disabled={busy}
                        onClick={() =>
                          void onUpdateUser(u.chat_id, { status: 'approved', role: 'readonly' })
                        }
                      >
                        Approve (Read-Only)
                      </button>
                      <button
                        className="primary"
                        disabled={busy}
                        onClick={() =>
                          void onUpdateUser(u.chat_id, { status: 'approved', role: 'write' })
                        }
                      >
                        Approve (Read &amp; Write)
                      </button>
                      <button
                        className="danger"
                        disabled={busy}
                        onClick={() => void onUpdateUser(u.chat_id, { status: 'rejected' })}
                      >
                        Reject
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
          <div>
            <h3 style={{ margin: 0 }}>Authorized Telegram Members ({approvedUsers.length})</h3>
            <div className="muted">
              <strong>Read-Only</strong> members can inspect status, milestones &amp; quotas.{' '}
              <strong>Read &amp; Write</strong> and the designated <strong>Primary Admin</strong>{' '}
              can pause/resume, approve gates, and trigger Auto-Refine.
            </div>
          </div>
        </div>

        {approvedUsers.length === 0 ? (
          <p className="muted" style={{ marginBottom: 0 }}>
            No approved Telegram members yet. Open the pairing link above in Telegram and press{' '}
            <strong>Start</strong> to appear here for approval.
          </p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Account</th>
                <th>Chat ID</th>
                <th>Access Level</th>
                <th>Permissions &amp; Owner</th>
              </tr>
            </thead>
            <tbody>
              {approvedUsers.map((u) => {
                const isAdmin = u.is_admin === 1;
                return (
                  <tr key={u.chat_id}>
                    <td>
                      <strong>{displayName(u)}</strong>
                    </td>
                    <td>
                      <code>{u.chat_id}</code>
                    </td>
                    <td>
                      {isAdmin ? (
                        <span className="badge purple">★ Primary Admin (Owner)</span>
                      ) : u.role === 'write' ? (
                        <span className="badge ok">Read &amp; Write</span>
                      ) : (
                        <span className="badge info">Read-Only</span>
                      )}
                    </td>
                    <td>
                      <div className="row" style={{ gap: 6 }}>
                        {!isAdmin && (
                          <button
                            disabled={busy}
                            onClick={() =>
                              void onUpdateUser(u.chat_id, {
                                role: u.role === 'write' ? 'readonly' : 'write',
                              })
                            }
                          >
                            {u.role === 'write' ? 'Switch to Read-Only' : 'Grant Write Access'}
                          </button>
                        )}
                        {!isAdmin && (
                          <button
                            className="primary"
                            disabled={busy}
                            onClick={() => void onUpdateUser(u.chat_id, { isAdmin: true })}
                          >
                            ★ Mark as Admin (Me)
                          </button>
                        )}
                        <button
                          className="danger"
                          disabled={busy}
                          onClick={() => void onRemoveUser(u.chat_id)}
                        >
                          Remove
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}

        {rejectedUsers.length > 0 && (
          <details style={{ marginTop: 14 }}>
            <summary className="muted" style={{ cursor: 'pointer' }}>
              Rejected Accounts ({rejectedUsers.length})
            </summary>
            <div style={{ marginTop: 8, display: 'grid', gap: 6 }}>
              {rejectedUsers.map((u) => (
                <div
                  key={u.chat_id}
                  className="row"
                  style={{
                    justifyContent: 'space-between',
                    padding: '6px 10px',
                    background: 'var(--bg-elevated)',
                    borderRadius: 6,
                  }}
                >
                  <span>
                    {displayName(u)} (<code>{u.chat_id}</code>)
                  </span>
                  <div className="row" style={{ gap: 6 }}>
                    <button
                      disabled={busy}
                      onClick={() =>
                        void onUpdateUser(u.chat_id, { status: 'approved', role: 'readonly' })
                      }
                    >
                      Re-Approve (Read-Only)
                    </button>
                    <button
                      className="danger"
                      disabled={busy}
                      onClick={() => void onRemoveUser(u.chat_id)}
                    >
                      Delete
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </details>
        )}
      </div>
    </>
  );
}
