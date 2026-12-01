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
            Every new account joins as non-admin (<strong>Read-Only</strong> default, even the first
            user). Approve below, then either mark your own account as{' '}
            <strong>Primary System Admin</strong> or grant per-project roles inside each project's{' '}
            <strong>Project Settings</strong>.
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
                        Approve Member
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
              The <strong>Primary System Admin</strong> has full access to all projects &amp;
              approvals. Non-admin members only see projects explicitly granted to them in each
              project's <strong>Settings → Telegram Access</strong> (as Read-Only, Write, or Project
              Admin).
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
                <th>Global Role</th>
                <th>Actions</th>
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
                        <span className="badge purple">★ Primary System Admin (All Projects)</span>
                      ) : (
                        <span className="badge info">Member (Per-Project Permissions)</span>
                      )}
                    </td>
                    <td>
                      <div className="row" style={{ gap: 6 }}>
                        {!isAdmin && (
                          <button
                            className="primary"
                            disabled={busy}
                            onClick={() => void onUpdateUser(u.chat_id, { isAdmin: true })}
                          >
                            ★ Mark as System Admin (Me)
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
                      Re-Approve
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
