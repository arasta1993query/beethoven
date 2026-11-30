import { useEffect, useRef, useState } from 'react';
import { apiFetch, connectLiveSocket, getToken, setToken } from './api/client';
import {
  type ActivityItem,
  LiveActivityPanel,
  mergeActivityItems,
  parseAgentLine,
} from './components/LiveActivityPanel';
import { TaskDetailModal } from './components/TaskDetailModal';

function statusBadgeClass(status: string): string {
  if (['COMPLETED', 'ACTIVE', 'approved'].includes(status)) return 'badge ok';
  if (['FAILED', 'CANCELLED', 'rejected', 'rate_limited', 'auth_expired'].includes(status))
    return 'badge err';
  if (['AWAITING_HUMAN', 'AWAITING_PLAN_APPROVAL', 'PAUSED', 'FIXING'].includes(status))
    return 'badge warn';
  if (['IMPLEMENTING', 'VERIFYING', 'REVIEWING', 'UPDATING_DOCUMENTATION'].includes(status))
    return 'badge purple';
  return 'badge info';
}

export function App() {
  const [authed, setAuthed] = useState(Boolean(getToken()));
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [loginError, setLoginError] = useState('');

  const [agentsHealth, setAgentsHealth] = useState<any>(null);
  const [discoveredRepos, setDiscoveredRepos] = useState<any[]>([]);
  const [modelOptions, setModelOptions] = useState<{
    claude: Array<{ id: string; label: string }>;
    codex: Array<{ id: string; label: string }>;
  }>({
    claude: [{ id: '', label: 'CLI Default (Recommended)' }],
    codex: [{ id: '', label: 'CLI Default (Recommended)' }],
  });
  const [projects, setProjects] = useState<any[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [projectDetail, setProjectDetail] = useState<any>(null);
  const [notifications, setNotifications] = useState<any[]>([]);
  const [approvals, setApprovals] = useState<any[]>([]);
  const [tab, setTab] = useState<'roadmap' | 'execution' | 'refinement' | 'settings' | 'approvals' | 'notifications' | 'new'>('roadmap');
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [liveLogs, setLiveLogs] = useState<string[]>([]);
  const [activityItems, setActivityItems] = useState<ActivityItem[]>(() => {
    try {
      const saved = sessionStorage.getItem('beethoven_live_activity');
      return saved ? (JSON.parse(saved) as ActivityItem[]) : [];
    } catch {
      return [];
    }
  });
  const [activityOpen, setActivityOpen] = useState(false);
  const streamLineBufRef = useRef<Record<string, string>>({});

  useEffect(() => {
    try {
      sessionStorage.setItem('beethoven_live_activity', JSON.stringify(activityItems.slice(-200)));
    } catch {
      // ignore quota errors
    }
  }, [activityItems]);
  const [busy, setBusy] = useState(false);
  const [runningMilestoneKey, setRunningMilestoneKey] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState('');
  const [bannerSuccess, setBannerSuccess] = useState('');

  // Edit existing project form state
  const [editProj, setEditProj] = useState({
    name: '',
    devBranch: 'develop',
    claudeModel: '',
    codexModel: '',
    verificationCommands: '',
    maxConcurrentWorkers: 2,
    maxReviewAttempts: 5,
    autoCommit: true,
    autoPush: true,
  });

  // Refinement chat state
  const [chatInput, setChatInput] = useState('');
  const [attachSessionId, setAttachSessionId] = useState('');
  const [planInstructions, setPlanInstructions] = useState('');
  const [thinkingSec, setThinkingSec] = useState(0);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!busy) {
      setThinkingSec(0);
      return;
    }
    const t = setInterval(() => setThinkingSec((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [busy]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [projectDetail?.refinementMessages?.length]);

  // New project form state
  const [newProj, setNewProj] = useState({
    name: '',
    repoPath: '',
    devBranch: 'develop',
    claudeModel: '',
    codexModel: '',
    verificationCommands: 'npm test',
    maxConcurrentWorkers: 2,
    maxReviewAttempts: 5,
    autoCommit: true,
    autoPush: true,
    initializeGitIfMissing: false,
  });

  async function refreshAll() {
    try {
      const [h, p, a, n, d, m] = await Promise.all([
        apiFetch<any>('/system/agents'),
        apiFetch<{ projects: any[] }>('/projects'),
        apiFetch<{ approvals: any[] }>('/approvals'),
        apiFetch<{ notifications: any[] }>('/notifications'),
        apiFetch<{ repos: any[] }>('/system/discover-repos').catch(() => ({ repos: [] })),
        apiFetch<{ claude: any[]; codex: any[] }>('/system/models').catch(() => ({
          claude: [{ id: '', label: 'CLI Default (Recommended)' }],
          codex: [{ id: '', label: 'CLI Default (Recommended)' }],
        })),
      ]);
      setAgentsHealth(h);
      setProjects(p.projects);
      setApprovals(a.approvals);
      setNotifications(n.notifications);
      setDiscoveredRepos(d.repos || []);
      setModelOptions(m);
      if (!selectedProjectId && p.projects.length > 0) {
        setSelectedProjectId(p.projects[0].id);
      }
    } catch (err) {
      if (err instanceof Error && err.message === 'Unauthorized') {
        setAuthed(false);
      }
    }
  }

  async function refreshProject(id: string) {
    try {
      const detail = await apiFetch<any>(`/projects/${id}`);
      setProjectDetail(detail);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    }
  }

  useEffect(() => {
    if (!authed) return;
    void refreshAll();
    const timer = setInterval(() => {
      void refreshAll();
      if (selectedProjectId) void refreshProject(selectedProjectId);
    }, 5000);

    const ws = connectLiveSocket((evt) => {
      const ts = (evt.timestamp as string) || new Date().toISOString();
      if (evt.type === 'agent.output') {
        const payload = evt.payload as { agentType?: 'claude' | 'codex'; chunk?: string };
        const agent = payload.agentType || 'claude';
        const execKey = `${(evt.executionId as string) || 'default'}:${agent}`;
        const combined = (streamLineBufRef.current[execKey] || '') + (payload.chunk || '');
        const lines = combined.split('\n');
        streamLineBufRef.current[execKey] = lines.pop() ?? '';

        setLiveLogs((prev) => [...prev.slice(-150), `[${agent}] ${payload.chunk || ''}`]);
        const incoming: ActivityItem[] = [];
        for (const line of lines) {
          incoming.push(...parseAgentLine(agent, line, ts));
        }
        if (incoming.length > 0) {
          setActivityItems((prev) => mergeActivityItems(prev, incoming));
        }
      } else {
        setLiveLogs((prev) => [
          ...prev.slice(-150),
          `[${evt.type}] ${JSON.stringify(evt.payload)}`,
        ]);
        const p = (evt.payload || {}) as Record<string, unknown>;
        setActivityItems((prev) => [
          ...prev.slice(-200),
          {
            id: `${Date.now()}-${Math.random()}`,
            timestamp: ts,
            agent: (p.agentType as 'claude' | 'codex') || 'system',
            kind: 'state',
            title:
              evt.type === 'task.state'
                ? `Task ${p.fromState || ''} → ${p.toState}: ${p.reason || ''}`
                : evt.type === 'agent.started'
                  ? `${String(p.agentType || 'agent').toUpperCase()} started (${p.phase})`
                  : evt.type === 'agent.finished'
                    ? `${String(p.agentType || 'agent').toUpperCase()} finished (${p.status}, ${Math.round(Number(p.durationMs || 0) / 1000)}s)`
                    : String(evt.type),
          },
        ]);
        void refreshAll();
        if (selectedProjectId) void refreshProject(selectedProjectId);
      }
    });

    return () => {
      clearInterval(timer);
      ws?.close();
    };
  }, [authed, selectedProjectId]);

  useEffect(() => {
    if (authed && selectedProjectId) {
      void refreshProject(selectedProjectId);
    }
  }, [authed, selectedProjectId]);

  useEffect(() => {
    if (projectDetail?.project) {
      const p = projectDetail.project;
      setEditProj({
        name: p.name || '',
        devBranch: p.dev_branch || 'develop',
        claudeModel: p.claude_model || '',
        codexModel: p.codex_model || '',
        verificationCommands: (p.verification_commands || []).join('\n'),
        maxConcurrentWorkers: p.max_concurrent_workers ?? 2,
        maxReviewAttempts: p.max_review_attempts ?? 5,
        autoCommit: p.git_policy?.autoCommit ?? true,
        autoPush: p.git_policy?.autoPush ?? true,
      });
    }
  }, [projectDetail?.project?.id, projectDetail?.project?.updated_at]);

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setLoginError('');
    try {
      const res = await apiFetch<{ token: string }>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      });
      setToken(res.token);
      setAuthed(true);
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : 'Login failed');
    }
  }

  async function runAction(fn: () => Promise<void>) {
    setBusy(true);
    setBannerError('');
    try {
      await fn();
      await refreshAll();
      if (selectedProjectId) await refreshProject(selectedProjectId);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  if (!authed) {
    return (
      <div className="login-box">
        <h2 style={{ marginTop: 0 }}>Beethoven Orchestrator</h2>
        <p className="muted">Sign in to manage Claude Code & Codex autonomous workflows.</p>
        <form onSubmit={handleLogin}>
          <div className="field">
            <label>Username</label>
            <input value={username} onChange={(e) => setUsername(e.target.value)} />
          </div>
          <div className="field">
            <label>Password</label>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          {loginError && <p style={{ color: '#f85149', fontSize: 13 }}>{loginError}</p>}
          <button type="submit" className="primary" style={{ width: '100%' }}>
            Sign In
          </button>
        </form>
      </div>
    );
  }

  const pendingApprovalsCount = approvals.filter((a) => a.status === 'pending').length;
  const unreadNotifsCount = notifications.filter((n) => !n.read_at).length;

  return (
    <div>
      <header className="topbar">
        <div className="row">
          <h1>Beethoven</h1>
          <span className="muted">Claude Code + Codex Orchestrator</span>
        </div>
        <div className="badges">
          <span className={agentsHealth?.claude?.authenticated ? 'badge ok' : 'badge err'}>
            Claude: {agentsHealth?.claude?.authenticated ? 'Ready' : 'Auth Needed'}
          </span>
          <span className={agentsHealth?.codex?.authenticated ? 'badge ok' : 'badge err'}>
            Codex: {agentsHealth?.codex?.authenticated ? 'Ready' : 'Auth Needed'}
          </span>
          <button
            className={(agentsHealth?.activeProcesses?.length || 0) > 0 ? 'primary' : ''}
            onClick={() => setActivityOpen((v) => !v)}
          >
            {(agentsHealth?.activeProcesses?.length || 0) > 0 && <span className="spinner" />}
            Live Activity ({agentsHealth?.activeProcesses?.length || 0})
          </button>
          <button onClick={() => setTab('approvals')}>
            Approvals ({pendingApprovalsCount})
          </button>
          <button onClick={() => setTab('notifications')}>
            Alerts ({unreadNotifsCount})
          </button>
          <button
            onClick={() => {
              setToken(null);
              setAuthed(false);
            }}
          >
            Sign Out
          </button>
        </div>
      </header>

      <div className="layout">
        <aside className="sidebar">
          <button className="primary" onClick={() => setTab('new')}>
            + Register / New Project
          </button>
          <div className="muted">Projects ({projects.length})</div>
          {projects.map((p) => (
            <div
              key={p.id}
              className={`project-item ${p.id === selectedProjectId ? 'selected' : ''}`}
              onClick={() => {
                setSelectedProjectId(p.id);
                if (tab === 'new') setTab('execution');
              }}
            >
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <strong>{p.name}</strong>
                <span className={statusBadgeClass(p.status)}>{p.status}</span>
              </div>
              <div className="muted" style={{ marginTop: 4 }}>
                {p.completed_tasks ?? 0}/{p.total_tasks ?? 0} tasks | branch: {p.dev_branch}
              </div>
            </div>
          ))}
        </aside>

        <main className="main">
          {bannerError && (
            <div className="card" style={{ borderColor: '#f85149' }}>
              <strong>Error:</strong> {bannerError}
            </div>
          )}
          {bannerSuccess && (
            <div className="card" style={{ borderColor: '#3fb950' }}>
              {bannerSuccess}
            </div>
          )}

          <div className="tabs">
            <button
              className={tab === 'roadmap' ? 'active' : ''}
              onClick={() => setTab('roadmap')}
              disabled={!projectDetail}
            >
              Roadmap & Milestones ({projectDetail?.milestones?.length ?? 0})
            </button>
            <button
              className={tab === 'execution' ? 'active' : ''}
              onClick={() => setTab('execution')}
            >
              Active Execution
            </button>
            <button
              className={tab === 'refinement' ? 'active' : ''}
              onClick={() => setTab('refinement')}
            >
              Interactive Refinement
            </button>
            <button
              className={tab === 'settings' ? 'active' : ''}
              onClick={() => setTab('settings')}
              disabled={!projectDetail}
            >
              Project Settings
            </button>
            <button
              className={tab === 'approvals' ? 'active' : ''}
              onClick={() => setTab('approvals')}
            >
              Human Approvals ({pendingApprovalsCount})
            </button>
            <button
              className={tab === 'notifications' ? 'active' : ''}
              onClick={() => setTab('notifications')}
            >
              Notifications ({unreadNotifsCount})
            </button>
          </div>

          {tab === 'new' && (
            <div className="card" style={{ maxWidth: 760 }}>
              <h3>Create or Register Local Project</h3>
              {discoveredRepos.length > 0 && (
                <div className="card" style={{ background: '#0d1117', marginBottom: 14 }}>
                  <h4 style={{ marginTop: 0 }}>Discovered Local Git Repositories ({discoveredRepos.length})</h4>
                  <p className="muted" style={{ marginTop: -6 }}>
                    Click any existing repository to auto-fill its path and settings (read-only scan; nothing is modified until you register and approve a plan).
                  </p>
                  <div style={{ maxHeight: 220, overflowY: 'auto', display: 'grid', gap: 6 }}>
                    {discoveredRepos.map((repo) => (
                      <div
                        key={repo.repoPath}
                        className="row"
                        style={{
                          justifyContent: 'space-between',
                          padding: '6px 10px',
                          border: '1px solid #30363d',
                          borderRadius: 6,
                        }}
                      >
                        <div>
                          <strong>{repo.name}</strong>{' '}
                          <span className="muted">({repo.currentBranch})</span>
                          {repo.hasClaudeMd && <span className="badge info" style={{ marginLeft: 6 }}>CLAUDE.md</span>}
                          {repo.hasAgentsMd && <span className="badge purple" style={{ marginLeft: 4 }}>AGENTS.md</span>}
                          {repo.hasDocsDir && <span className="badge ok" style={{ marginLeft: 4 }}>docs/</span>}
                          <div className="muted" style={{ fontSize: 11 }}>{repo.repoPath}</div>
                        </div>
                        <button
                          disabled={repo.alreadyRegistered}
                          onClick={() =>
                            setNewProj((prev) => ({
                              ...prev,
                              name: repo.name,
                              repoPath: repo.repoPath,
                              devBranch: repo.currentBranch === 'main' || repo.currentBranch === 'master'
                                ? 'develop'
                                : repo.currentBranch,
                            }))
                          }
                        >
                          {repo.alreadyRegistered ? 'Registered' : 'Use This Repo'}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              <div className="grid-2">
                <div className="field">
                  <label>Project Name</label>
                  <input
                    value={newProj.name}
                    onChange={(e) => setNewProj({ ...newProj, name: e.target.value })}
                    placeholder="My Service"
                  />
                </div>
                <div className="field">
                  <label>Repository Path (must be under ALLOWED_REPO_ROOTS)</label>
                  <input
                    value={newProj.repoPath}
                    onChange={(e) => setNewProj({ ...newProj, repoPath: e.target.value })}
                    placeholder="/home/alireza/MyProject/my-repo"
                  />
                </div>
                <div className="field">
                  <label>Development Branch</label>
                  <input
                    value={newProj.devBranch}
                    onChange={(e) => setNewProj({ ...newProj, devBranch: e.target.value })}
                  />
                </div>
                <div className="field">
                  <label>Verification Commands (one per line)</label>
                  <textarea
                    rows={2}
                    value={newProj.verificationCommands}
                    onChange={(e) =>
                      setNewProj({ ...newProj, verificationCommands: e.target.value })
                    }
                  />
                </div>
                <div className="field">
                  <label>Claude Model</label>
                  <select
                    value={newProj.claudeModel}
                    onChange={(e) => setNewProj({ ...newProj, claudeModel: e.target.value })}
                  >
                    {modelOptions.claude.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label>Codex Model</label>
                  <select
                    value={newProj.codexModel}
                    onChange={(e) => setNewProj({ ...newProj, codexModel: e.target.value })}
                  >
                    {modelOptions.codex.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label>Max Concurrent Codex Workers</label>
                  <input
                    type="number"
                    min={1}
                    max={16}
                    value={newProj.maxConcurrentWorkers}
                    onChange={(e) =>
                      setNewProj({ ...newProj, maxConcurrentWorkers: Number(e.target.value) })
                    }
                  />
                </div>
                <div className="field">
                  <label>Max Review Attempts</label>
                  <input
                    type="number"
                    min={1}
                    max={20}
                    value={newProj.maxReviewAttempts}
                    onChange={(e) =>
                      setNewProj({ ...newProj, maxReviewAttempts: Number(e.target.value) })
                    }
                  />
                </div>
              </div>
              <div className="row" style={{ marginBottom: 12 }}>
                <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <input
                    type="checkbox"
                    style={{ width: 'auto' }}
                    checked={newProj.autoCommit}
                    onChange={(e) => setNewProj({ ...newProj, autoCommit: e.target.checked })}
                  />
                  Auto Commit
                </label>
                <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <input
                    type="checkbox"
                    style={{ width: 'auto' }}
                    checked={newProj.autoPush}
                    onChange={(e) => setNewProj({ ...newProj, autoPush: e.target.checked })}
                  />
                  Auto Push
                </label>
                <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <input
                    type="checkbox"
                    style={{ width: 'auto' }}
                    checked={newProj.initializeGitIfMissing}
                    onChange={(e) =>
                      setNewProj({ ...newProj, initializeGitIfMissing: e.target.checked })
                    }
                  />
                  Initialize Git if missing
                </label>
              </div>
              <button
                className="primary"
                disabled={busy}
                onClick={() =>
                  runAction(async () => {
                    const res = await apiFetch<{ project: any }>('/projects', {
                      method: 'POST',
                      body: JSON.stringify({
                        name: newProj.name,
                        repoPath: newProj.repoPath,
                        devBranch: newProj.devBranch,
                        claudeModel: newProj.claudeModel || null,
                        codexModel: newProj.codexModel || null,
                        maxConcurrentWorkers: newProj.maxConcurrentWorkers,
                        maxReviewAttempts: newProj.maxReviewAttempts,
                        verificationCommands: newProj.verificationCommands
                          .split('\n')
                          .map((s) => s.trim())
                          .filter(Boolean),
                        gitPolicy: {
                          autoCommit: newProj.autoCommit,
                          autoPush: newProj.autoPush,
                          allowMainPush: false,
                        },
                        initializeGitIfMissing: newProj.initializeGitIfMissing,
                      }),
                    });
                    setSelectedProjectId(res.project.id);
                    setTab('refinement');
                  })
                }
              >
                Create Project
              </button>
            </div>
          )}

          {tab === 'roadmap' && projectDetail && (
            <>
              <div className="card">
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <div>
                    <h2 style={{ margin: 0 }}>Roadmap & Milestones — {projectDetail.project.name}</h2>
                    <div className="muted">
                      Claude scans your roadmap/tasks docs and codebase to detect completed vs remaining milestones.
                      {projectDetail.project.auto_continue_milestones && (
                        <span className="badge ok" style={{ marginLeft: 8 }}>
                          DO IT ALL ACTIVE
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="row">
                    <button
                      disabled={busy}
                      onClick={() =>
                        runAction(async () => {
                          setBannerSuccess('');
                          const out = await apiFetch<any>(
                            `/projects/${projectDetail.project.id}/roadmap/discover`,
                            { method: 'POST' },
                          );
                          setBannerSuccess(
                            `Detected ${out.milestones?.length ?? 0} milestones from: ${(out.detectedFiles || []).join(', ') || 'repository docs'}`,
                          );
                        })
                      }
                    >
                      {busy ? `Scanning (${thinkingSec}s)...` : 'Scan Roadmap with Claude'}
                    </button>
                    {projectDetail.project.auto_continue_milestones ? (
                      <button
                        className="danger"
                        disabled={busy}
                        onClick={() =>
                          runAction(async () => {
                            await apiFetch(
                              `/projects/${projectDetail.project.id}/roadmap/stop-auto`,
                              { method: 'POST' },
                            );
                            setBannerSuccess('Auto-continue stopped (active tasks will finish safely).');
                          })
                        }
                      >
                        Stop Auto-Continue
                      </button>
                    ) : (
                      <button
                        className="success"
                        disabled={busy}
                        onClick={() =>
                          runAction(async () => {
                            setBannerSuccess('');
                            await apiFetch(
                              `/projects/${projectDetail.project.id}/roadmap/do-it-all`,
                              { method: 'POST' },
                            );
                            setBannerSuccess(
                              'Do It All started! Beethoven will run remaining milestones automatically (in parallel where safe).',
                            );
                            setTab('execution');
                          })
                        }
                      >
                        {busy ? `Planning (${thinkingSec}s)...` : 'Do It All (Auto)'}
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {(projectDetail.milestones || []).length === 0 ? (
                <div className="card">
                  <p className="muted">
                    No milestones scanned yet. Click <strong>Scan Roadmap with Claude</strong> to automatically detect your project's roadmap, completed work, and remaining milestones.
                  </p>
                </div>
              ) : (
                <div className="grid-2">
                  <div className="card">
                    <h4>
                      Remaining & Active Milestones (
                      {(projectDetail.milestones || []).filter((m: any) => m.status !== 'completed').length})
                    </h4>
                    {(projectDetail.milestones || [])
                      .filter((m: any) => m.status !== 'completed')
                      .map((m: any) => {
                        const mTasks = (projectDetail.tasks || []).filter(
                          (t: any) => t.milestone === m.milestone_key,
                        );
                        const doneTasks = mTasks.filter((t: any) => t.status === 'COMPLETED').length;
                        const activeSubTasks = mTasks.filter((t: any) =>
                          ['IMPLEMENTING', 'VERIFYING', 'REVIEWING', 'FIXING', 'UPDATING_DOCUMENTATION', 'COMMITTING', 'PUSHING'].includes(
                            t.status,
                          ),
                        );
                        const isRunning =
                          m.status === 'in_progress' || runningMilestoneKey === m.milestone_key;
                        return (
                          <div
                            key={m.id}
                            className="card"
                            style={{
                              background: isRunning ? '#151226' : '#0d1117',
                              borderColor: isRunning ? '#bc8cff' : '#30363d',
                              marginBottom: 10,
                            }}
                          >
                            <div className="row" style={{ justifyContent: 'space-between' }}>
                              <div>
                                {isRunning && <span className="spinner" />}
                                <strong>{m.milestone_key}: {m.title}</strong>{' '}
                                <span className={statusBadgeClass(m.status.toUpperCase())}>
                                  {isRunning ? 'in_progress' : m.status}
                                </span>
                                {m.parallelizable && (
                                  <span className="badge info" style={{ marginLeft: 6 }}>
                                    parallelizable
                                  </span>
                                )}
                              </div>
                              <button
                                className="primary"
                                disabled={busy || isRunning}
                                onClick={() =>
                                  runAction(async () => {
                                    setBannerSuccess('');
                                    setRunningMilestoneKey(m.milestone_key);
                                    try {
                                      await apiFetch(
                                        `/projects/${projectDetail.project.id}/milestones/${encodeURIComponent(m.milestone_key)}/run`,
                                        { method: 'POST' },
                                      );
                                      setBannerSuccess(`Started milestone ${m.milestone_key}!`);
                                      setTab('execution');
                                    } finally {
                                      setRunningMilestoneKey(null);
                                    }
                                  })
                                }
                              >
                                {isRunning ? (
                                  <>
                                    <span className="spinner" />
                                    {runningMilestoneKey === m.milestone_key
                                      ? `Planning (${thinkingSec}s)...`
                                      : 'Running...'}
                                  </>
                                ) : (
                                  'Run This Milestone'
                                )}
                              </button>
                            </div>
                            {isRunning && (
                              <div className="muted" style={{ color: '#bc8cff', marginTop: 6 }}>
                                {activeSubTasks.length > 0
                                  ? `Active: ${activeSubTasks.map((t: any) => `${t.task_key} (${t.status})`).join(', ')}`
                                  : runningMilestoneKey === m.milestone_key
                                    ? `Claude is generating tasks for ${m.milestone_key}... (${thinkingSec}s)`
                                    : 'Orchestrating tasks...'}
                              </div>
                            )}
                            <p dir="auto" className="muted" style={{ margin: '6px 0' }}>
                              {m.description}
                            </p>
                            <div className="muted" style={{ fontSize: 11 }}>
                              Deps: {(m.dependencies || []).join(', ') || 'None'}
                              {m.source_doc ? ` | Source: ${m.source_doc}` : ''}
                              {mTasks.length > 0 ? ` | Tasks: ${doneTasks}/${mTasks.length}` : ''}
                            </div>
                          </div>
                        );
                      })}
                  </div>

                  <div className="card">
                    <h4>
                      Completed Milestones (
                      {(projectDetail.milestones || []).filter((m: any) => m.status === 'completed').length})
                    </h4>
                    {(projectDetail.milestones || [])
                      .filter((m: any) => m.status === 'completed')
                      .map((m: any) => (
                        <div
                          key={m.id}
                          className="card"
                          style={{ background: '#0d1117', borderColor: '#234d2c', marginBottom: 10 }}
                        >
                          <div className="row" style={{ justifyContent: 'space-between' }}>
                            <strong>✓ {m.milestone_key}: {m.title}</strong>
                            <span className="badge ok">completed</span>
                          </div>
                          <p dir="auto" className="muted" style={{ margin: '6px 0' }}>
                            {m.description}
                          </p>
                          {m.source_doc && (
                            <div className="muted" style={{ fontSize: 11 }}>
                              Source: {m.source_doc}
                            </div>
                          )}
                        </div>
                      ))}
                  </div>
                </div>
              )}
            </>
          )}

          {tab === 'execution' && projectDetail && (
            <>
              <div className="card">
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <div>
                    <h2 style={{ margin: 0 }}>{projectDetail.project.name}</h2>
                    <div className="muted">
                      Milestone: <strong>{projectDetail.project.current_milestone}</strong> | Repo:{' '}
                      <code>{projectDetail.project.repo_path}</code> | Branch:{' '}
                      <code>{projectDetail.project.dev_branch}</code> | Workers:{' '}
                      {projectDetail.project.max_concurrent_workers}
                    </div>
                  </div>
                  <div className="row">
                    {projectDetail.project.status === 'AWAITING_PLAN_APPROVAL' && (
                      <button
                        className="success"
                        disabled={busy}
                        onClick={() =>
                          runAction(() =>
                            apiFetch(`/projects/${projectDetail.project.id}/plan/approve`, {
                              method: 'POST',
                              body: JSON.stringify({ startImmediately: true }),
                            }),
                          )
                        }
                      >
                        Approve Plan & Start
                      </button>
                    )}
                    {projectDetail.project.status === 'ACTIVE' ? (
                      <button
                        disabled={busy}
                        onClick={() =>
                          runAction(() =>
                            apiFetch(`/projects/${projectDetail.project.id}/pause`, {
                              method: 'POST',
                            }),
                          )
                        }
                      >
                        Pause Scheduling
                      </button>
                    ) : (
                      ['PAUSED', 'AWAITING_HUMAN'].includes(projectDetail.project.status) && (
                        <button
                          className="primary"
                          disabled={busy}
                          onClick={() =>
                            runAction(() =>
                              apiFetch(`/projects/${projectDetail.project.id}/resume`, {
                                method: 'POST',
                              }),
                            )
                          }
                        >
                          Resume Autonomous Dev
                        </button>
                      )
                    )}
                  </div>
                </div>
              </div>

              <div className="card">
                <h4>Tasks ({projectDetail.tasks.length})</h4>
                <table>
                  <thead>
                    <tr>
                      <th>ID</th>
                      <th>Title</th>
                      <th>Status</th>
                      <th>Deps</th>
                      <th>Reviews</th>
                      <th>Worktree / Branch</th>
                      <th>Commit</th>
                    </tr>
                  </thead>
                  <tbody>
                    {projectDetail.tasks.map((t: any) => (
                      <tr
                        key={t.id}
                        style={{ cursor: 'pointer' }}
                        onClick={() => setSelectedTaskId(t.id)}
                      >
                        <td><strong>{t.task_key}</strong></td>
                        <td>{t.title}</td>
                        <td><span className={statusBadgeClass(t.status)}>{t.status}</span></td>
                        <td className="muted">{(t.dependencies || []).join(', ') || '—'}</td>
                        <td>{t.review_attempts}/{t.max_review_attempts || projectDetail.project.max_review_attempts}</td>
                        <td className="muted">{t.branch_name || '—'}</td>
                        <td className="muted">{t.commit_hash ? t.commit_hash.slice(0, 8) : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {projectDetail.tasks.length > 0 && (
                <div className="card">
                  <h4>Task Dependency Graph</h4>
                  <div className="row" style={{ alignItems: 'stretch' }}>
                    {projectDetail.tasks.map((t: any) => (
                      <div
                        key={t.id}
                        className="card"
                        style={{ margin: 0, minWidth: 190, cursor: 'pointer', flex: '0 1 auto' }}
                        onClick={() => setSelectedTaskId(t.id)}
                      >
                        <div className="row" style={{ justifyContent: 'space-between' }}>
                          <strong>{t.task_key}</strong>
                          <span className={statusBadgeClass(t.status)}>{t.status}</span>
                        </div>
                        <div style={{ fontSize: 12, marginTop: 4 }}>{t.title}</div>
                        <div className="muted" style={{ marginTop: 4 }}>
                          {(t.dependencies || []).length > 0
                            ? `Depends on: ${(t.dependencies || []).join(', ')}`
                            : 'Root task (no prerequisites)'}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="grid-2">
                <div className="card">
                  <h4>Active Git Worktrees ({projectDetail.worktrees?.length || 0})</h4>
                  {(projectDetail.worktrees || []).map((w: any, i: number) => (
                    <div key={i} className="muted" style={{ marginBottom: 4 }}>
                      <code>{w.path}</code> ({w.branch || 'detached'})
                    </div>
                  ))}
                </div>
                <div className="card">
                  <h4>Agent Sessions ({projectDetail.sessions?.length || 0})</h4>
                  {(projectDetail.sessions || []).slice(0, 8).map((s: any) => (
                    <div key={s.id} className="muted" style={{ marginBottom: 4 }}>
                      <strong>{s.agent_type}</strong>/{s.role}: <code>{s.external_session_id || 'pending'}</code> [{s.status}]
                    </div>
                  ))}
                </div>
              </div>

              <div className="card">
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <h4 style={{ margin: 0 }}>Live Agent Output & Events</h4>
                  <button onClick={() => setLiveLogs([])}>Clear</button>
                </div>
                <pre>{liveLogs.join('\n') || 'Listening for live events...'}</pre>
              </div>
            </>
          )}

          {tab === 'refinement' && projectDetail && (
            <div className="card">
              <h3>Interactive Refinement with Claude Code — {projectDetail.project.name}</h3>
              <p className="muted">
                Discuss requirements, architecture, and docs with Claude. Implementation will NOT
                start until you generate and explicitly approve the plan.
              </p>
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
                    <div dir="auto" style={{ whiteSpace: 'pre-wrap' }}>{m.content}</div>
                  </div>
                ))}
                {busy && (
                  <div className="card" style={{ borderColor: '#58a6ff', background: '#101d2f' }}>
                    <strong>Claude is thinking...</strong>{' '}
                    <span className="muted">({thinkingSec}s elapsed — Opus responses can take 30–120s)</span>
                  </div>
                )}
                <div ref={chatEndRef} />
              </div>
              <div className="field" style={{ maxWidth: 420 }}>
                <label>Attach Existing Claude Code Session ID (optional — leave blank for new/current)</label>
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
              <h4>Complete Refinement & Generate Implementation Plan</h4>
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
                      setTab('execution');
                    })
                  }
                >
                  Generate Structured Plan
                </button>
              </div>
            </div>
          )}

          {tab === 'settings' && projectDetail && (
            <div className="card" style={{ maxWidth: 720 }}>
              <h3>Project Settings — {projectDetail.project.name}</h3>
              <p className="muted">
                Repo: <code>{projectDetail.project.repo_path}</code>
              </p>
              <div className="grid-2">
                <div className="field">
                  <label>Project Name</label>
                  <input
                    value={editProj.name}
                    onChange={(e) => setEditProj({ ...editProj, name: e.target.value })}
                  />
                </div>
                <div className="field">
                  <label>Development Branch</label>
                  <input
                    value={editProj.devBranch}
                    onChange={(e) => setEditProj({ ...editProj, devBranch: e.target.value })}
                  />
                </div>
                <div className="field">
                  <label>Claude Model</label>
                  <select
                    value={
                      modelOptions.claude.some((m) => m.id === editProj.claudeModel)
                        ? editProj.claudeModel
                        : ''
                    }
                    onChange={(e) => setEditProj({ ...editProj, claudeModel: e.target.value })}
                  >
                    {modelOptions.claude.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                  {editProj.claudeModel &&
                    !modelOptions.claude.some((m) => m.id === editProj.claudeModel) && (
                      <div className="muted" style={{ color: '#f85149', marginTop: 4 }}>
                        Current saved value "{editProj.claudeModel}" is not in the standard list — click Save Settings to switch to the selected dropdown model.
                      </div>
                    )}
                </div>
                <div className="field">
                  <label>Codex Model</label>
                  <select
                    value={
                      modelOptions.codex.some((m) => m.id === editProj.codexModel)
                        ? editProj.codexModel
                        : ''
                    }
                    onChange={(e) => setEditProj({ ...editProj, codexModel: e.target.value })}
                  >
                    {modelOptions.codex.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                  {editProj.codexModel &&
                    !modelOptions.codex.some((m) => m.id === editProj.codexModel) && (
                      <div className="muted" style={{ color: '#f85149', marginTop: 4 }}>
                        Current saved value "{editProj.codexModel}" is not in the standard list — click Save Settings to switch to the selected dropdown model.
                      </div>
                    )}
                </div>
                <div className="field">
                  <label>Verification Commands (one per line)</label>
                  <textarea
                    rows={3}
                    value={editProj.verificationCommands}
                    onChange={(e) =>
                      setEditProj({ ...editProj, verificationCommands: e.target.value })
                    }
                  />
                </div>
                <div className="field">
                  <label>Max Concurrent Codex Workers</label>
                  <input
                    type="number"
                    min={1}
                    max={16}
                    value={editProj.maxConcurrentWorkers}
                    onChange={(e) =>
                      setEditProj({ ...editProj, maxConcurrentWorkers: Number(e.target.value) })
                    }
                  />
                  <label style={{ marginTop: 8 }}>Max Review Attempts</label>
                  <input
                    type="number"
                    min={1}
                    max={20}
                    value={editProj.maxReviewAttempts}
                    onChange={(e) =>
                      setEditProj({ ...editProj, maxReviewAttempts: Number(e.target.value) })
                    }
                  />
                </div>
              </div>
              <div className="row" style={{ marginBottom: 12 }}>
                <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <input
                    type="checkbox"
                    style={{ width: 'auto' }}
                    checked={editProj.autoCommit}
                    onChange={(e) => setEditProj({ ...editProj, autoCommit: e.target.checked })}
                  />
                  Auto Commit
                </label>
                <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <input
                    type="checkbox"
                    style={{ width: 'auto' }}
                    checked={editProj.autoPush}
                    onChange={(e) => setEditProj({ ...editProj, autoPush: e.target.checked })}
                  />
                  Auto Push
                </label>
              </div>
              <button
                className="primary"
                disabled={busy}
                onClick={() =>
                  runAction(async () => {
                    setBannerSuccess('');
                    const safeClaude = modelOptions.claude.some((m) => m.id === editProj.claudeModel)
                      ? editProj.claudeModel
                      : '';
                    const safeCodex = modelOptions.codex.some((m) => m.id === editProj.codexModel)
                      ? editProj.codexModel
                      : '';
                    await apiFetch(`/projects/${projectDetail.project.id}`, {
                      method: 'PATCH',
                      body: JSON.stringify({
                        name: editProj.name,
                        devBranch: editProj.devBranch,
                        claudeModel: safeClaude || null,
                        codexModel: safeCodex || null,
                        maxConcurrentWorkers: editProj.maxConcurrentWorkers,
                        maxReviewAttempts: editProj.maxReviewAttempts,
                        verificationCommands: editProj.verificationCommands
                          .split('\n')
                          .map((s) => s.trim())
                          .filter(Boolean),
                        gitPolicy: {
                          ...(projectDetail.project.git_policy || {}),
                          autoCommit: editProj.autoCommit,
                          autoPush: editProj.autoPush,
                        },
                      }),
                    });
                    setBannerSuccess('Project settings saved.');
                  })
                }
              >
                Save Settings
              </button>
            </div>
          )}

          {tab === 'approvals' && (
            <div className="card">
              <h3>Human Approval Gates</h3>
              {approvals.length === 0 && <p className="muted">No approvals recorded.</p>}
              {approvals.map((a) => (
                <div key={a.id} className="card">
                  <div className="row" style={{ justifyContent: 'space-between' }}>
                    <div>
                      <strong>{a.title}</strong>{' '}
                      <span className={statusBadgeClass(a.status)}>{a.status}</span>
                      <div className="muted">
                        Project: {a.project_name} {a.task_key ? `| Task: ${a.task_key}` : ''} | Gate:{' '}
                        {a.gate_type}
                      </div>
                    </div>
                    {a.status === 'pending' && (
                      <div className="row">
                        <button
                          className="success"
                          disabled={busy}
                          onClick={() =>
                            runAction(() =>
                              apiFetch(`/approvals/${a.id}/resolve`, {
                                method: 'POST',
                                body: JSON.stringify({ decision: 'approved' }),
                              }),
                            )
                          }
                        >
                          Approve
                        </button>
                        <button
                          className="danger"
                          disabled={busy}
                          onClick={() =>
                            runAction(() =>
                              apiFetch(`/approvals/${a.id}/resolve`, {
                                method: 'POST',
                                body: JSON.stringify({ decision: 'rejected' }),
                              }),
                            )
                          }
                        >
                          Reject
                        </button>
                      </div>
                    )}
                  </div>
                  <p style={{ whiteSpace: 'pre-wrap' }}>{a.description}</p>
                </div>
              ))}
            </div>
          )}

          {tab === 'notifications' && (
            <div className="card">
              <h3>Notifications</h3>
              {notifications.map((n) => (
                <div key={n.id} className="card">
                  <div className="row" style={{ justifyContent: 'space-between' }}>
                    <div>
                      <strong>{n.title}</strong>{' '}
                      <span className={statusBadgeClass(n.severity)}>{n.severity}</span>
                      <span className="muted" style={{ marginLeft: 8 }}>
                        {new Date(n.created_at).toLocaleString()}
                      </span>
                    </div>
                    {!n.read_at && (
                      <button
                        onClick={() =>
                          runAction(() => apiFetch(`/notifications/${n.id}/read`, { method: 'POST' }))
                        }
                      >
                        Mark Read
                      </button>
                    )}
                  </div>
                  <p>{n.message}</p>
                </div>
              ))}
            </div>
          )}
        </main>
      </div>

      <LiveActivityPanel
        open={activityOpen}
        onClose={() => setActivityOpen(false)}
        items={activityItems}
        activeProcesses={agentsHealth?.activeProcesses || []}
        onClear={() => {
          setActivityItems([]);
          sessionStorage.removeItem('beethoven_live_activity');
        }}
      />

      {selectedTaskId && (
        <TaskDetailModal
          taskId={selectedTaskId}
          onClose={() => setSelectedTaskId(null)}
          onUpdated={() => {
            if (selectedProjectId) void refreshProject(selectedProjectId);
          }}
        />
      )}
    </div>
  );
}
