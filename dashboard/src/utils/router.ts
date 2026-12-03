export type DashboardTab =
  | 'roadmap'
  | 'execution'
  | 'analytics'
  | 'logs'
  | 'refinement'
  | 'settings'
  | 'system-settings'
  | 'telegram'
  | 'approvals'
  | 'approval-chat'
  | 'notifications'
  | 'new';

export interface ParsedRoute {
  projectId: string | null;
  tab: DashboardTab;
  approvalId?: string | null;
}

const VALID_TABS = new Set<DashboardTab>([
  'roadmap',
  'execution',
  'analytics',
  'logs',
  'refinement',
  'settings',
  'system-settings',
  'telegram',
  'approvals',
  'approval-chat',
  'notifications',
  'new',
]);

export const TAB_TITLES: Record<DashboardTab, string> = {
  roadmap: 'Roadmap & Milestones',
  execution: 'Active Execution',
  analytics: 'Analytics & Cost',
  logs: 'Agent Logs',
  refinement: 'Refinement Studio',
  settings: 'Project Settings',
  'system-settings': 'Global Settings',
  telegram: 'Telegram Bot',
  approvals: 'Human Approvals',
  'approval-chat': 'Human Task AI Chat',
  notifications: 'Notifications',
  new: 'New Project',
};

function isValidTab(value: string | undefined): value is DashboardTab {
  return Boolean(value && VALID_TABS.has(value as DashboardTab));
}

export function parseRoute(pathname: string): ParsedRoute {
  const segments = pathname
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean);

  if (segments.length === 0) {
    return { projectId: null, tab: 'roadmap' };
  }

  // /approvals/:approvalId/chat
  if (segments[0] === 'approvals' && segments[1] && segments[2] === 'chat') {
    let approvalId = segments[1];
    try {
      approvalId = decodeURIComponent(segments[1]);
    } catch {
      // keep raw
    }
    return { projectId: null, tab: 'approval-chat', approvalId };
  }

  // /projects/new
  if (segments[0] === 'projects' && segments[1] === 'new') {
    return { projectId: null, tab: 'new' };
  }

  // /projects/:projectId or /projects/:projectId/:tab
  if (segments[0] === 'projects' && segments[1]) {
    let projectId = segments[1];
    try {
      projectId = decodeURIComponent(segments[1]);
    } catch {
      // keep raw segment if malformed
    }
    const maybeTab = segments[2];
    const tab: DashboardTab = isValidTab(maybeTab) && maybeTab !== 'new' ? maybeTab : 'roadmap';
    return { projectId, tab };
  }

  // Top-level tab shortcuts: /approvals, /notifications, /new, /analytics, etc.
  if (isValidTab(segments[0])) {
    return { projectId: null, tab: segments[0] };
  }

  return { projectId: null, tab: 'roadmap' };
}

export function buildRoutePath(
  projectId: string | null,
  tab: DashboardTab,
  approvalId?: string | null,
): string {
  if (tab === 'approval-chat' && approvalId) {
    return `/approvals/${encodeURIComponent(approvalId)}/chat`;
  }
  if (tab === 'new') {
    return '/projects/new';
  }
  if (tab === 'telegram') {
    return '/telegram';
  }
  if (tab === 'system-settings') {
    return '/system-settings';
  }
  if (projectId) {
    return `/projects/${encodeURIComponent(projectId)}/${tab}`;
  }
  if (tab === 'approvals' || tab === 'notifications') {
    return `/${tab}`;
  }
  return '/';
}

export function syncBrowserUrl(
  projectId: string | null,
  tab: DashboardTab,
  mode: 'push' | 'replace' = 'push',
  approvalId?: string | null,
): void {
  const nextPath = buildRoutePath(projectId, tab, approvalId);
  if (window.location.pathname === nextPath) {
    return;
  }
  if (mode === 'replace') {
    window.history.replaceState(null, '', nextPath);
  } else {
    window.history.pushState(null, '', nextPath);
  }
}
