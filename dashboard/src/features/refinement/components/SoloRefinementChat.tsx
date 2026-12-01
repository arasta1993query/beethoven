import { useEffect, useRef, useState } from 'react';
import { generateStructuredPlan, sendRefinementMessage } from '../api/refinementApi';

export interface SoloRefinementChatProps {
  project: any;
  messages: any[];
  busy: boolean;
  thinkingSec: number;
  runAction: (fn: () => Promise<void>) => Promise<void>;
  onPlanGenerated: () => void;
}

export function SoloRefinementChat({
  project,
  messages,
  busy,
  thinkingSec,
  runAction,
  onPlanGenerated,
}: SoloRefinementChatProps) {
  const [allowRefineDocEdits, setAllowRefineDocEdits] = useState(true);
  const [chatInput, setChatInput] = useState('');
  const [attachSessionId, setAttachSessionId] = useState('');
  const [planInstructions, setPlanInstructions] = useState('');
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length]);

  return (
    <>
      <div className="row" style={{ marginBottom: 12, justifyContent: 'space-between' }}>
        <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13 }}>
          <input
            type="checkbox"
            style={{ width: 'auto' }}
            checked={allowRefineDocEdits}
            onChange={(e) => setAllowRefineDocEdits(e.target.checked)}
          />
          Allow Claude to create/update documentation files (<code>docs/</code>,{' '}
          <code>CLAUDE.md</code>, <code>README.md</code>)
        </label>
        <span className="muted">
          Model: <strong>{project.claude_model || 'default'}</strong> | Effort:{' '}
          <strong>{project.claude_effort || 'medium'}</strong>
        </span>
      </div>

      <div style={{ maxHeight: 520, overflowY: 'auto', marginBottom: 12 }}>
        {messages.map((m: any) => (
          <div
            key={m.id}
            className="card"
            style={{ background: m.role === 'user' ? '#132238' : '#0d1117' }}
          >
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 4 }}>
              <span className="muted">{m.role.toUpperCase()}</span>
              <span className="muted">{new Date(m.created_at).toLocaleTimeString()}</span>
            </div>
            <div dir="auto" style={{ whiteSpace: 'pre-wrap' }}>
              {m.content}
            </div>
          </div>
        ))}
        {busy && (
          <div className="card" style={{ borderColor: '#58a6ff', background: '#101d2f' }}>
            <strong>Claude is thinking...</strong>{' '}
            <span className="muted">
              ({thinkingSec}s elapsed — Opus responses can take 30–120s)
            </span>
          </div>
        )}
        <div ref={chatEndRef} />
      </div>

      <div className="field" style={{ maxWidth: 420 }}>
        <label>
          Attach Existing Claude Code Session ID (optional — leave blank for new/current)
        </label>
        <input
          placeholder="e.g. 550e8400-e29b-41d4-a716-446655440000"
          value={attachSessionId}
          onChange={(e) => setAttachSessionId(e.target.value)}
        />
      </div>

      <div className="row" style={{ marginBottom: 14 }}>
        <textarea
          rows={3}
          placeholder="Describe requirements, architecture decisions, or ask Claude to update docs/..."
          value={chatInput}
          onChange={(e) => setChatInput(e.target.value)}
        />
        <button
          className="primary"
          disabled={busy || !chatInput.trim()}
          onClick={() =>
            runAction(async () => {
              await sendRefinementMessage(project.id, {
                message: chatInput,
                allowDocEdits: allowRefineDocEdits,
                attachSessionId: attachSessionId.trim() || undefined,
              });
              setChatInput('');
            })
          }
        >
          {busy ? `Waiting (${thinkingSec}s)...` : 'Send to Claude'}
        </button>
      </div>

      <hr style={{ borderColor: '#30363d' }} />
      <h4>Complete Refinement &amp; Generate Implementation Plan</h4>
      <div className="row">
        <input
          placeholder="Optional milestone focus / extra planning notes..."
          value={planInstructions}
          onChange={(e) => setPlanInstructions(e.target.value)}
        />
        <button
          className="success"
          disabled={busy}
          onClick={() =>
            runAction(async () => {
              await generateStructuredPlan(project.id, planInstructions);
              onPlanGenerated();
            })
          }
        >
          Generate Structured Plan
        </button>
      </div>
    </>
  );
}
