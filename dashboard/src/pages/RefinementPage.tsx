import { useEffect, useRef, useState } from 'react';
import { apiFetch } from '../api/client';
import { CouncilPanel } from '../components/CouncilPanel';

export interface RefinementPageProps {
  projectDetail: any;
  busy: boolean;
  thinkingSec: number;
  runAction: (fn: () => Promise<void>) => Promise<void>;
  onRoadmapSynced: () => void;
  onPlanGenerated: () => void;
}

export function RefinementPage({
  projectDetail,
  busy,
  thinkingSec,
  runAction,
  onRoadmapSynced,
  onPlanGenerated,
}: RefinementPageProps) {
  const [refineMode, setRefineMode] = useState<'council' | 'solo'>('council');
  const [allowRefineDocEdits, setAllowRefineDocEdits] = useState(true);
  const [chatInput, setChatInput] = useState('');
  const [attachSessionId, setAttachSessionId] = useState('');
  const [planInstructions, setPlanInstructions] = useState('');
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [projectDetail?.refinementMessages?.length]);

  return (
    <div className="card">
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
        <div>
          <h3 style={{ margin: 0 }}>Refinement Studio — {projectDetail.project.name}</h3>
          <div className="muted">
            Pure Q&amp;A, Multi-Agent Council debates, architecture design, and documentation
            updates. Never writes feature code.
          </div>
        </div>
        <div className="row" style={{ gap: 6 }}>
          <button
            className={refineMode === 'council' ? 'primary' : ''}
            onClick={() => setRefineMode('council')}
          >
            Multi-Agent Council
          </button>
          <button
            className={refineMode === 'solo' ? 'primary' : ''}
            onClick={() => setRefineMode('solo')}
          >
            Solo Chat (Claude)
          </button>
          <span className="badge ok">NO-CODE SAFE MODE</span>
        </div>
      </div>

      {refineMode === 'council' ? (
        <CouncilPanel
          projectId={projectDetail.project.id}
          projectName={projectDetail.project.name}
          onRoadmapSynced={onRoadmapSynced}
        />
      ) : (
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
              Model: <strong>{projectDetail.project.claude_model || 'default'}</strong> | Effort:{' '}
              <strong>{projectDetail.project.claude_effort || 'medium'}</strong>
            </span>
          </div>
          <div style={{ maxHeight: 520, overflowY: 'auto', marginBottom: 12 }}>
            {(projectDetail.refinementMessages || []).map((m: any) => (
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
                  await apiFetch(`/projects/${projectDetail.project.id}/refinement/message`, {
                    method: 'POST',
                    body: JSON.stringify({
                      message: chatInput,
                      allowDocEdits: allowRefineDocEdits,
                      attachSessionId: attachSessionId.trim() || undefined,
                    }),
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
                  await apiFetch(`/projects/${projectDetail.project.id}/plan/generate`, {
                    method: 'POST',
                    body: JSON.stringify({ additionalInstructions: planInstructions }),
                  });
                  onPlanGenerated();
                })
              }
            >
              Generate Structured Plan
            </button>
          </div>
        </>
      )}
    </div>
  );
}
