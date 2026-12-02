import { useEffect, useState } from 'react';
import {
  executeHumanGuideStep,
  getHumanGuide,
  replyHumanGuide,
  startHumanGuide,
  type HumanGuideSession,
} from '../api/approvalsApi';

export interface HumanActionGuidePanelProps {
  approvalId: string;
  onUseSummary: (summary: string) => void;
}

export function HumanActionGuidePanel({
  approvalId,
  onUseSummary,
}: HumanActionGuidePanelProps) {
  const [open, setOpen] = useState(false);
  const [session, setSession] = useState<HumanGuideSession | null>(null);
  const [loading, setLoading] = useState(false);
  const [input, setInput] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open || session) return;
    getHumanGuide(approvalId)
      .then((res) => {
        if (res.session) setSession(res.session);
      })
      .catch(() => {});
  }, [open, approvalId, session]);

  async function handleStart() {
    setLoading(true);
    setError('');
    try {
      const res = await startHumanGuide(approvalId);
      setSession(res.session);
    } catch (err: any) {
      setError(err?.message || 'Failed to start AI Guide');
    } finally {
      setLoading(false);
    }
  }

  async function handleReply(action: 'next_step' | 'question' | 'summarize') {
    if (action === 'question' && !input.trim()) return;
    setLoading(true);
    setError('');
    try {
      const res = await replyHumanGuide(approvalId, action, input.trim() || undefined);
      setSession(res.session);
      setInput('');
      if (action === 'summarize' && res.session.final_summary) {
        onUseSummary(res.session.final_summary);
      }
    } catch (err: any) {
      setError(err?.message || 'AI Guide request failed');
    } finally {
      setLoading(false);
    }
  }

  async function handleExecuteStep() {
    setLoading(true);
    setError('');
    try {
      const res = await executeHumanGuideStep(approvalId, input.trim() || undefined);
      setSession(res.session);
      setInput('');
    } catch (err: any) {
      setError(err?.message || 'Write-session step execution failed');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div
      className="card"
      style={{
        marginBottom: 0,
        borderColor: 'rgba(139, 92, 246, 0.4)',
        background: 'rgba(139, 92, 246, 0.06)',
      }}
    >
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div>
          <strong>🤖 Step-by-Step AI Guide (Isolated Assistant)</strong>
          <div className="muted" style={{ fontSize: 12 }}>
            Starts a dedicated AI session to walk you through this human task one step at a time.
          </div>
        </div>
        <button
          type="button"
          className={open ? '' : 'primary'}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? 'Hide Guide' : session ? 'Open AI Guide' : '🤖 Open Step-by-Step Guide'}
        </button>
      </div>

      {open && (
        <div style={{ marginTop: 12, display: 'grid', gap: 10 }}>
          {error && (
            <div className="badge danger" style={{ padding: '6px 10px' }}>
              {error}
            </div>
          )}

          {!session ? (
            <div>
              <button
                type="button"
                className="primary"
                disabled={loading}
                onClick={handleStart}
              >
                {loading ? (
                  <>
                    <span className="spinner" /> Starting Step 1...
                  </>
                ) : (
                  '▶ Start Step-by-Step Guide (Step 1)'
                )}
              </button>
            </div>
          ) : (
            <>
              <div
                style={{
                  display: 'grid',
                  gap: 8,
                  maxHeight: 380,
                  overflowY: 'auto',
                  paddingRight: 4,
                }}
              >
                {session.messages.map((m, idx) => (
                  <div
                    key={idx}
                    className="card"
                    style={{
                      marginBottom: 0,
                      padding: '10px 12px',
                      background:
                        m.role === 'assistant'
                          ? 'rgba(15, 23, 42, 0.7)'
                          : 'rgba(59, 130, 246, 0.14)',
                      borderColor:
                        m.role === 'assistant'
                          ? 'rgba(148, 163, 184, 0.25)'
                          : 'rgba(59, 130, 246, 0.4)',
                    }}
                  >
                    <div className="muted" style={{ fontSize: 11, marginBottom: 4 }}>
                      {m.role === 'assistant' ? '🤖 AI Guide' : '👤 You'}
                    </div>
                    <div dir="auto" style={{ whiteSpace: 'pre-wrap', lineHeight: 1.55 }}>
                      {m.content}
                    </div>
                  </div>
                ))}
              </div>

              <div className="field" style={{ marginBottom: 0 }}>
                <textarea
                  rows={2}
                  dir="auto"
                  disabled={loading}
                  placeholder="Optional note/output for this step, OR ask a question about the current step..."
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                />
              </div>

              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="success"
                  disabled={loading}
                  onClick={() => handleReply('next_step')}
                >
                  {loading ? (
                    <>
                      <span className="spinner" /> Working...
                    </>
                  ) : (
                    '✅ Done — Next Step'
                  )}
                </button>
                <button
                  type="button"
                  className="primary"
                  disabled={loading || !input.trim()}
                  onClick={() => handleReply('question')}
                >
                  💬 Ask / Explain More
                </button>
                <button
                  type="button"
                  disabled={loading}
                  style={{ borderColor: 'rgba(251, 191, 36, 0.5)', color: 'var(--yellow)' }}
                  title="Opens a one-shot write-enabled AI session to execute ONLY this step (e.g. edit docs & git commit) and feeds the result back into this read-only guide."
                  onClick={() => handleExecuteStep()}
                >
                  {loading ? (
                    <>
                      <span className="spinner" /> Executing...
                    </>
                  ) : (
                    '⚡ Execute This Step in Repo (Write)'
                  )}
                </button>
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => handleReply('summarize')}
                >
                  📋 Summarize into Completion Output
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
