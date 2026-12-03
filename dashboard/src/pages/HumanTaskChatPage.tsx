import { useEffect, useRef, useState } from 'react';
import { getToken } from '../api/client';
import {
  getHumanGuide,
  type HumanGuideApprovalContext,
  type HumanGuideSession,
  resolveApproval,
  sendHumanGuideChat,
} from '../features/approvals/api/approvalsApi';

export interface HumanTaskChatPageProps {
  approvalId: string;
  onBack: () => void;
  onCompleted: () => Promise<void> | void;
}

interface PendingAttachment {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  isImage: boolean;
  dataBase64: string;
  previewUrl?: string;
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error(`Failed to read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

function attachmentUrl(approvalId: string, filename: string): string {
  const token = getToken();
  const q = token ? `?token=${encodeURIComponent(token)}` : '';
  return `/api/approvals/${encodeURIComponent(approvalId)}/guide/attachments/${encodeURIComponent(filename)}${q}`;
}

export function HumanTaskChatPage({
  approvalId,
  onBack,
  onCompleted,
}: HumanTaskChatPageProps) {
  const [approval, setApproval] = useState<HumanGuideApprovalContext | null>(null);
  const [session, setSession] = useState<HumanGuideSession | null>(null);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [input, setInput] = useState('');
  const [attachments, setAttachments] = useState<PendingAttachment[]>([]);
  const [showChecklist, setShowChecklist] = useState(false);
  const [showCompleteBar, setShowCompleteBar] = useState(false);
  const [completionNote, setCompletionNote] = useState('');
  const [completing, setCompleting] = useState(false);
  const [dragging, setDragging] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setLoading(true);
    setError('');
    getHumanGuide(approvalId)
      .then((res) => {
        setSession(res.session);
        setApproval(res.approval);
        if (!res.session || res.session.messages.length === 0) {
          setShowChecklist(true);
        }
      })
      .catch((err: any) => setError(err?.message || 'Failed to load chat session'))
      .finally(() => setLoading(false));
  }, [approvalId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [session?.messages?.length, sending]);

  async function addFiles(fileList: FileList | File[]) {
    const files = Array.from(fileList).slice(0, 6);
    const added: PendingAttachment[] = [];
    for (const file of files) {
      if (file.size > 15 * 1024 * 1024) {
        setError(`"${file.name}" is larger than 15 MB.`);
        continue;
      }
      try {
        const dataBase64 = await readFileAsBase64(file);
        const isImage = file.type.startsWith('image/');
        added.push({
          id: `${Date.now()}-${Math.random()}`,
          name: file.name || (isImage ? 'screenshot.png' : 'file'),
          mimeType: file.type || 'application/octet-stream',
          size: file.size,
          isImage,
          dataBase64,
          previewUrl: isImage ? dataBase64 : undefined,
        });
      } catch (err: any) {
        setError(err?.message || 'Could not read attached file');
      }
    }
    if (added.length > 0) {
      setAttachments((prev) => [...prev, ...added].slice(0, 6));
    }
  }

  async function handleSend() {
    const text = input.trim();
    if ((!text && attachments.length === 0) || sending) return;
    setSending(true);
    setError('');
    const toSendAttachments = attachments.map((a) => ({
      name: a.name,
      mimeType: a.mimeType,
      dataBase64: a.dataBase64,
    }));
    setInput('');
    setAttachments([]);
    setShowChecklist(false);
    try {
      const res = await sendHumanGuideChat(approvalId, {
        message: text || undefined,
        attachments: toSendAttachments.length > 0 ? toSendAttachments : undefined,
      });
      setSession(res.session);
    } catch (err: any) {
      setError(err?.message || 'Failed to send message');
      setInput(text);
    } finally {
      setSending(false);
    }
  }

  async function handleCompleteTask() {
    setCompleting(true);
    setError('');
    try {
      await resolveApproval(approvalId, 'approved', {
        humanResponse: completionNote.trim() || undefined,
      });
      await onCompleted();
      onBack();
    } catch (err: any) {
      setError(err?.message || 'Failed to mark task completed');
    } finally {
      setCompleting(false);
    }
  }

  const messages = session?.messages || [];

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: 'calc(100vh - 92px)',
        maxWidth: 960,
        margin: '0 auto',
        gap: 10,
      }}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        if (e.dataTransfer?.files?.length) {
          void addFiles(e.dataTransfer.files);
        }
      }}
    >
      {/* Top Bar */}
      <div
        className="card"
        style={{
          marginBottom: 0,
          padding: '10px 14px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <div className="row" style={{ gap: 10, minWidth: 0, flex: 1 }}>
          <button type="button" onClick={onBack}>
            ← Back
          </button>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontWeight: 600, fontSize: 14 }} dir="auto">
              {approval?.task_key ? `[${approval.task_key}] ` : ''}
              {approval?.task_title || approval?.title || 'Human Task AI Chat'}
            </div>
            <div className="muted" style={{ fontSize: 11.5 }}>
              {approval?.project_name ? `${approval.project_name} · ` : ''}
              Full Write &amp; Tool Access · Paste screenshots (Ctrl+V) or attach files
            </div>
          </div>
        </div>

        <div className="row" style={{ gap: 8 }}>
          <button
            type="button"
            onClick={() => setShowChecklist((v) => !v)}
          >
            📋 {showChecklist ? 'Hide Checklist' : 'Checklist'}
          </button>
          {approval?.status === 'pending' && (
            <button
              type="button"
              className="success"
              onClick={() => setShowCompleteBar((v) => !v)}
            >
              ✅ Finish Task
            </button>
          )}
        </div>
      </div>

      {/* Collapsible Checklist */}
      {showChecklist && approval && (
        <div
          className="card"
          style={{
            marginBottom: 0,
            maxHeight: 220,
            overflowY: 'auto',
            background: 'var(--bg-elevated)',
            padding: '10px 14px',
          }}
        >
          <div dir="auto" style={{ whiteSpace: 'pre-wrap', fontSize: 13, lineHeight: 1.6 }}>
            {approval.description}
          </div>
        </div>
      )}

      {/* Quick Finish & Complete Bar */}
      {showCompleteBar && approval?.status === 'pending' && (
        <div
          className="card"
          style={{
            marginBottom: 0,
            background: 'rgba(52, 211, 153, 0.08)',
            borderColor: 'rgba(52, 211, 153, 0.45)',
            display: 'grid',
            gap: 8,
            padding: '10px 14px',
          }}
        >
          <label style={{ fontSize: 12.5, fontWeight: 600 }}>
            Completion Notes / Outputs for Downstream Agents (optional)
          </label>
          <textarea
            rows={2}
            dir="auto"
            placeholder="Summary of what was done (IPs, domains, decisions, confirmations)..."
            value={completionNote}
            onChange={(e) => setCompletionNote(e.target.value)}
          />
          <div className="row" style={{ gap: 8 }}>
            <button
              type="button"
              className="success"
              disabled={completing}
              onClick={() => void handleCompleteTask()}
            >
              {completing ? 'Completing...' : '✅ Mark Completed & Unblock Next Tasks'}
            </button>
            <button type="button" onClick={() => setShowCompleteBar(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {error && (
        <div className="badge danger" style={{ padding: '8px 12px', display: 'block' }}>
          {error}
        </div>
      )}

      {/* Message Stream */}
      <div
        className="card"
        style={{
          flex: 1,
          marginBottom: 0,
          overflowY: 'auto',
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
          padding: '16px 18px',
          borderColor: dragging ? 'var(--accent)' : undefined,
        }}
      >
        {loading ? (
          <div className="muted" style={{ textAlign: 'center', marginTop: 40 }}>
            <span className="spinner" /> Loading conversation...
          </div>
        ) : messages.length === 0 ? (
          <div style={{ textAlign: 'center', margin: 'auto', maxWidth: 520, padding: 20 }}>
            <div style={{ fontSize: 28, marginBottom: 8 }}>💬</div>
            <h3 style={{ margin: '0 0 8px' }}>Ready to help with this task</h3>
            <p className="muted" style={{ lineHeight: 1.6 }}>
              Chat naturally just like Claude Desktop — ask questions, paste screenshots (Ctrl+V),
              attach files, or tell me to edit docs/configs and run commands directly in the repo.
            </p>
          </div>
        ) : (
          messages.map((m, idx) => {
            const isUser = m.role === 'user';
            return (
              <div
                key={idx}
                style={{
                  alignSelf: isUser ? 'flex-end' : 'flex-start',
                  maxWidth: isUser ? '82%' : '92%',
                  background: isUser ? 'rgba(59, 130, 246, 0.16)' : 'var(--bg-elevated)',
                  border: `1px solid ${isUser ? 'rgba(59, 130, 246, 0.4)' : 'rgba(148, 163, 184, 0.2)'}`,
                  borderRadius: 12,
                  padding: '10px 14px',
                }}
              >
                <div className="muted" style={{ fontSize: 11, marginBottom: 4 }}>
                  {isUser ? '👤 You' : '🤖 AI Assistant'}
                </div>

                {m.attachments && m.attachments.length > 0 && (
                  <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
                    {m.attachments.map((att) =>
                      att.isImage ? (
                        <a
                          key={att.filename}
                          href={attachmentUrl(approvalId, att.filename)}
                          target="_blank"
                          rel="noreferrer"
                        >
                          <img
                            src={attachmentUrl(approvalId, att.filename)}
                            alt={att.name}
                            style={{
                              maxWidth: 240,
                              maxHeight: 180,
                              borderRadius: 8,
                              border: '1px solid rgba(148,163,184,0.3)',
                              display: 'block',
                            }}
                          />
                        </a>
                      ) : (
                        <a
                          key={att.filename}
                          href={attachmentUrl(approvalId, att.filename)}
                          target="_blank"
                          rel="noreferrer"
                          className="badge info"
                          style={{ textDecoration: 'none', padding: '4px 8px' }}
                        >
                          📎 {att.name}
                        </a>
                      ),
                    )}
                  </div>
                )}

                {m.content && (
                  <div
                    dir="auto"
                    style={{
                      whiteSpace: 'pre-wrap',
                      lineHeight: 1.65,
                      fontSize: 13.5,
                      overflowWrap: 'anywhere',
                    }}
                  >
                    {m.content}
                  </div>
                )}
              </div>
            );
          })
        )}

        {sending && (
          <div
            style={{
              alignSelf: 'flex-start',
              background: 'var(--bg-elevated)',
              border: '1px solid rgba(139, 92, 246, 0.4)',
              borderRadius: 12,
              padding: '10px 14px',
              fontSize: 13,
            }}
          >
            <span className="spinner" /> AI Assistant is thinking &amp; working...
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {/* Claude-Desktop-Style Composer */}
      <div
        className="card"
        style={{
          marginBottom: 0,
          padding: '10px 12px',
          display: 'grid',
          gap: 8,
          borderColor: dragging ? 'var(--accent)' : undefined,
        }}
      >
        {attachments.length > 0 && (
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            {attachments.map((att) => (
              <div
                key={att.id}
                style={{
                  position: 'relative',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '4px 8px',
                  borderRadius: 8,
                  background: 'var(--bg-elevated)',
                  border: '1px solid rgba(148,163,184,0.3)',
                  fontSize: 12,
                }}
              >
                {att.previewUrl ? (
                  <img
                    src={att.previewUrl}
                    alt={att.name}
                    style={{ width: 32, height: 32, objectFit: 'cover', borderRadius: 4 }}
                  />
                ) : (
                  <span>📎</span>
                )}
                <span style={{ maxWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {att.name}
                </span>
                <button
                  type="button"
                  style={{ padding: '0 5px', fontSize: 11 }}
                  onClick={() => setAttachments((prev) => prev.filter((x) => x.id !== att.id))}
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="row" style={{ alignItems: 'flex-end', gap: 8 }}>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept="image/*,.pdf,.txt,.md,.json,.yaml,.yml,.log,.csv,.env,.conf,.sh"
            style={{ display: 'none' }}
            onChange={(e) => {
              if (e.target.files?.length) {
                void addFiles(e.target.files);
                e.target.value = '';
              }
            }}
          />
          <button
            type="button"
            disabled={sending}
            title="Attach image or file"
            onClick={() => fileInputRef.current?.click()}
            style={{ padding: '8px 11px' }}
          >
            📎
          </button>
          <textarea
            rows={2}
            dir="auto"
            disabled={sending}
            placeholder="Message AI Assistant... (Enter to send, Shift+Enter for newline, Ctrl+V to paste screenshot)"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onPaste={(e) => {
              const items = e.clipboardData?.items;
              if (!items) return;
              const pastedFiles: File[] = [];
              for (const item of Array.from(items)) {
                if (item.kind === 'file') {
                  const f = item.getAsFile();
                  if (f) pastedFiles.push(f);
                }
              }
              if (pastedFiles.length > 0) {
                e.preventDefault();
                void addFiles(pastedFiles);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void handleSend();
              }
            }}
            style={{ flex: 1, marginBottom: 0, resize: 'vertical' }}
          />
          <button
            type="button"
            className="primary"
            disabled={sending || (!input.trim() && attachments.length === 0)}
            onClick={() => void handleSend()}
            style={{ padding: '8px 16px' }}
          >
            {sending ? '...' : 'Send ↑'}
          </button>
        </div>
      </div>
    </div>
  );
}
