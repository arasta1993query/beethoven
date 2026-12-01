import { useCallback, useEffect, useState } from 'react';
import {
  getProjectTelegramPermissions,
  type ProjectTelegramMember,
  type ProjectTelegramRole,
  setProjectTelegramPermission,
} from '../api/telegramApi';

export interface ProjectTelegramAccessCardProps {
  projectId: string;
  projectName: string;
  onOpenGlobalTelegram: () => void;
  setBannerSuccess: (msg: string) => void;
}

function memberLabel(m: ProjectTelegramMember): string {
  const full = [m.first_name, m.last_name].filter(Boolean).join(' ').trim();
  if (full && m.username) return `${full} (@${m.username})`;
  if (full) return full;
  if (m.username) return `@${m.username}`;
  return `Chat ${m.chat_id}`;
}

export function ProjectTelegramAccessCard({
  projectId,
  projectName,
  onOpenGlobalTelegram,
  setBannerSuccess,
}: ProjectTelegramAccessCardProps) {
  const [members, setMembers] = useState<ProjectTelegramMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [savingChatId, setSavingChatId] = useState<string | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await getProjectTelegramPermissions(projectId);
      setMembers(res.members || []);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    setLoading(true);
    void load();
  }, [load]);

  async function handleRoleChange(chatId: string, role: ProjectTelegramRole) {
    setSavingChatId(chatId);
    setError('');
    try {
      const res = await setProjectTelegramPermission(projectId, chatId, role);
      setMembers(res.members || []);
      setBannerSuccess(`Updated Telegram access for ${projectName}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingChatId(null);
    }
  }

  return (
    <div className="card" style={{ maxWidth: 720 }}>
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
        <div>
          <h3 style={{ margin: 0 }}>Telegram Access — {projectName}</h3>
          <div className="muted">
            Control which non-admin Telegram members can access this project and whether they can
            only view (<strong>Read-Only</strong>), pause/refine (<strong>Write</strong>), or also
            approve Human Approval gates (<strong>Project Admin</strong>).
          </div>
        </div>
        <button type="button" onClick={onOpenGlobalTelegram}>
          Global Telegram Bot
        </button>
      </div>

      {error && (
        <div
          className="card"
          style={{ borderColor: '#f87171', background: 'rgba(248, 113, 113, 0.08)' }}
        >
          {error}
        </div>
      )}

      {loading ? (
        <p className="muted">
          <span className="spinner" /> Loading Telegram members...
        </p>
      ) : members.length === 0 ? (
        <p className="muted" style={{ marginBottom: 0 }}>
          No approved Telegram members yet. Open <strong>Global Telegram Bot</strong> in the top bar
          to connect your bot and approve members.
        </p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Telegram Account</th>
              <th>Chat ID</th>
              <th>Access on This Project</th>
            </tr>
          </thead>
          <tbody>
            {members.map((m) => (
              <tr key={m.chat_id}>
                <td>
                  <strong>{memberLabel(m)}</strong>
                </td>
                <td>
                  <code>{m.chat_id}</code>
                </td>
                <td>
                  {m.project_role === 'system_admin' ? (
                    <span className="badge purple">★ System Admin (All Projects)</span>
                  ) : (
                    <select
                      style={{ maxWidth: 260 }}
                      disabled={savingChatId === m.chat_id}
                      value={m.project_role}
                      onChange={(e) =>
                        void handleRoleChange(m.chat_id, e.target.value as ProjectTelegramRole)
                      }
                    >
                      <option value="none">No Access (Hidden)</option>
                      <option value="readonly">Read-Only (Status &amp; Quota)</option>
                      <option value="write">Write (Pause, Resume &amp; Auto-Refine)</option>
                      <option value="project_admin">
                        Project Admin (Write + Human Approvals)
                      </option>
                    </select>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
