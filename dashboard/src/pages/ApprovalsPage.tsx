import { useEffect, useState } from 'react';
import {
  assignApprovalToTeammate,
  clarifyApprovalDraft,
  reclaimApproval,
  resolveApproval,
} from '../features/approvals/api/approvalsApi';
import {
  getProjectTelegramPermissions,
  type ProjectTelegramMember,
} from '../features/telegram/api/telegramApi';
import { statusBadgeClass } from '../utils/statusBadge';

export interface ApprovalsPageProps {
  approvals: any[];
  busy: boolean;
  runAction: (fn: () => Promise<void>) => Promise<void>;
  onOpenChat: (approvalId: string) => void;
}

function memberDisplay(m: ProjectTelegramMember): string {
  const full = [m.first_name, m.last_name].filter(Boolean).join(' ').trim();
  const base = full && m.username ? `${full} (@${m.username})` : full || (m.username ? `@${m.username}` : m.chat_id);
  return `${base} (${m.project_role})`;
}

export function ApprovalsPage({ approvals, busy, runAction, onOpenChat }: ApprovalsPageProps) {
  const [membersByProject, setMembersByProject] = useState<Record<string, ProjectTelegramMember[]>>(
    {},
  );
  const [replyById, setReplyById] = useState<Record<string, string>>({});
  const [assignById, setAssignById] = useState<Record<string, string>>({});
  const [clarifyById, setClarifyById] = useState<Record<string, string>>({});

  // Load eligible Telegram members (including Read-Only!) for any project with pending approvals
  useEffect(() => {
    const pendingProjectIds = Array.from(
      new Set(approvals.filter((a) => a.status === 'pending').map((a) => String(a.project_id))),
    );
    for (const pid of pendingProjectIds) {
      if (membersByProject[pid]) continue;
      getProjectTelegramPermissions(pid)
        .then((res) => {
          const eligible = (res.members || []).filter((m) => m.project_role !== 'none');
          setMembersByProject((prev) => ({ ...prev, [pid]: eligible }));
        })
        .catch(() => {});
    }
  }, [approvals, membersByProject]);

  // Pre-fill editable response box when a teammate submits a draft
  useEffect(() => {
    setReplyById((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const a of approvals) {
        if (a.status === 'pending' && a.draft_response && next[a.id] === undefined) {
          next[a.id] = a.draft_response;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [approvals]);

  return (
    <div className="card">
      <h3>Human Approval Gates &amp; Agent Q&amp;A</h3>
      {approvals.length === 0 && <p className="muted">No approvals recorded.</p>}
      {approvals.map((a) => {
        const isPending = a.status === 'pending';
        const isHumanAction = Boolean(a.payload?.isHumanActionTask);
        const members = membersByProject[a.project_id] || [];
        const responseText = replyById[a.id] ?? '';
        const selectedAssignee = assignById[a.id] ?? (members[0]?.chat_id || '');
        const clarifyText = clarifyById[a.id] ?? '';

        return (
          <div key={a.id} className="card" style={{ background: 'var(--bg-elevated)' }}>
            <div className="row" style={{ justifyContent: 'space-between', gap: 10 }}>
              <div>
                <strong>{a.title}</strong>{' '}
                <span className={statusBadgeClass(a.status)}>{a.status}</span>
                {isHumanAction && (
                  <span className="badge warn" style={{ marginLeft: 6 }}>
                    👤 Human Action Task
                  </span>
                )}
                {a.routed_directly === 1 && (
                  <span className="badge purple" style={{ marginLeft: 6 }}>
                    Follow-up Thread
                  </span>
                )}
                <div className="muted">
                  Project: {a.project_name} {a.task_key ? `| Task: ${a.task_key}` : ''} | Gate:{' '}
                  {a.gate_type}
                </div>
              </div>
              {isPending && (
                <button
                  type="button"
                  className="primary"
                  onClick={() => onOpenChat(a.id)}
                >
                  💬 Open AI Chat
                </button>
              )}
            </div>

            <p dir="auto" style={{ whiteSpace: 'pre-wrap', marginTop: 10 }}>
              {a.description}
            </p>

            {a.human_response && !isPending && (
              <div
                className="card"
                style={{
                  background: 'rgba(52, 211, 153, 0.08)',
                  borderColor: 'rgba(52, 211, 153, 0.3)',
                  marginBottom: 0,
                }}
              >
                <div className="muted" style={{ marginBottom: 4 }}>
                  Approved Human Guidance Sent to Agent:
                </div>
                <div dir="auto" style={{ whiteSpace: 'pre-wrap' }}>
                  {a.human_response}
                </div>
              </div>
            )}

            {isPending && (
              <div style={{ marginTop: 12, display: 'grid', gap: 10 }}>
                {a.assigned_to_chat_id && (
                  <div
                    className="card"
                    style={{
                      marginBottom: 0,
                      borderColor: a.draft_response
                        ? 'rgba(52, 211, 153, 0.45)'
                        : 'rgba(251, 191, 36, 0.45)',
                    }}
                  >
                    <div className="row" style={{ justifyContent: 'space-between' }}>
                      <div>
                        {a.draft_response ? (
                          <strong style={{ color: 'var(--green)' }}>
                            📩 Draft Answer Ready from {a.draft_by_name || a.assigned_to_name}
                          </strong>
                        ) : (
                          <strong style={{ color: 'var(--yellow)' }}>
                            ⏳ Assigned to {a.assigned_to_name} (waiting for Telegram reply)
                          </strong>
                        )}
                        {a.routed_directly === 1 && (
                          <div className="muted">
                            Auto-routed directly to specialist on the same thread (no admin spam).
                          </div>
                        )}
                      </div>
                      <button
                        disabled={busy}
                        onClick={() => runAction(() => reclaimApproval(a.id))}
                      >
                        Take Over / Unassign
                      </button>
                    </div>
                  </div>
                )}

                <div className="field" style={{ marginBottom: 0 }}>
                  <label>
                    {a.draft_response
                      ? 'Teammate Draft Answer (edit if needed, then Approve & Send to Agent)'
                      : isHumanAction
                        ? 'Completion Output / Notes for Downstream Agents (e.g. IP, domain, confirmation)'
                        : 'Optional Text Answer / Guidance for the Agent'}
                  </label>
                  <textarea
                    rows={3}
                    dir="auto"
                    placeholder={
                      isHumanAction
                        ? 'Record what was done or any outputs (URLs, IPs, decisions, confirmations) needed by dependent tasks...'
                        : "Type an answer, domain rule, or guidance to inject into the agent's next turn..."
                    }
                    value={responseText}
                    onChange={(e) =>
                      setReplyById((prev) => ({ ...prev, [a.id]: e.target.value }))
                    }
                  />
                </div>

                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <div className="row" style={{ gap: 8 }}>
                    <button
                      className="success"
                      disabled={busy}
                      onClick={() =>
                        runAction(() =>
                          resolveApproval(a.id, 'approved', {
                            humanResponse: responseText.trim() || undefined,
                          }),
                        )
                      }
                    >
                      {isHumanAction
                        ? '✅ Mark Completed & Unblock Next Tasks'
                        : responseText.trim()
                          ? '✅ Approve & Send Answer to Agent'
                          : '✅ Approve'}
                    </button>
                    <button
                      className="danger"
                      disabled={busy}
                      onClick={() =>
                        runAction(() =>
                          resolveApproval(a.id, 'rejected', {
                            note: responseText.trim() || undefined,
                          }),
                        )
                      }
                    >
                      ❌ Reject
                    </button>
                  </div>

                  {members.length > 0 && (
                    <div className="row" style={{ gap: 6 }}>
                      <select
                        style={{ width: 'auto', minWidth: 210 }}
                        value={selectedAssignee}
                        onChange={(e) =>
                          setAssignById((prev) => ({ ...prev, [a.id]: e.target.value }))
                        }
                      >
                        {members.map((m) => (
                          <option key={m.chat_id} value={m.chat_id}>
                            {memberDisplay(m)}
                          </option>
                        ))}
                      </select>
                      <button
                        className="primary"
                        disabled={busy || !selectedAssignee}
                        onClick={() =>
                          runAction(() => assignApprovalToTeammate(a.id, selectedAssignee))
                        }
                      >
                        👤 Assign on Telegram
                      </button>
                    </div>
                  )}
                </div>

                {a.draft_response && (
                  <div className="row" style={{ gap: 6 }}>
                    <input
                      dir="auto"
                      placeholder="Ask teammate to clarify their draft answer..."
                      value={clarifyText}
                      onChange={(e) =>
                        setClarifyById((prev) => ({ ...prev, [a.id]: e.target.value }))
                      }
                    />
                    <button
                      disabled={busy || !clarifyText.trim()}
                      onClick={() =>
                        runAction(async () => {
                          await clarifyApprovalDraft(a.id, clarifyText.trim());
                          setClarifyById((prev) => ({ ...prev, [a.id]: '' }));
                        })
                      }
                    >
                      ↩️ Ask to Clarify
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
