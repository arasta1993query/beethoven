import { useCallback, useEffect, useState } from 'react';
import { connectLiveSocket } from '../../../api/client';
import { getProjectAnalytics } from '../../analytics/api/analyticsApi';
import type { ProjectAnalytics } from '../../analytics/components/AnalyticsPanel';
import { listApprovals } from '../../approvals/api/approvalsApi';
import { getTaskDetail } from '../../execution/api/executionApi';
import { getProjectExecutions } from '../../logs/api/logsApi';
import { listNotifications } from '../../notifications/api/notificationsApi';
import {
  DEFAULT_MODEL_OPTIONS,
  discoverLocalRepos,
  getAgentsHealth,
  getAvailableModels,
  type ModelOptions,
} from '../../system/api/systemApi';
import { getProjectDetail, listProjects } from '../api/projectsApi';

export interface UseOrchestratorDataOptions {
  authed: boolean;
  selectedProjectId: string | null;
  onUnauthorized: () => void;
  onProjectsLoaded: (projects: Array<{ id: string }>) => void;
  onLiveEvent: (evt: Record<string, unknown>, onStateEvent: () => void) => void;
}

export function useOrchestratorData({
  authed,
  selectedProjectId,
  onUnauthorized,
  onProjectsLoaded,
  onLiveEvent,
}: UseOrchestratorDataOptions) {
  const [agentsHealth, setAgentsHealth] = useState<any>(null);
  const [discoveredRepos, setDiscoveredRepos] = useState<any[]>([]);
  const [modelOptions, setModelOptions] = useState<ModelOptions>(DEFAULT_MODEL_OPTIONS);
  const [projects, setProjects] = useState<any[]>([]);
  const [projectDetail, setProjectDetail] = useState<any>(null);
  const [notifications, setNotifications] = useState<any[]>([]);
  const [approvals, setApprovals] = useState<any[]>([]);
  const [analytics, setAnalytics] = useState<ProjectAnalytics | null>(null);
  const [dbLogs, setDbLogs] = useState<{ executions: any[]; reviews: any[] }>({
    executions: [],
    reviews: [],
  });

  const [busy, setBusy] = useState(false);
  const [bannerError, setBannerError] = useState('');
  const [bannerSuccess, setBannerSuccess] = useState('');
  const [thinkingSec, setThinkingSec] = useState(0);
  const [nowTick, setNowTick] = useState(Date.now());

  const refreshAll = useCallback(async () => {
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
      onProjectsLoaded(p.projects);
    } catch (err) {
      if (err instanceof Error && err.message === 'Unauthorized') {
        onUnauthorized();
      }
    }
  }, [onProjectsLoaded, onUnauthorized]);

  const refreshProject = useCallback(async (id: string) => {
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
  }, []);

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
    if (!authed) return;
    void refreshAll();
    const timer = setInterval(() => {
      void refreshAll();
      if (selectedProjectId) void refreshProject(selectedProjectId);
    }, 5000);

    const ws = connectLiveSocket((evt) => {
      onLiveEvent(evt, () => {
        void refreshAll();
        if (selectedProjectId) void refreshProject(selectedProjectId);
      });
    });

    return () => {
      clearInterval(timer);
      ws?.close();
    };
  }, [authed, selectedProjectId, refreshAll, refreshProject, onLiveEvent]);

  useEffect(() => {
    if (authed && selectedProjectId) {
      void refreshProject(selectedProjectId);
    }
  }, [authed, selectedProjectId, refreshProject]);

  const runAction = useCallback(
    async (fn: () => Promise<void>) => {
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
    },
    [refreshAll, refreshProject, selectedProjectId],
  );

  const resetProjectAnalytics = useCallback(() => {
    setAnalytics(null);
  }, []);

  return {
    agentsHealth,
    discoveredRepos,
    modelOptions,
    projects,
    projectDetail,
    notifications,
    approvals,
    analytics,
    dbLogs,
    busy,
    thinkingSec,
    nowTick,
    bannerError,
    setBannerError,
    bannerSuccess,
    setBannerSuccess,
    refreshProject,
    runAction,
    resetProjectAnalytics,
  };
}
