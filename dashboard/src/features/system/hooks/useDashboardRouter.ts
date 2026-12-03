import { useCallback, useEffect, useRef, useState } from 'react';
import {
  type DashboardTab,
  parseRoute,
  syncBrowserUrl,
  TAB_TITLES,
} from '../../../utils/router';

export interface UseDashboardRouterOptions {
  onProjectChange?: () => void;
}

export function useDashboardRouter(options?: UseDashboardRouterOptions) {
  const onProjectChangeRef = useRef(options?.onProjectChange);
  onProjectChangeRef.current = options?.onProjectChange;

  const initialRoute = useRef(parseRoute(window.location.pathname)).current;
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(initialRoute.projectId);
  const [tab, setTab] = useState<DashboardTab>(initialRoute.tab);
  const [approvalChatId, setApprovalChatId] = useState<string | null>(initialRoute.approvalId ?? null);
  const selectedProjectIdRef = useRef<string | null>(selectedProjectId);
  const tabRef = useRef<DashboardTab>(tab);

  useEffect(() => {
    selectedProjectIdRef.current = selectedProjectId;
  }, [selectedProjectId]);

  useEffect(() => {
    tabRef.current = tab;
  }, [tab]);

  const navigate = useCallback(
    (nextProjectId: string | null, nextTab: DashboardTab, mode: 'push' | 'replace' = 'push') => {
      if (nextProjectId !== selectedProjectIdRef.current) {
        onProjectChangeRef.current?.();
        setSelectedProjectId(nextProjectId);
        selectedProjectIdRef.current = nextProjectId;
      }
      setTab(nextTab);
      tabRef.current = nextTab;
      syncBrowserUrl(nextProjectId, nextTab, mode);
    },
    [],
  );

  const navigateTab = useCallback(
    (nextTab: DashboardTab, mode: 'push' | 'replace' = 'push') => {
      setTab(nextTab);
      tabRef.current = nextTab;
      const isGlobal =
        nextTab === 'new' ||
        nextTab === 'telegram' ||
        nextTab === 'system-settings' ||
        nextTab === 'approval-chat';
      syncBrowserUrl(isGlobal ? null : selectedProjectIdRef.current, nextTab, mode);
    },
    [],
  );

  const openApprovalChat = useCallback((approvalId: string) => {
    setApprovalChatId(approvalId);
    setTab('approval-chat');
    tabRef.current = 'approval-chat';
    syncBrowserUrl(null, 'approval-chat', 'push', approvalId);
  }, []);

  const reconcileProjects = useCallback(
    (projects: Array<{ id: string }>) => {
      const currentProjectId = selectedProjectIdRef.current;
      const currentTab = tabRef.current;
      const isGlobal =
        currentTab === 'new' ||
        currentTab === 'telegram' ||
        currentTab === 'system-settings' ||
        currentTab === 'approval-chat';

      if (projects.length > 0) {
        const hasValidSelection =
          Boolean(currentProjectId) && projects.some((proj) => proj.id === currentProjectId);
        if (!hasValidSelection) {
          const fallbackId = projects[0].id;
          setSelectedProjectId(fallbackId);
          selectedProjectIdRef.current = fallbackId;
          if (!isGlobal) {
            syncBrowserUrl(fallbackId, currentTab, 'replace');
          }
        } else if (!isGlobal) {
          syncBrowserUrl(currentProjectId, currentTab, 'replace');
        }
      } else if (currentProjectId) {
        setSelectedProjectId(null);
        selectedProjectIdRef.current = null;
        if (
          currentTab !== 'new' &&
          currentTab !== 'telegram' &&
          currentTab !== 'system-settings' &&
          currentTab !== 'approvals' &&
          currentTab !== 'notifications'
        ) {
          navigate(null, 'new', 'replace');
        }
      }
    },
    [navigate],
  );

  useEffect(() => {
    const onPopState = () => {
      const next = parseRoute(window.location.pathname);
      if (next.projectId && next.projectId !== selectedProjectIdRef.current) {
        onProjectChangeRef.current?.();
        setSelectedProjectId(next.projectId);
        selectedProjectIdRef.current = next.projectId;
      }
      setTab(next.tab);
      tabRef.current = next.tab;
      setApprovalChatId(next.approvalId ?? null);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const syncDocumentTitle = useCallback(
    (projectName?: string) => {
      const tabLabel = TAB_TITLES[tab];
      document.title =
        tab === 'new' ||
        tab === 'telegram' ||
        tab === 'system-settings' ||
        tab === 'approval-chat' ||
        !projectName
          ? `${tabLabel} — Beethoven`
          : `${projectName} · ${tabLabel} — Beethoven`;
    },
    [tab],
  );

  return {
    selectedProjectId,
    tab,
    approvalChatId,
    navigate,
    navigateTab,
    openApprovalChat,
    reconcileProjects,
    syncDocumentTitle,
  };
}
