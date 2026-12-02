import { apiFetch } from '../../../api/client';

export interface CreateProjectPayload {
  name: string;
  repoPath: string;
  devBranch: string;
  claudeModel: string | null;
  codexModel: string | null;
  maxConcurrentWorkers: number;
  maxReviewAttempts: number;
  verificationCommands: string[];
  gitPolicy: {
    autoCommit: boolean;
    autoPush: boolean;
    allowMainPush: boolean;
  };
  responseLanguage?: string;
  initializeGitIfMissing: boolean;
}

export interface UpdateProjectSettingsPayload {
  name?: string;
  devBranch?: string;
  claudeModel?: string | null;
  claudeDocsModel?: string;
  codexModel?: string | null;
  claudeEffort?: string;
  claudeDocsEffort?: string;
  codexEffort?: string;
  maxConcurrentWorkers?: number;
  maxReviewAttempts?: number;
  verificationCommands?: string[];
  gitPolicy?: Record<string, unknown>;
  autoApproveTaskGates?: boolean;
  responseLanguage?: string;
  architectProvider?: string;
  implementerProvider?: string;
  reviewerProvider?: string;
  docsProvider?: string;
  architectModel?: string | null;
  implementerModel?: string | null;
  reviewerModel?: string | null;
  docsModel?: string | null;
  budgetLimitUsd?: number | null;
  budgetCheckpointUsd?: number | null;
}

export function listProjects() {
  return apiFetch<{ projects: any[] }>('/projects');
}

export function getProjectDetail(projectId: string) {
  return apiFetch<any>(`/projects/${projectId}`);
}

export function createProject(payload: CreateProjectPayload) {
  return apiFetch<{ project: any }>('/projects', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function updateProjectSettings(projectId: string, payload: UpdateProjectSettingsPayload) {
  return apiFetch<void>(`/projects/${projectId}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export function pauseProject(projectId: string) {
  return apiFetch<void>(`/projects/${projectId}/pause`, {
    method: 'POST',
  });
}

export function resumeProject(projectId: string) {
  return apiFetch<void>(`/projects/${projectId}/resume`, {
    method: 'POST',
  });
}

export interface DetectedVerificationResult {
  stacks: string[];
  commands: string[];
}

export function detectRepoVerificationCommands(repoPath: string) {
  return apiFetch<DetectedVerificationResult>('/system/detect-verification', {
    method: 'POST',
    body: JSON.stringify({ repoPath }),
  });
}

export function detectProjectVerificationCommands(projectId: string) {
  return apiFetch<DetectedVerificationResult>(
    `/projects/${encodeURIComponent(projectId)}/detect-verification`,
    { method: 'POST' },
  );
}
