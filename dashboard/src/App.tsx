import { useCallback, useEffect, useRef, useState } from 'react';
import { getToken, setToken } from './api/client';
import { TaskDetailModal } from './features/execution/components/TaskDetailModal';
import { ProjectSidebar } from './features/projects/components/ProjectSidebar';
import { useOrchestratorData } from './features/projects/hooks/useOrchestratorData';
import { DashboardTabs } from './features/system/components/DashboardTabs';
import { LiveActivityPanel } from './features/system/components/LiveActivityPanel';
import { StatusBanners } from './features/system/components/StatusBanners';
import { TopBar } from './features/system/components/TopBar';
import { useDashboardRouter } from './features/system/hooks/useDashboardRouter';
import { useLiveActivityStream } from './features/system/hooks/useLiveActivityStream';
import {
  AnalyticsPage,
  ApprovalsPage,
  ExecutionPage,
  GlobalSettingsPage,
  HumanTaskChatPage,
  LoginPage,
  LogsPage,
  NewProjectPage,
  NotificationsPage,
  RefinementPage,
  RoadmapPage,
  SettingsPage,
  TelegramPage,
} from './pages';

export function App() {
  const [authed, setAuthed] = useState(Boolean(getToken()));
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [execMilestoneTab, setExecMilestoneTab] = useState<string>('ACTIVE');
  const resetAnalyticsRef = useRef<() => void>(() => {});

  const router = useDashboardRouter({
    onProjectChange: () => {
      setSelectedTaskId(null);
      setExecMilestoneTab('ACTIVE');
      resetAnalyticsRef.current();
    },
  });

  const live = useLiveActivityStream();

  const handleUnauthorized = useCallback(() => setAuthed(false), []);

  const data = useOrchestratorData({
    authed,
    selectedProjectId: router.selectedProjectId,
    onUnauthorized: handleUnauthorized,
    onProjectsLoaded: router.reconcileProjects,
    onLiveEvent: live.handleLiveEvent,
  });

  resetAnalyticsRef.current = data.resetProjectAnalytics;

  useEffect(() => {
    live.syncTaskKeys(data.projectDetail?.tasks);
  }, [data.projectDetail?.tasks, live.syncTaskKeys]);

  useEffect(() => {
    const projectName =
      data.projectDetail?.project?.id === router.selectedProjectId
        ? data.projectDetail?.project?.name
        : data.projects.find((p) => p.id === router.selectedProjectId)?.name;
    router.syncDocumentTitle(projectName);
  }, [
    data.projectDetail?.project?.id,
    data.projectDetail?.project?.name,
    data.projects,
    router.selectedProjectId,
    router.syncDocumentTitle,
  ]);

  if (!authed) {
    return (
      <LoginPage
        onSuccess={() => {
          data.setBannerError('');
          setAuthed(true);
        }}
      />
    );
  }

  const pendingApprovalsCount = data.approvals.filter((a) => a.status === 'pending').length;
  const unreadNotifsCount = data.notifications.filter((n) => !n.read_at).length;

  return (
    <div>
      <TopBar
        agentsHealth={data.agentsHealth}
        pendingApprovalsCount={pendingApprovalsCount}
        unreadNotifsCount={unreadNotifsCount}
        isTelegramActive={router.tab === 'telegram'}
        isGlobalSettingsActive={router.tab === 'system-settings'}
        onToggleActivity={() => live.setActivityOpen((v) => !v)}
        onOpenGlobalSettings={() => router.navigateTab('system-settings')}
        onOpenTelegram={() => router.navigateTab('telegram')}
        onOpenApprovals={() => router.navigateTab('approvals')}
        onOpenNotifications={() => router.navigateTab('notifications')}
        onSignOut={() => {
          setToken(null);
          setAuthed(false);
        }}
      />

      <div className="layout">
        <ProjectSidebar
          projects={data.projects}
          selectedProjectId={router.selectedProjectId}
          onNewProject={() => router.navigateTab('new')}
          onSelectProject={(projectId) => {
            const nextTab =
              router.tab === 'new' ||
              router.tab === 'telegram' ||
              router.tab === 'system-settings'
                ? 'execution'
                : router.tab;
            router.navigate(projectId, nextTab);
          }}
        />

        <main className="main">
          <StatusBanners
            error={data.bannerError}
            success={data.bannerSuccess}
            onDismissError={() => data.setBannerError('')}
            onDismissSuccess={() => data.setBannerSuccess('')}
          />

          {router.tab !== 'approval-chat' && (
            <DashboardTabs
              tab={router.tab}
              hasProject={Boolean(data.projectDetail)}
              milestonesCount={data.projectDetail?.milestones?.length ?? 0}
              executionsCount={data.dbLogs.executions.length}
              pendingApprovalsCount={pendingApprovalsCount}
              unreadNotifsCount={unreadNotifsCount}
              onSelectTab={(nextTab) => router.navigateTab(nextTab)}
            />
          )}

          {router.tab === 'new' && (
            <NewProjectPage
              discoveredRepos={data.discoveredRepos}
              modelOptions={data.modelOptions}
              busy={data.busy}
              runAction={data.runAction}
              onCreated={(projectId) => router.navigate(projectId, 'refinement')}
            />
          )}

          {router.tab === 'roadmap' && data.projectDetail && (
            <RoadmapPage
              projectDetail={data.projectDetail}
              busy={data.busy}
              thinkingSec={data.thinkingSec}
              nowTick={data.nowTick}
              runAction={data.runAction}
              setBannerSuccess={data.setBannerSuccess}
              onGoToExecution={() => router.navigateTab('execution')}
            />
          )}

          {router.tab === 'execution' && data.projectDetail && (
            <ExecutionPage
              projectDetail={data.projectDetail}
              busy={data.busy}
              nowTick={data.nowTick}
              execMilestoneTab={execMilestoneTab}
              setExecMilestoneTab={setExecMilestoneTab}
              liveLogs={live.liveLogs}
              onClearLiveLogs={live.clearLiveLogs}
              onSelectTask={(taskId) => setSelectedTaskId(taskId)}
              runAction={data.runAction}
            />
          )}

          {router.tab === 'analytics' && data.projectDetail && (
            <AnalyticsPage
              projectName={data.projectDetail.project.name}
              analytics={data.analytics}
              onRefresh={() => {
                if (router.selectedProjectId) void data.refreshProject(router.selectedProjectId);
              }}
            />
          )}

          {router.tab === 'logs' && data.projectDetail && (
            <LogsPage
              key={router.selectedProjectId || 'none'}
              projectName={data.projectDetail.project.name}
              dbLogs={data.dbLogs}
            />
          )}

          {router.tab === 'refinement' && data.projectDetail && (
            <RefinementPage
              key={router.selectedProjectId || 'none'}
              projectDetail={data.projectDetail}
              busy={data.busy}
              thinkingSec={data.thinkingSec}
              runAction={data.runAction}
              onRoadmapSynced={() => {
                if (router.selectedProjectId) void data.refreshProject(router.selectedProjectId);
                router.navigateTab('roadmap');
              }}
              onPlanGenerated={() => router.navigateTab('execution')}
            />
          )}

          {router.tab === 'settings' && data.projectDetail && (
            <SettingsPage
              project={data.projectDetail.project}
              modelOptions={data.modelOptions}
              busy={data.busy}
              runAction={data.runAction}
              setBannerSuccess={data.setBannerSuccess}
              onOpenGlobalTelegram={() => router.navigateTab('telegram')}
            />
          )}

          {router.tab === 'system-settings' && (
            <GlobalSettingsPage
              setBannerError={data.setBannerError}
              setBannerSuccess={data.setBannerSuccess}
              onOpenTelegram={() => router.navigateTab('telegram')}
            />
          )}

          {router.tab === 'telegram' && (
            <TelegramPage
              setBannerError={data.setBannerError}
              setBannerSuccess={data.setBannerSuccess}
            />
          )}

          {router.tab === 'approvals' && (
            <ApprovalsPage
              approvals={data.approvals}
              busy={data.busy}
              runAction={data.runAction}
              onOpenChat={router.openApprovalChat}
            />
          )}

          {router.tab === 'approval-chat' && router.approvalChatId && (
            <HumanTaskChatPage
              approvalId={router.approvalChatId}
              onBack={() => router.navigateTab('approvals')}
              onCompleted={async () => {
                await data.runAction(async () => {});
              }}
            />
          )}

          {router.tab === 'notifications' && (
            <NotificationsPage notifications={data.notifications} runAction={data.runAction} />
          )}
        </main>
      </div>

      <LiveActivityPanel
        open={live.activityOpen}
        onClose={() => live.setActivityOpen(false)}
        items={live.activityItems}
        taskKeyById={live.taskKeyById}
        activeProcesses={data.agentsHealth?.activeProcesses || []}
        onClear={live.clearActivity}
      />

      {selectedTaskId && (
        <TaskDetailModal
          taskId={selectedTaskId}
          onClose={() => setSelectedTaskId(null)}
          onUpdated={() => {
            if (router.selectedProjectId) void data.refreshProject(router.selectedProjectId);
          }}
        />
      )}
    </div>
  );
}
