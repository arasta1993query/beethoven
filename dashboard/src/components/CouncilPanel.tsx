import { useEffect, useState } from 'react';
import { apiFetch } from '../api/client';

interface CouncilRole {
  key: string;
  title: string;
  shortLabel: string;
  preferredAgent: 'claude' | 'codex';
  optional: boolean;
  description: string;
}

interface CouncilSession {
  id: string;
  project_id: string;
  title: string;
  topic: string;
  reference_urls: string[];
  reference_context: string;
  selected_roles: string[];
  status: string;
  current_round: number;
  minutes_markdown: string;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

interface CouncilContribution {
  id: string;
  council_id: string;
  round_number: number;
  phase: string;
  role_key: string;
  role_title: string;
  agent_type: string;
  model_used: string | null;
  content: string;
  duration_ms: number;
  total_tokens: number;
  cost_usd: number;
  created_at: string;
}

interface CouncilPanelProps {
  projectId: string;
  projectName: string;
  onRoadmapSynced: () => void;
}

function fmtTokens(n: number): string {
  if (!n) return '0';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

const ACTIVE_STATUSES = new Set(['researching', 'debating', 'synthesizing']);

export function CouncilPanel({ projectId, projectName, onRoadmapSynced }: CouncilPanelProps) {
  const [roles, setRoles] = useState<CouncilRole[]>([]);
  const [sessions, setSessions] = useState<CouncilSession[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<{
    session: CouncilSession;
    contributions: CouncilContribution[];
  } | null>(null);
  const [creating, setCreating] = useState(false);

  // New session form
  const [title, setTitle] = useState('');
  const [topic, setTopic] = useState('');
  const [urlsText, setUrlsText] = useState('');
  const [refContext, setRefContext] = useState('');
  const [selectedRoles, setSelectedRoles] = useState<string[]>([
    'mastermind',
    'product_manager',
    'cto_architect',
    'qa_security',
  ]);

  // Follow-up form
  const [feedback, setFeedback] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  async function loadList() {
    try {
      const res = await apiFetch<{ sessions: CouncilSession[]; roles: CouncilRole[] }>(
        `/projects/${projectId}/council`,
      );
      setRoles(res.roles || []);
      setSessions(res.sessions || []);
      if (!selectedId && res.sessions?.length > 0 && !creating) {
        setSelectedId(res.sessions[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function loadDetail(id: string) {
    try {
      const res = await apiFetch<{
        session: CouncilSession;
        contributions: CouncilContribution[];
      }>(`/council/${id}`);
      setDetail(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  useEffect(() => {
    setSelectedId(null);
    setDetail(null);
    void loadList();
  }, [projectId]);

  useEffect(() => {
    if (selectedId) {
      void loadDetail(selectedId);
    } else {
      setDetail(null);
    }
  }, [selectedId]);

  // Auto-poll while a council round is running
  useEffect(() => {
    if (!selectedId || !detail || !ACTIVE_STATUSES.has(detail.session.status)) return;
    const t = setInterval(() => {
      void loadDetail(selectedId);
      void loadList();
    }, 3500);
    return () => clearInterval(t);
  }, [selectedId, detail?.session.status]);

  function toggleRole(key: string) {
    if (key === 'mastermind') return; // Mastermind is always required to synthesize minutes
    setSelectedRoles((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key],
    );
  }

  async function handleStartSession() {
    if (!topic.trim()) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const urls = urlsText
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await apiFetch<{ session: CouncilSession }>(`/projects/${projectId}/council`, {
        method: 'POST',
        body: JSON.stringify({
          title: title.trim() || undefined,
          topic: topic.trim(),
          referenceUrls: urls,
          referenceContext: refContext.trim(),
          selectedRoles,
        }),
      });
      setTitle('');
      setTopic('');
      setUrlsText('');
      setRefContext('');
      setCreating(false);
      await loadList();
      setSelectedId(res.session.id);
      setNotice('Council session started! Agents are researching in parallel (read-only).');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleFollowup() {
    if (!selectedId || !feedback.trim()) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await apiFetch(`/council/${selectedId}/followup`, {
        method: 'POST',
        body: JSON.stringify({ feedback: feedback.trim() }),
      });
      setFeedback('');
      await loadDetail(selectedId);
      setNotice('Follow-up round started with your feedback!');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleGenerateDocs() {
    if (!selectedId) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await apiFetch(`/council/${selectedId}/generate-docs`, {
        method: 'POST',
        body: JSON.stringify({ instructions: feedback.trim() || undefined }),
      });
      setFeedback('');
      await loadDetail(selectedId);
      await loadList();
      setNotice(
        'Documentation (docs/, decisions.md, roadmap.md) updated by Mastermind! You can now sync Roadmap & Milestones.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleSyncRoadmap() {
    if (!selectedId) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await apiFetch(`/council/${selectedId}/to-roadmap`, { method: 'POST' });
      await loadDetail(selectedId);
      await loadList();
      setNotice('Roadmap synced into Milestones! Switching to Roadmap & Milestones...');
      onRoadmapSynced();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const coreRoles = roles.filter((r) => !r.optional);
  const optionalRoles = roles.filter((r) => r.optional);
  const isRunning = Boolean(detail && ACTIVE_STATUSES.has(detail.session.status));

  return (
    <div>
      {error && (
        <div className="card" style={{ borderColor: '#f85149', color: '#ff7b72', marginBottom: 10 }}>
          {error}
        </div>
      )}
      {notice && (
        <div className="card" style={{ borderColor: '#3fb950', color: '#7ee787', marginBottom: 10 }}>
          {notice}
        </div>
      )}

      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          <button
            className={creating ? 'primary' : 'success'}
            onClick={() => {
              setCreating(true);
              setSelectedId(null);
            }}
          >
            + New Council Session
          </button>
          {sessions.map((s) => (
            <button
              key={s.id}
              className={!creating && selectedId === s.id ? 'primary' : ''}
              onClick={() => {
                setCreating(false);
                setSelectedId(s.id);
              }}
            >
              {ACTIVE_STATUSES.has(s.status) && <span className="spinner" />}
              {s.title.slice(0, 32)}
              {s.title.length > 32 ? '…' : ''} ({s.status})
            </button>
          ))}
        </div>
      </div>

      {creating || (!selectedId && sessions.length === 0) ? (
        <div className="card" style={{ background: '#0d1117' }}>
          <h4 style={{ marginTop: 0 }}>Start New Multi-Agent Council — {projectName}</h4>
          <p className="muted" style={{ marginTop: 0 }}>
            Agents research independently in parallel (Read-Only), debate conflicts in 1 focused round, and produce an executive <strong>Meeting Minutes (صورت‌جلسه)</strong> for your approval before touching any docs or milestones.
          </p>

          <div className="field">
            <label>Session Title (optional)</label>
            <input
              dir="auto"
              placeholder="e.g. طراحی ماژول اشتراک و پرداخت / New Feature Architecture"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>

          <div className="field">
            <label>Your Requirement / Idea Brief *</label>
            <textarea
              dir="auto"
              rows={5}
              placeholder="خواسته، نیازمندی، اهداف و محدودیت‌های خود را بنویسید..."
              value={topic}
              onChange={(e) => setTopic(e.target.value)}
            />
          </div>

          <div className="grid-2">
            <div className="field">
              <label>Reference Website URLs (optional, one per line)</label>
              <textarea
                rows={3}
                placeholder={'https://example.com/competitor\nhttps://docs.example.com/spec'}
                value={urlsText}
                onChange={(e) => setUrlsText(e.target.value)}
              />
            </div>
            <div className="field">
              <label>Pasted Website Data / Extra Context (optional)</label>
              <textarea
                dir="auto"
                rows={3}
                placeholder="متن کپی‌شده از سایت‌ها، جدول رقبا، یا یادداشت‌های تکمیلی..."
                value={refContext}
                onChange={(e) => setRefContext(e.target.value)}
              />
            </div>
          </div>

          <div className="field">
            <label>Core Council Roles (Claude + Codex collaboration)</label>
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              {coreRoles.map((r) => {
                const active = selectedRoles.includes(r.key);
                return (
                  <button
                    key={r.key}
                    type="button"
                    className={active ? 'primary' : ''}
                    title={r.description}
                    onClick={() => toggleRole(r.key)}
                  >
                    {active ? '✓ ' : ''}
                    {r.shortLabel} ({r.preferredAgent.toUpperCase()})
                  </button>
                );
              })}
            </div>
          </div>

          <div className="field">
            <label>Optional Specialist Roles (add when needed)</label>
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              {optionalRoles.map((r) => {
                const active = selectedRoles.includes(r.key);
                return (
                  <button
                    key={r.key}
                    type="button"
                    className={active ? 'success' : ''}
                    title={r.description}
                    onClick={() => toggleRole(r.key)}
                  >
                    {active ? '✓ Added: ' : '+ Add '}
                    {r.shortLabel} ({r.preferredAgent.toUpperCase()})
                  </button>
                );
              })}
            </div>
          </div>

          <button
            className="primary"
            disabled={busy || !topic.trim()}
            onClick={handleStartSession}
          >
            {busy ? 'Starting Council...' : 'Start Council Research & Debate'}
          </button>
        </div>
      ) : detail ? (
        <div>
          <div className="card" style={{ background: '#0d1117' }}>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
              <div>
                <h4 dir="auto" style={{ margin: 0 }}>
                  {detail.session.title}
                </h4>
                <div className="muted" style={{ fontSize: 12 }}>
                  Round {detail.session.current_round} | Roles:{' '}
                  {detail.session.selected_roles.join(', ')}
                </div>
              </div>
              <span className={`badge ${isRunning ? 'purple' : detail.session.status === 'failed' ? 'err' : 'ok'}`}>
                {isRunning && <span className="spinner" />}
                {detail.session.status.toUpperCase()}
              </span>
            </div>

            {isRunning && (
              <div
                style={{
                  padding: '8px 12px',
                  borderRadius: 6,
                  background: '#151226',
                  border: '1px solid #bc8cff',
                  color: '#d2a8ff',
                  marginBottom: 10,
                  fontSize: 13,
                }}
              >
                <span className="spinner" />
                {detail.session.status === 'researching'
                  ? 'Phase 1/3: Council specialists are researching independently in parallel (Read-Only)...'
                  : detail.session.status === 'debating'
                    ? 'Phase 2/3: Council members are cross-reviewing and debating conflicts...'
                    : 'Phase 3/3: Mastermind is synthesizing the final Meeting Minutes (صورت‌جلسه)...'}
              </div>
            )}

            {detail.session.last_error && (
              <div style={{ color: '#f85149', marginBottom: 8 }}>
                Error: {detail.session.last_error}
              </div>
            )}

            <details style={{ marginBottom: 10 }}>
              <summary>Original Brief & References</summary>
              <div dir="auto" style={{ whiteSpace: 'pre-wrap', marginTop: 6, fontSize: 13 }}>
                {detail.session.topic}
              </div>
              {detail.session.reference_urls.length > 0 && (
                <div className="muted" style={{ marginTop: 6, fontSize: 12 }}>
                  URLs: {detail.session.reference_urls.join(', ')}
                </div>
              )}
            </details>

            {detail.session.minutes_markdown && (
              <div
                className="card"
                style={{
                  background: '#101d2f',
                  borderColor: '#58a6ff',
                  marginBottom: 12,
                }}
              >
                <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
                  <strong>📋 Meeting Minutes (صورت‌جلسه نهایی شورا)</strong>
                  <span className="badge info">Round {detail.session.current_round}</span>
                </div>
                <div dir="auto" style={{ whiteSpace: 'pre-wrap', lineHeight: 1.65 }}>
                  {detail.session.minutes_markdown}
                </div>
              </div>
            )}

            {/* Individual Role Reports & Debate Transcript */}
            {detail.contributions.length > 0 && (
              <details open={!detail.session.minutes_markdown}>
                <summary>
                  Council Transcript & Individual Role Reports ({detail.contributions.length})
                </summary>
                <div style={{ marginTop: 8 }}>
                  {detail.contributions.map((c) => (
                    <div
                      key={c.id}
                      className="card"
                      style={{
                        background: c.agent_type === 'user' ? '#132238' : '#161b22',
                        marginBottom: 8,
                      }}
                    >
                      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 4 }}>
                        <div>
                          <span
                            className={`badge ${
                              c.agent_type === 'claude'
                                ? 'purple'
                                : c.agent_type === 'codex'
                                  ? 'info'
                                  : 'ok'
                            }`}
                            style={{ marginRight: 6 }}
                          >
                            {c.agent_type.toUpperCase()}
                          </span>
                          <strong>{c.role_title}</strong>{' '}
                          <span className="muted" style={{ fontSize: 11 }}>
                            [R{c.round_number} · {c.phase}]
                          </span>
                        </div>
                        <span className="muted" style={{ fontSize: 11 }}>
                          {c.duration_ms > 0 ? `${Math.round(c.duration_ms / 1000)}s` : ''}
                          {c.total_tokens > 0 ? ` · ${fmtTokens(c.total_tokens)} tok` : ''}
                          {c.cost_usd > 0 ? ` · ~$${c.cost_usd.toFixed(2)}` : ''}
                        </span>
                      </div>
                      <div dir="auto" style={{ whiteSpace: 'pre-wrap', fontSize: 13 }}>
                        {c.content}
                      </div>
                    </div>
                  ))}
                </div>
              </details>
            )}

            {/* Owner Decision & Action Controls */}
            {!isRunning && (
              <div style={{ marginTop: 14, borderTop: '1px solid #30363d', paddingTop: 12 }}>
                <div className="field">
                  <label>
                    Your Decision / Feedback / Extra Questions (for another round OR doc generation)
                  </label>
                  <textarea
                    dir="auto"
                    rows={3}
                    placeholder="تصمیمات خود را بنویسید، به سوالات باز جواب دهید، یا بگویید روی چه بخشی بیشتر تحقیق کنند..."
                    value={feedback}
                    onChange={(e) => setFeedback(e.target.value)}
                  />
                </div>
                <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  <button
                    className="primary"
                    disabled={busy || !feedback.trim()}
                    onClick={handleFollowup}
                  >
                    Send Feedback &amp; Research More
                  </button>
                  <button
                    className="success"
                    disabled={busy || !detail.session.minutes_markdown}
                    onClick={handleGenerateDocs}
                  >
                    Approve &amp; Generate Docs (docs/, roadmap.md)
                  </button>
                  <button
                    disabled={busy || !detail.session.minutes_markdown}
                    onClick={handleSyncRoadmap}
                  >
                    Sync Roadmap &amp; Create Milestones →
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
