import { useEffect, useRef, useState } from 'react';
import { connectLiveSocket, getToken, setToken } from './api/client';
import { getProjectAnalytics } from './features/analytics/api/analyticsApi';
import type { ProjectAnalytics } from './features/analytics/components/AnalyticsPanel';
import { listApprovals } from './features/approvals/api/approvalsApi';
import { getTaskDetail } from './features/execution/api/executionApi';
import { TaskDetailModal } from './features/execution/components/TaskDetailModal';
import { getProjectExecutions } from './features/logs/api/logsApi';
import { listNotifications } from './features/notifications/api/notificationsApi';
import { getProjectDetail, listProjects } from './features/projects/api/projectsApi';
import { ProjectSidebar } from './features/projects/components/ProjectSidebar';
import {
  DEFAULT_MODEL_OPTIONS,
  discoverLocalRepos,
  getAgentsHealth,
  getAvailableModels,
  type ModelOptions,
} from './features/system/api/systemApi';
import { DashboardTabs } from './features/system/components/DashboardTabs';
import {
  type ActivityItem,
  LiveActivityPanel,
  mergeActivityItems,
  parseAgentLine,
} from './features/system/components/LiveActivityPanel';
import { StatusBanners } from './features/system/components/StatusBanners';
import { TopBar } from './features/system/components/TopBar';
import {
  AnalyticsPage,
  ApprovalsPage,
  ExecutionPage,
  LoginPage,
  LogsPage,
  NewProjectPage,
  NotificationsPage,
  RefinementPage,
  RoadmapPage,
  SettingsPage,
} from './pages';
import {
  type DashboardTab,
  parseRoute,
  syncBrowserUrl,
  TAB_TITLES,
} from './utils/router';

export function App() {
  const [authed, setAuthed] = useState(Boolean(getToken()));

  const [agentsHealth, setAgentsHealth] = useState<any>(null);
  const [discoveredRepos, setDiscoveredRepos] = useState<any[]>([]);
  const [modelOptions, setModelOptions] = useState<ModelOptions>(DEFAULT_MODEL_OPTIONS);

  const initialRoute = useRef(parseRoute(window.location.pathname)).current;
  const [projects, setProjects] = useState<any[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(initialRoute.projectId);
  const [projectDetail, setProjectDetail] = useState<any>(null);
  const [notifications, setNotifications] = useState<any[]>([]);
  const [approvals, setApprovals] = useState<any[]>([]);
  const [tab, setTab] = useState<DashboardTab>(initialRoute.tab);
  const selectedProjectIdRef = useRef<string | null>(selectedProjectId);
  const tabRef = useRef<DashboardTab>(tab);

  const [analytics, setAnalytics] = useState<ProjectAnalytics | null>(null);
  const [dbLogs, setDbLogs] = useState<{ executions: any[]; reviews: any[] }>({
    executions: [],
    reviews: [],
  });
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

  const [busy, setBusy] = useState(false);
  const [execMilestoneTab, setExecMilestoneTab] = useState<string>('ACTIVE');
  const [bannerError, setBannerError] = useState('');
  const [bannerSuccess, setBannerSuccess] = useState('');
  const [thinkingSec, setThinkingSec] = useState(0);
  const [nowTick, setNowTick] = useState(Date.now());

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

  async function refreshAll() {
    try {
      const [h, p, a, n, d, m] = await Promise.all([
        getAgentsHealth(),
        listProjects(),
        listApprovals(),
        listNotifications(),
        discoverLocalRepos(),
        getAvailableModels(),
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
      const detail = await getProjectDetail(id);
      setProjectDetail(detail);
      getProjectAnalytics(id)
        .then((an) => setAnalytics(an))
        .catch(() => {});
      try {
        const execData = await getProjectExecutions(id);
        setDbLogs(execData);
      } catch {
        const tasks = (detail.tasks || []) as any[];
        const taskDetails = await Promise.all(
          tasks.slice(0, 20).map((t) =>
            getTaskDetail(t.id).catch(() => ({ executions: [], reviews: [] })),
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
      <LoginPage
        onSuccess={() => {
          setBannerError('');
          setAuthed(true);
        }}
      />
    );
  }

  const pendingApprovalsCount = approvals.filter((a) => a.status === 'pending').length;
  const unreadNotifsCount = notifications.filter((n) => !n.read_at).length;

  return (
    <div>
      <TopBar
        agentsHealth={agentsHealth}
        pendingApprovalsCount={pendingApprovalsCount}
        unreadNotifsCount={unreadNotifsCount}
        onToggleActivity={() => setActivityOpen((v) => !v)}
        onOpenApprovals={() => navigateTab('approvals')}
        onOpenNotifications={() => navigateTab('notifications')}
        onSignOut={() => {
          setToken(null);
          setAuthed(false);
        }}
      />

      <div className="layout">
        <ProjectSidebar
          projects={projects}
          selectedProjectId={selectedProjectId}
          onNewProject={() => navigateTab('new')}
          onSelectProject={(projectId) => {
            const nextTab = tab === 'new' ? 'execution' : tab;
            navigate(projectId, nextTab);
          }}
        />

        <main className="main">
          <StatusBanners
            error={bannerError}
            success={bannerSuccess}
            onDismissError={() => setBannerError('')}
            onDismissSuccess={() => setBannerSuccess('')}
          />

          <DashboardTabs
            tab={tab}
            hasProject={Boolean(projectDetail)}
            milestonesCount={projectDetail?.milestones?.length ?? 0}
            executionsCount={dbLogs.executions.length}
            pendingApprovalsCount={pendingApprovalsCount}
            unreadNotifsCount={unreadNotifsCount}
            onSelectTab={(nextTab) => navigateTab(nextTab)}
          />

          {tab === 'new' && (
            <NewProjectPage
              discoveredRepos={discoveredRepos}
              modelOptions={modelOptions}
              busy={busy}
              runAction={runAction}
              onCreated={(projectId) => navigate(projectId, 'refinement')}
            />
          )}

          {tab === 'roadmap' && projectDetail && (
            <RoadmapPage
              projectDetail={projectDetail}
              busy={busy}
              thinkingSec={thinkingSec}
              nowTick={nowTick}
              runAction={runAction}
              setBannerSuccess={setBannerSuccess}
              onGoToExecution={() => navigateTab('execution')}
            />
          )}

          {tab === 'execution' && projectDetail && (
            <ExecutionPage
              projectDetail={projectDetail}
              busy={busy}
              nowTick={nowTick}
              execMilestoneTab={execMilestoneTab}
              setExecMilestoneTab={setExecMilestoneTab}
              liveLogs={liveLogs}
              onClearLiveLogs={() => setLiveLogs([])}
              onSelectTask={(taskId) => setSelectedTaskId(taskId)}
              runAction={runAction}
            />
          )}

          {tab === 'analytics' && projectDetail && (
            <AnalyticsPage
              projectName={projectDetail.project.name}
              analytics={analytics}
              onRefresh={() => {
                if (selectedProjectId) void refreshProject(selectedProjectId);
              }}
            />
          )}

          {tab === 'logs' && projectDetail && (
            <LogsPage
              key={selectedProjectId || 'none'}
              projectName={projectDetail.project.name}
              dbLogs={dbLogs}
            />
          )}

          {tab === 'refinement' && projectDetail && (
            <RefinementPage
              key={selectedProjectId || 'none'}
              projectDetail={projectDetail}
              busy={busy}
              thinkingSec={thinkingSec}
              runAction={runAction}
              onRoadmapSynced={() => {
                if (selectedProjectId) void refreshProject(selectedProjectId);
                navigateTab('roadmap');
              }}
              onPlanGenerated={() => navigateTab('execution')}
            />
          )}

          {tab === 'settings' && projectDetail && (
            <SettingsPage
              project={projectDetail.project}
              modelOptions={modelOptions}
              busy={busy}
              runAction={runAction}
              setBannerSuccess={setBannerSuccess}
            />
          )}

          {tab === 'approvals' && (
            <ApprovalsPage approvals={approvals} busy={busy} runAction={runAction} />
          )}

          {tab === 'notifications' && (
            <NotificationsPage notifications={notifications} runAction={runAction} />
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
