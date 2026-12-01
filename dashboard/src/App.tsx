import { useEffect, useRef, useState } from 'react';
import { apiFetch, connectLiveSocket, getToken, setToken } from './api/client';
import { AnalyticsPanel, type ProjectAnalytics } from './components/AnalyticsPanel';
import { CouncilPanel } from './components/CouncilPanel';
import {
  type ActivityItem,
  LiveActivityPanel,
  mergeActivityItems,
  parseAgentLine,
} from './components/LiveActivityPanel';
import { TaskDetailModal } from './components/TaskDetailModal';
import {
  type DashboardTab,
  parseRoute,
  syncBrowserUrl,
  TAB_TITLES,
} from './utils/router';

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
  const initialRoute = useRef(parseRoute(window.location.pathname)).current;
  const [projects, setProjects] = useState<any[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(initialRoute.projectId);
  const [projectDetail, setProjectDetail] = useState<any>(null);
  const [notifications, setNotifications] = useState<any[]>([]);
  const [approvals, setApprovals] = useState<any[]>([]);
  const [tab, setTab] = useState<DashboardTab>(initialRoute.tab);
  const selectedProjectIdRef = useRef<string | null>(selectedProjectId);
  const tabRef = useRef<DashboardTab>(tab);

  useEffect(() => {
    selectedProjectIdRef.current = selectedProjectId;
  }, [selectedProjectId]);

  useEffect(() => {
    tabRef.current = tab;
  }, [tab]);

  function navigate(
    nextProjectId: string | null,
    nextTab: DashboardTab,
    mode: 'push' | 'replace' = 'push',
  ) {
    if (nextProjectId !== selectedProjectIdRef.current) {
      setSelectedTaskId(null);
      setExecMilestoneTab('ACTIVE');
      setAnalytics(null);
      setSelectedProjectId(nextProjectId);
      selectedProjectIdRef.current = nextProjectId;
    }
    setTab(nextTab);
    tabRef.current = nextTab;
    syncBrowserUrl(nextProjectId, nextTab, mode);
  }

  function navigateTab(nextTab: DashboardTab, mode: 'push' | 'replace' = 'push') {
    setTab(nextTab);
    tabRef.current = nextTab;
    syncBrowserUrl(nextTab === 'new' ? null : selectedProjectIdRef.current, nextTab, mode);
  }

  useEffect(() => {
    const onPopState = () => {
      const next = parseRoute(window.location.pathname);
      if (next.projectId && next.projectId !== selectedProjectIdRef.current) {
        setSelectedTaskId(null);
        setExecMilestoneTab('ACTIVE');
        setAnalytics(null);
        setSelectedProjectId(next.projectId);
        selectedProjectIdRef.current = next.projectId;
      }
      setTab(next.tab);
      tabRef.current = next.tab;
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    const projectName =
      projectDetail?.project?.id === selectedProjectId
        ? projectDetail?.project?.name
        : projects.find((p) => p.id === selectedProjectId)?.name;
    const tabLabel = TAB_TITLES[tab];
    document.title =
      tab === 'new' || !projectName
        ? `${tabLabel} — Beethoven`
        : `${projectName} · ${tabLabel} — Beethoven`;
  }, [projectDetail?.project?.id, projectDetail?.project?.name, projects, selectedProjectId, tab]);
  const [analytics, setAnalytics] = useState<ProjectAnalytics | null>(null);
  const [allowRefineDocEdits, setAllowRefineDocEdits] = useState(true);
  const [dbLogs, setDbLogs] = useState<{ executions: any[]; reviews: any[] }>({
    executions: [],
    reviews: [],
  });
  const [loadedExecLogs, setLoadedExecLogs] = useState<Record<string, any>>({});
  const [logFilter, setLogFilter] = useState<'all' | 'claude' | 'codex' | 'reviews'>('all');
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
  const taskKeyByIdRef = useRef<Record<string, string>>({});

  useEffect(() => {
    const map: Record<string, string> = {};
    for (const t of projectDetail?.tasks || []) {
      if (t.id && t.task_key) map[t.id] = t.task_key;
    }
    taskKeyByIdRef.current = map;
  }, [projectDetail?.tasks]);

  useEffect(() => {
    try {
      sessionStorage.setItem('beethoven_live_activity', JSON.stringify(activityItems.slice(-200)));
    } catch {
      // ignore quota errors
    }
  }, [activityItems]);
  const [busy, setBusy] = useState(false);
  const [runningMilestoneKey, setRunningMilestoneKey] = useState<string | null>(null);
  const [execMilestoneTab, setExecMilestoneTab] = useState<string>('ACTIVE');
  const [refineMode, setRefineMode] = useState<'council' | 'solo'>('council');
  const [bannerError, setBannerError] = useState('');
  const [bannerSuccess, setBannerSuccess] = useState('');

  // Edit existing project form state
  const [editProj, setEditProj] = useState({
    name: '',
    devBranch: 'develop',
    claudeModel: '',
    claudeDocsModel: 'sonnet',
    codexModel: '',
    claudeEffort: 'medium',
    claudeDocsEffort: 'low',
    codexEffort: 'medium',
    verificationCommands: '',
    maxConcurrentWorkers: 2,
    maxReviewAttempts: 5,
    autoCommit: true,
    autoPush: true,
    autoApproveTaskGates: true,
  });

  // Refinement chat state
  const [chatInput, setChatInput] = useState('');
  const [attachSessionId, setAttachSessionId] = useState('');
  const [planInstructions, setPlanInstructions] = useState('');
  const [thinkingSec, setThinkingSec] = useState(0);
  const [nowTick, setNowTick] = useState(Date.now());
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (
      !projectDetail?.project?.auto_resume_at &&
      !projectDetail?.project?.claude_cooldown_until &&
      !projectDetail?.project?.codex_cooldown_until
    ) {
      return;
    }
    const t = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(t);
  }, [
    projectDetail?.project?.auto_resume_at,
    projectDetail?.project?.claude_cooldown_until,
    projectDetail?.project?.codex_cooldown_until,
  ]);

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
      const currentProjectId = selectedProjectIdRef.current;
      const currentTab = tabRef.current;
      if (p.projects.length > 0) {
        const hasValidSelection =
          Boolean(currentProjectId) && p.projects.some((proj) => proj.id === currentProjectId);
        if (!hasValidSelection) {
          const fallbackId = p.projects[0].id as string;
          setSelectedProjectId(fallbackId);
          selectedProjectIdRef.current = fallbackId;
          if (currentTab !== 'new') {
            syncBrowserUrl(fallbackId, currentTab, 'replace');
          }
        } else if (currentTab !== 'new') {
          syncBrowserUrl(currentProjectId, currentTab, 'replace');
        }
      } else if (currentProjectId) {
        setSelectedProjectId(null);
        selectedProjectIdRef.current = null;
        if (currentTab !== 'new' && currentTab !== 'approvals' && currentTab !== 'notifications') {
          navigate(null, 'new', 'replace');
        }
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
      apiFetch<ProjectAnalytics>(`/projects/${id}/analytics`)
        .then((an) => setAnalytics(an))
        .catch(() => {});
      // Load persisted SQLite agent conversation & execution logs
      try {
        const execData = await apiFetch<{ executions: any[]; reviews: any[] }>(
          `/projects/${id}/executions`,
        );
        setDbLogs(execData);
      } catch {
        // Fallback if backend hasn't restarted yet: aggregate from existing /tasks/:id endpoint
        const tasks = (detail.tasks || []) as any[];
        const taskDetails = await Promise.all(
          tasks.slice(0, 20).map((t) =>
            apiFetch<any>(`/tasks/${t.id}`).catch(() => ({ executions: [], reviews: [] })),
          ),
        );
        const executions: any[] = [];
        const reviews: any[] = [];
        taskDetails.forEach((td, idx) => {
          const t = tasks[idx];
          for (const ex of td.executions || []) {
            executions.push({ ...ex, task_key: t.task_key, task_title: t.title });
          }
          for (const rv of td.reviews || []) {
            reviews.push({ ...rv, task_key: t.task_key, task_title: t.title });
          }
        });
        executions.sort((a, b) => String(b.started_at).localeCompare(String(a.started_at)));
        reviews.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
        setDbLogs({ executions, reviews });
      }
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
        const execId = (evt.executionId as string) || 'default';
        const execKey = `${execId}:${agent}`;
        const combined = (streamLineBufRef.current[execKey] || '') + (payload.chunk || '');
        const lines = combined.split('\n');
        streamLineBufRef.current[execKey] = lines.pop() ?? '';

        setLiveLogs((prev) => [...prev.slice(-150), `[${agent}] ${payload.chunk || ''}`]);
        const taskKey = evt.taskId ? taskKeyByIdRef.current[String(evt.taskId)] : undefined;
        const incoming: ActivityItem[] = [];
        for (const line of lines) {
          for (const parsedItem of parseAgentLine(agent, line, ts, execId)) {
            incoming.push({ ...parsedItem, executionId: execId, ...(taskKey ? { taskKey } : {}) });
          }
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
        claudeDocsModel: p.claude_docs_model || 'sonnet',
        codexModel: p.codex_model || '',
        claudeEffort: p.claude_effort || 'medium',
        claudeDocsEffort: p.claude_docs_effort || 'low',
        codexEffort: p.codex_effort || 'medium',
        verificationCommands: (p.verification_commands || []).join('\n'),
        maxConcurrentWorkers: p.max_concurrent_workers ?? 2,
        maxReviewAttempts: p.max_review_attempts ?? 5,
        autoCommit: p.git_policy?.autoCommit ?? true,
        autoPush: p.git_policy?.autoPush ?? true,
        autoApproveTaskGates: p.auto_approve_task_gates !== 0 && p.auto_approve_task_gates !== false,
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
      setBannerError('');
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
          <button onClick={() => navigateTab('approvals')}>
            Approvals ({pendingApprovalsCount})
          </button>
          <button onClick={() => navigateTab('notifications')}>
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
          <button className="primary" onClick={() => navigateTab('new')}>
            + Register / New Project
          </button>
          <div className="muted">Projects ({projects.length})</div>
          {projects.map((p) => (
            <div
              key={p.id}
              className={`project-item ${p.id === selectedProjectId ? 'selected' : ''}`}
              onClick={() => {
                const nextTab = tab === 'new' ? 'execution' : tab;
                navigate(p.id, nextTab);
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
            <div
              className="card"
              style={{
                borderColor: '#f85149',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 12,
              }}
            >
              <div>
                <strong>Error:</strong> {bannerError}
              </div>
              <button
                type="button"
                aria-label="Dismiss error"
                onClick={() => setBannerError('')}
                style={{ padding: '2px 8px', fontSize: 13 }}
              >
                ×
              </button>
            </div>
          )}
          {bannerSuccess && (
            <div
              className="card"
              style={{
                borderColor: '#3fb950',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 12,
              }}
            >
              <div>{bannerSuccess}</div>
              <button
                type="button"
                aria-label="Dismiss notice"
                onClick={() => setBannerSuccess('')}
                style={{ padding: '2px 8px', fontSize: 13 }}
              >
                ×
              </button>
            </div>
          )}

          <div className="tabs">
            <button
              className={tab === 'roadmap' ? 'active' : ''}
              onClick={() => navigateTab('roadmap')}
              disabled={!projectDetail}
            >
              Roadmap & Milestones ({projectDetail?.milestones?.length ?? 0})
            </button>
            <button
              className={tab === 'execution' ? 'active' : ''}
              onClick={() => navigateTab('execution')}
            >
              Active Execution
            </button>
            <button
              className={tab === 'analytics' ? 'active' : ''}
              onClick={() => navigateTab('analytics')}
              disabled={!projectDetail}
            >
              Analytics &amp; Cost
            </button>
            <button
              className={tab === 'logs' ? 'active' : ''}
              onClick={() => navigateTab('logs')}
              disabled={!projectDetail}
            >
              Agent Logs ({dbLogs.executions.length})
            </button>
            <button
              className={tab === 'refinement' ? 'active' : ''}
              onClick={() => navigateTab('refinement')}
              disabled={!projectDetail}
            >
              Refinement Studio (No-Code)
            </button>
            <button
              className={tab === 'settings' ? 'active' : ''}
              onClick={() => navigateTab('settings')}
              disabled={!projectDetail}
            >
              Project Settings
            </button>
            <button
              className={tab === 'approvals' ? 'active' : ''}
              onClick={() => navigateTab('approvals')}
            >
              Human Approvals ({pendingApprovalsCount})
            </button>
            <button
              className={tab === 'notifications' ? 'active' : ''}
              onClick={() => navigateTab('notifications')}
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
                    placeholder="/path/to/your/project-repo"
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
                    navigate(res.project.id, 'refinement');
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
                            navigateTab('execution');
                          })
                        }
                      >
                        {busy ? `Planning (${thinkingSec}s)...` : 'Do It All (Auto)'}
                      </button>
                    )}
                  </div>
                </div>
                {(() => {
                  const p = projectDetail.project;
                  const activeTimers: Array<{ label: string; until: string; note: string }> = [];
                  if (p.claude_cooldown_until && Date.parse(p.claude_cooldown_until) > nowTick) {
                    activeTimers.push({
                      label: 'Claude 5-Hour Cooldown (Codex keeps working!)',
                      until: p.claude_cooldown_until,
                      note: 'Reviews & docs auto-resume when timer finishes; Codex continues implementing tasks.',
                    });
                  }
                  if (p.codex_cooldown_until && Date.parse(p.codex_cooldown_until) > nowTick) {
                    activeTimers.push({
                      label: 'Codex Cooldown (Claude keeps working!)',
                      until: p.codex_cooldown_until,
                      note: 'Implementation auto-resumes when timer finishes; Claude continues reviewing tasks.',
                    });
                  }
                  if (p.status === 'PAUSED' && p.auto_resume_at) {
                    activeTimers.push({
                      label: 'Project Auto-Resume Scheduled',
                      until: p.auto_resume_at,
                      note: p.pause_reason || 'Quota limit reached — no manual approval needed.',
                    });
                  }
                  if (activeTimers.length === 0) return null;
                  return activeTimers.map((tm, idx) => {
                    const targetMs = Date.parse(tm.until);
                    const remainSec = Math.max(0, Math.floor((targetMs - nowTick) / 1000));
                    const hrs = Math.floor(remainSec / 3600);
                    const mins = Math.floor((remainSec % 3600) / 60);
                    const secs = remainSec % 60;
                    const countdown =
                      hrs > 0
                        ? `${hrs}h ${mins}m ${secs}s`
                        : mins > 0
                          ? `${mins}m ${secs}s`
                          : `${secs}s`;
                    return (
                      <div
                        key={idx}
                        style={{
                          marginTop: 10,
                          padding: '10px 12px',
                          borderRadius: 6,
                          background: '#2a1f0d',
                          border: '1px solid #d29922',
                          color: '#f2cc60',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: 12,
                          flexWrap: 'wrap',
                        }}
                      >
                        <div>
                          <strong>⏳ {tm.label}:</strong> {tm.note}
                          <div style={{ fontSize: 12, opacity: 0.9, marginTop: 2 }}>
                            Exact resume time:{' '}
                            <strong>{new Date(targetMs).toLocaleTimeString()}</strong> (in{' '}
                            <strong>{countdown}</strong>) — automatic, no manual approval needed.
                          </div>
                        </div>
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
                          Resume / Clear Cooldown
                        </button>
                      </div>
                    );
                  });
                })()}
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
                                      navigateTab('execution');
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
                {(() => {
                  const p = projectDetail.project;
                  const activeTimers: Array<{ label: string; until: string; note: string }> = [];
                  if (p.claude_cooldown_until && Date.parse(p.claude_cooldown_until) > nowTick) {
                    activeTimers.push({
                      label: 'Claude 5-Hour Cooldown (Codex keeps working!)',
                      until: p.claude_cooldown_until,
                      note: 'Reviews & docs auto-resume when timer finishes; Codex continues implementing tasks.',
                    });
                  }
                  if (p.codex_cooldown_until && Date.parse(p.codex_cooldown_until) > nowTick) {
                    activeTimers.push({
                      label: 'Codex Cooldown (Claude keeps working!)',
                      until: p.codex_cooldown_until,
                      note: 'Implementation auto-resumes when timer finishes; Claude continues reviewing tasks.',
                    });
                  }
                  if (p.status === 'PAUSED' && p.auto_resume_at) {
                    activeTimers.push({
                      label: 'Project Auto-Resume Scheduled',
                      until: p.auto_resume_at,
                      note: p.pause_reason || 'Quota limit reached — no manual approval needed.',
                    });
                  }
                  if (activeTimers.length === 0) return null;
                  return activeTimers.map((tm, idx) => {
                    const targetMs = Date.parse(tm.until);
                    const remainSec = Math.max(0, Math.floor((targetMs - nowTick) / 1000));
                    const hrs = Math.floor(remainSec / 3600);
                    const mins = Math.floor((remainSec % 3600) / 60);
                    const secs = remainSec % 60;
                    const countdown =
                      hrs > 0
                        ? `${hrs}h ${mins}m ${secs}s`
                        : mins > 0
                          ? `${mins}m ${secs}s`
                          : `${secs}s`;
                    return (
                      <div
                        key={idx}
                        style={{
                          marginTop: 10,
                          padding: '10px 12px',
                          borderRadius: 6,
                          background: '#2a1f0d',
                          border: '1px solid #d29922',
                          color: '#f2cc60',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: 12,
                          flexWrap: 'wrap',
                        }}
                      >
                        <div>
                          <strong>⏳ {tm.label}:</strong> {tm.note}
                          <div style={{ fontSize: 12, opacity: 0.9, marginTop: 2 }}>
                            Exact resume time:{' '}
                            <strong>{new Date(targetMs).toLocaleTimeString()}</strong> (in{' '}
                            <strong>{countdown}</strong>) — automatic, no manual approval needed.
                          </div>
                        </div>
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
                          Resume / Clear Cooldown
                        </button>
                      </div>
                    );
                  });
                })()}
              </div>

              {(() => {
                const allTasks: any[] = projectDetail.tasks || [];
                const activeStatuses = new Set([
                  'IMPLEMENTING',
                  'VERIFYING',
                  'WAITING_FOR_REVIEW',
                  'REVIEWING',
                  'FIXING',
                  'UPDATING_DOCUMENTATION',
                  'COMMITTING',
                  'PUSHING',
                  'READY',
                  'QUEUED',
                  'AWAITING_APPROVAL',
                  'AWAITING_HUMAN',
                  'FAILED',
                ]);
                const inFlightStatuses = new Set([
                  'IMPLEMENTING',
                  'VERIFYING',
                  'WAITING_FOR_REVIEW',
                  'REVIEWING',
                  'FIXING',
                  'UPDATING_DOCUMENTATION',
                  'COMMITTING',
                  'PUSHING',
                ]);
                const activeTasks = allTasks.filter((t) => activeStatuses.has(t.status));
                const runningCount = allTasks.filter((t) => inFlightStatuses.has(t.status)).length;

                // Preserve roadmap milestone order, then append any extra milestone keys found on tasks
                const orderedMilestoneKeys: string[] = [];
                const seenMs = new Set<string>();
                for (const m of projectDetail.milestones || []) {
                  if (m.milestone_key && allTasks.some((t) => (t.milestone || 'General') === m.milestone_key)) {
                    orderedMilestoneKeys.push(m.milestone_key);
                    seenMs.add(m.milestone_key);
                  }
                }
                for (const t of allTasks) {
                  const key = t.milestone || 'General';
                  if (!seenMs.has(key)) {
                    orderedMilestoneKeys.push(key);
                    seenMs.add(key);
                  }
                }

                const effectiveTab =
                  execMilestoneTab === 'ACTIVE' ||
                  execMilestoneTab === 'ALL' ||
                  orderedMilestoneKeys.includes(execMilestoneTab)
                    ? execMilestoneTab
                    : 'ACTIVE';

                const filteredTasks =
                  effectiveTab === 'ACTIVE'
                    ? activeTasks
                    : effectiveTab === 'ALL'
                      ? allTasks
                      : allTasks.filter((t) => (t.milestone || 'General') === effectiveTab);

                return (
                  <>
                    <div className="card">
                      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
                        <h4 style={{ margin: 0 }}>
                          Tasks ({filteredTasks.length}
                          {effectiveTab !== 'ALL' ? ` of ${allTasks.length}` : ''})
                        </h4>
                        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                          <button
                            className={effectiveTab === 'ACTIVE' ? 'primary' : ''}
                            onClick={() => setExecMilestoneTab('ACTIVE')}
                          >
                            {runningCount > 0 && <span className="spinner" />}
                            Active ({activeTasks.length})
                          </button>
                          {orderedMilestoneKeys.map((mKey) => {
                            const mTasks = allTasks.filter((t) => (t.milestone || 'General') === mKey);
                            const mDone = mTasks.filter((t) => t.status === 'COMPLETED').length;
                            const mAllDone = mTasks.length > 0 && mDone === mTasks.length;
                            const mRunning = mTasks.some((t) => inFlightStatuses.has(t.status));
                            return (
                              <button
                                key={mKey}
                                className={effectiveTab === mKey ? 'primary' : ''}
                                onClick={() => setExecMilestoneTab(mKey)}
                              >
                                {mRunning && <span className="spinner" />}
                                {mKey} ({mDone}/{mTasks.length}
                                {mAllDone ? ' ✓' : ''})
                              </button>
                            );
                          })}
                          <button
                            className={effectiveTab === 'ALL' ? 'primary' : ''}
                            onClick={() => setExecMilestoneTab('ALL')}
                          >
                            All ({allTasks.length})
                          </button>
                        </div>
                      </div>

                      {filteredTasks.length === 0 ? (
                        <p className="muted" style={{ margin: '8px 0' }}>
                          {effectiveTab === 'ACTIVE'
                            ? 'No active tasks right now. Select a milestone tab above to inspect completed tasks.'
                            : `No tasks in ${effectiveTab}.`}
                        </p>
                      ) : (
                        <table>
                          <thead>
                            <tr>
                              <th>ID</th>
                              <th>Title</th>
                              <th>Status</th>
                              <th>Model / Effort</th>
                              <th>Deps</th>
                              <th>Reviews</th>
                              <th>Worktree / Branch</th>
                              <th>Commit</th>
                            </tr>
                          </thead>
                          <tbody>
                            {filteredTasks.map((t: any) => {
                              const cModel = t.codex_model || projectDetail.project.codex_model || 'codex';
                              const cEffort = t.codex_effort || projectDetail.project.codex_effort || 'medium';
                              const rModel = t.review_model || projectDetail.project.claude_model || 'claude';
                              const rEffort = t.review_effort || projectDetail.project.claude_effort || 'medium';
                              return (
                                <tr
                                  key={t.id}
                                  style={{ cursor: 'pointer' }}
                                  onClick={() => setSelectedTaskId(t.id)}
                                >
                                  <td><strong>{t.task_key}</strong></td>
                                  <td>{t.title}</td>
                                  <td>
                                    <span className={statusBadgeClass(t.status)}>
                                      {t.awaiting_claude_cooldown ? 'WAITING REVIEW' : t.status}
                                    </span>
                                  </td>
                                  <td style={{ whiteSpace: 'nowrap' }}>
                                    <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                                      <span className="badge info" style={{ fontSize: 10 }}>
                                        {cModel} ({cEffort})
                                      </span>
                                      <span className="badge purple" style={{ fontSize: 10 }}>
                                        {rModel} ({rEffort})
                                      </span>
                                    </div>
                                  </td>
                                  <td className="muted">{(t.dependencies || []).join(', ') || '—'}</td>
                                  <td>{t.review_attempts}/{t.max_review_attempts || projectDetail.project.max_review_attempts}</td>
                                  <td className="muted">{t.branch_name || '—'}</td>
                                  <td className="muted">{t.commit_hash ? t.commit_hash.slice(0, 8) : '—'}</td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      )}
                    </div>

                    {filteredTasks.length > 0 && (
                      <div className="card">
                        <h4>
                          Task Dependency Graph{' '}
                          <span className="muted" style={{ fontWeight: 400, fontSize: 12 }}>
                            ({effectiveTab === 'ACTIVE' ? 'Active Tasks' : effectiveTab === 'ALL' ? 'All Milestones' : effectiveTab})
                          </span>
                        </h4>
                        <div className="row" style={{ alignItems: 'stretch' }}>
                          {filteredTasks.map((t: any) => (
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
                  </>
                );
              })()}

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

          {tab === 'analytics' && projectDetail && (
            <AnalyticsPanel
              projectName={projectDetail.project.name}
              analytics={analytics}
              onRefresh={() => {
                if (selectedProjectId) void refreshProject(selectedProjectId);
              }}
            />
          )}

          {tab === 'logs' && projectDetail && (
            <div className="card">
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
                <div>
                  <h3 style={{ margin: 0 }}>
                    Persisted Agent Prompts & Conversations — {projectDetail.project.name}
                  </h3>
                  <div className="muted">
                    Stored permanently in SQLite (survives browser refresh &amp; system restarts).
                  </div>
                </div>
                <div className="row" style={{ gap: 6 }}>
                  <button
                    className={logFilter === 'all' ? 'primary' : ''}
                    onClick={() => setLogFilter('all')}
                  >
                    All ({dbLogs.executions.length})
                  </button>
                  <button
                    className={logFilter === 'claude' ? 'primary' : ''}
                    onClick={() => setLogFilter('claude')}
                  >
                    Claude
                  </button>
                  <button
                    className={logFilter === 'codex' ? 'primary' : ''}
                    onClick={() => setLogFilter('codex')}
                  >
                    Codex
                  </button>
                  <button
                    className={logFilter === 'reviews' ? 'primary' : ''}
                    onClick={() => setLogFilter('reviews')}
                  >
                    Reviews &amp; Fixes ({dbLogs.reviews.length})
                  </button>
                </div>
              </div>

              {logFilter === 'reviews' ? (
                dbLogs.reviews.length === 0 ? (
                  <p className="muted">No code reviews recorded yet.</p>
                ) : (
                  dbLogs.reviews.map((r: any) => (
                    <div key={r.id} className="card" style={{ background: '#0d1117' }}>
                      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
                        <div>
                          <strong>{r.task_key}</strong> — Review Attempt #{r.attempt_number}{' '}
                          <span className={statusBadgeClass(r.decision)}>{r.decision}</span>
                        </div>
                        <span className="muted">{new Date(r.created_at).toLocaleString()}</span>
                      </div>
                      <p dir="auto" style={{ margin: '4px 0 8px' }}>{r.summary}</p>
                      {r.issues?.length > 0 && (
                        <ul>
                          {r.issues.map((iss: any, i: number) => (
                            <li key={i}>
                              <strong>[{iss.severity}]</strong> {iss.file}: {iss.description}
                            </li>
                          ))}
                        </ul>
                      )}
                      {r.fix_prompt && (
                        <details open>
                          <summary>Corrective Prompt Sent from Claude → Codex</summary>
                          <pre dir="auto">{r.fix_prompt}</pre>
                        </details>
                      )}
                    </div>
                  ))
                )
              ) : (
                dbLogs.executions
                  .filter((ex) => logFilter === 'all' || ex.agent_type === logFilter)
                  .map((ex: any) => {
                    const sec = ex.duration_ms ? `${Math.round(ex.duration_ms / 1000)}s` : 'running';
                    return (
                      <div key={ex.id} className="card" style={{ background: '#0d1117' }}>
                        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
                          <div>
                            <span
                              className={`badge ${ex.agent_type === 'claude' ? 'purple' : 'info'}`}
                              style={{ marginRight: 6 }}
                            >
                              {ex.agent_type.toUpperCase()}
                            </span>
                            <strong>{ex.phase}</strong>
                            {ex.task_key && (
                              <span className="muted" style={{ marginLeft: 8 }}>
                                [{ex.task_key}: {ex.task_title}]
                              </span>
                            )}
                            <span
                              className={statusBadgeClass(
                                ex.status === 'succeeded'
                                  ? 'COMPLETED'
                                  : ex.status === 'running'
                                    ? 'IMPLEMENTING'
                                    : 'FAILED',
                              )}
                              style={{ marginLeft: 8 }}
                            >
                              {ex.status} ({sec})
                            </span>
                          </div>
                          <span className="muted">{new Date(ex.started_at).toLocaleString()}</span>
                        </div>

                        <div className="row" style={{ marginTop: 6, gap: 8 }}>
                          <button
                            onClick={async () => {
                              if (loadedExecLogs[ex.id]) return;
                              const res = await apiFetch<{ log: any }>(`/executions/${ex.id}/log`);
                              setLoadedExecLogs((prev) => ({ ...prev, [ex.id]: res.log }));
                            }}
                          >
                            {loadedExecLogs[ex.id] ? 'Full Log Loaded ✓' : 'Load Full Prompt & Output (JSON)'}
                          </button>
                          {ex.log_file_path && (
                            <span className="muted" style={{ fontSize: 11 }}>
                              Stored in JSON file
                            </span>
                          )}
                        </div>

                        {loadedExecLogs[ex.id] ? (
                          <div style={{ marginTop: 8 }}>
                            <details open>
                              <summary>Full Prompt Sent to {ex.agent_type.toUpperCase()}</summary>
                              <pre dir="auto">{loadedExecLogs[ex.id].prompt}</pre>
                            </details>
                            {loadedExecLogs[ex.id].parsedOutput && (
                              <details style={{ marginTop: 6 }}>
                                <summary>Structured Output</summary>
                                <pre dir="auto">
                                  {JSON.stringify(loadedExecLogs[ex.id].parsedOutput, null, 2)}
                                </pre>
                              </details>
                            )}
                            {(loadedExecLogs[ex.id].rawStdout || loadedExecLogs[ex.id].rawStderr) && (
                              <details style={{ marginTop: 6 }}>
                                <summary>Raw Output / Stderr</summary>
                                {loadedExecLogs[ex.id].rawStdout && (
                                  <pre dir="auto">
                                    {String(loadedExecLogs[ex.id].rawStdout).slice(-12000)}
                                  </pre>
                                )}
                                {loadedExecLogs[ex.id].rawStderr && (
                                  <pre dir="auto">
                                    {String(loadedExecLogs[ex.id].rawStderr).slice(-4000)}
                                  </pre>
                                )}
                              </details>
                            )}
                          </div>
                        ) : (
                          ex.prompt_preview && (
                            <pre dir="auto" style={{ marginTop: 6, maxHeight: 110, fontSize: 11 }}>
                              {ex.prompt_preview}
                            </pre>
                          )
                        )}

                        {ex.error_message && (
                          <div style={{ color: '#f85149', fontSize: 12, marginTop: 6 }}>
                            Error: {ex.error_message}
                          </div>
                        )}
                      </div>
                    );
                  })
              )}
            </div>
          )}

          {tab === 'refinement' && projectDetail && (
            <div className="card">
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
                <div>
                  <h3 style={{ margin: 0 }}>
                    Refinement Studio — {projectDetail.project.name}
                  </h3>
                  <div className="muted">
                    Pure Q&amp;A, Multi-Agent Council debates, architecture design, and documentation updates. Never writes feature code.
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
                  onRoadmapSynced={() => {
                    if (selectedProjectId) void refreshProject(selectedProjectId);
                    navigateTab('roadmap');
                  }}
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
                  Allow Claude to create/update documentation files (<code>docs/</code>, <code>CLAUDE.md</code>, <code>README.md</code>)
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
                      navigateTab('execution');
                    })
                  }
                >
                  Generate Structured Plan
                </button>
              </div>
                </>
              )}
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
                  <label>Claude Model (Architect / Plan / Review)</label>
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
                </div>
                <div className="field">
                  <label>Claude Docs Model (Documentation Updates — Sonnet recommended)</label>
                  <select
                    value={
                      modelOptions.claude.some((m) => m.id === editProj.claudeDocsModel)
                        ? editProj.claudeDocsModel
                        : 'sonnet'
                    }
                    onChange={(e) => setEditProj({ ...editProj, claudeDocsModel: e.target.value })}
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
                  <label>Claude Thinking / Effort Level</label>
                  <select
                    value={editProj.claudeEffort}
                    onChange={(e) => setEditProj({ ...editProj, claudeEffort: e.target.value })}
                  >
                    <option value="low">Low (fast, fewer tokens)</option>
                    <option value="medium">Medium (balanced)</option>
                    <option value="high">High (deep reasoning)</option>
                  </select>
                </div>
                <div className="field">
                  <label>Claude Docs Thinking / Effort Level</label>
                  <select
                    value={editProj.claudeDocsEffort}
                    onChange={(e) => setEditProj({ ...editProj, claudeDocsEffort: e.target.value })}
                  >
                    <option value="low">Low (recommended for docs)</option>
                    <option value="medium">Medium</option>
                    <option value="high">High</option>
                  </select>
                </div>
                <div className="field">
                  <label>Codex Thinking / Reasoning Effort Level</label>
                  <select
                    value={editProj.codexEffort}
                    onChange={(e) => setEditProj({ ...editProj, codexEffort: e.target.value })}
                  >
                    <option value="low">Low (fast)</option>
                    <option value="medium">Medium (balanced)</option>
                    <option value="high">High (complex tasks)</option>
                  </select>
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
                <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <input
                    type="checkbox"
                    style={{ width: 'auto' }}
                    checked={editProj.autoApproveTaskGates}
                    onChange={(e) =>
                      setEditProj({ ...editProj, autoApproveTaskGates: e.target.checked })
                    }
                  />
                  Skip Pre-Task Approval Gates (Full Autonomous)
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
                        claudeDocsModel: editProj.claudeDocsModel || 'sonnet',
                        codexModel: safeCodex || null,
                        claudeEffort: editProj.claudeEffort,
                        claudeDocsEffort: editProj.claudeDocsEffort,
                        codexEffort: editProj.codexEffort,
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
                        autoApproveTaskGates: editProj.autoApproveTaskGates,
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
        taskKeyById={taskKeyByIdRef.current}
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
