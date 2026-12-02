import { apiFetch } from '../../../api/client';

export interface ModelOption {
  id: string;
  label: string;
}

export interface ModelOptions {
  claude: ModelOption[];
  codex: ModelOption[];
  [providerId: string]: ModelOption[];
}

export const DEFAULT_MODEL_OPTIONS: ModelOptions = {
  claude: [{ id: '', label: 'CLI Default (Recommended)' }],
  codex: [{ id: '', label: 'CLI Default (Recommended)' }],
};

export function getAgentsHealth() {
  return apiFetch<any>('/system/agents');
}

export function discoverLocalRepos() {
  return apiFetch<{ repos: any[] }>('/system/discover-repos').catch(() => ({ repos: [] }));
}

export type AgentProviderId = string;

export interface SystemSettings {
  responseLanguage: string;
  autoResumeOnQuotaReset: boolean;
  defaultArchitectProvider: AgentProviderId;
  defaultImplementerProvider: AgentProviderId;
  defaultReviewerProvider: AgentProviderId;
  defaultDocsProvider: AgentProviderId;
}

export interface ProviderCommandProfile {
  provider_id: string;
  display_name: string;
  binary: string;
  is_builtin: number;
  install_cmd: string | null;
  version_cmd: string;
  auth_check_cmd: string | null;
  auth_logged_in_regex: string | null;
  login_cmd: string;
  logout_cmd: string | null;
  run_headless_template: string;
  run_readonly_template: string | null;
  run_json_schema_template: string | null;
  resume_session_template: string | null;
  list_models_cmd: string | null;
  quota_check_cmd: string | null;
  output_format: string;
  prompt_mode: 'stdin' | 'arg';
  detected_cli_version: string | null;
  is_authenticated: number;
  auth_method: string | null;
  profile_status: string;
  drift_reason?: string | null;
  proposed_profile_json?: Record<string, unknown> | null;
  dry_run_passed?: number;
  dry_run_output?: string | null;
  last_verified_at?: string | null;
  latest_available_version?: string | null;
  update_available?: number;
  last_update_check_at?: string | null;
  last_checked_at: string | null;
}

export interface ProviderHealthEntry {
  id: AgentProviderId;
  displayName: string;
  binary: string;
  loginCommand: string;
  logoutCommand: string | null;
  installCommand: string | null;
  installNote: string;
  apiKeyHint: string;
  docsUrl: string;
  isCustom?: boolean;
  commandTemplate?: string;
  promptMode?: 'stdin' | 'arg';
  profile?: ProviderCommandProfile | null;
  capabilities: {
    supportsSessionResume: boolean;
    supportsNativeJsonSchema: boolean;
    supportsReadOnly: boolean;
    supportsEffort: boolean;
  };
  status: {
    available: boolean;
    authenticated: boolean;
    method: string;
    version: string;
    details?: string;
  };
}

export interface ProjectCostSummary {
  projectId: string;
  totalCostUsd: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCachedTokens: number;
  totalTokens: number;
  executionCount: number;
  budgetLimitUsd: number | null;
  budgetCheckpointUsd: number | null;
  budgetLastCheckpointUsd: number;
  remainingBudgetUsd: number | null;
  byMilestone: Array<{
    milestone: string;
    costUsd: number;
    totalTokens: number;
    executions: number;
    taskCount: number;
  }>;
  byTask: Array<{
    taskId: string;
    taskKey: string;
    title: string;
    milestone: string;
    status: string;
    costUsd: number;
    totalTokens: number;
    executions: number;
  }>;
  byProvider: Array<{
    provider: string;
    costUsd: number;
    totalTokens: number;
    executions: number;
  }>;
}

export function getAvailableModels() {
  return apiFetch<ModelOptions>('/system/models').catch(() => DEFAULT_MODEL_OPTIONS);
}

export function getProvidersHealth() {
  return apiFetch<{ providers: ProviderHealthEntry[] }>('/system/providers');
}

export function installProviderCli(providerId: AgentProviderId) {
  return apiFetch<{
    ok: boolean;
    exitCode: number | null;
    output: string;
    durationMs: number;
    installCommand: string | null;
    providers: ProviderHealthEntry[];
  }>(`/system/providers/${providerId}/install`, { method: 'POST' });
}

export function openProviderLoginTerminal(providerId: AgentProviderId) {
  return apiFetch<{
    opened: boolean;
    terminal?: string;
    headless?: boolean;
    loginCommand: string;
    message: string;
  }>(`/system/providers/${providerId}/login-terminal`, { method: 'POST' });
}

export function saveCustomProvider(payload: {
  displayName: string;
  binary: string;
  commandTemplate: string;
  promptMode?: 'stdin' | 'arg';
  versionCommand?: string;
  loginCommand?: string;
  installCommand?: string;
}) {
  return apiFetch<{ customProvider: any; providers: ProviderHealthEntry[] }>(
    '/system/providers/custom',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
}

export function deleteCustomProvider(providerId: string) {
  return apiFetch<{ providers: ProviderHealthEntry[] }>(
    `/system/providers/custom/${encodeURIComponent(providerId)}`,
    { method: 'DELETE' },
  );
}

export function openProviderLogoutTerminal(providerId: AgentProviderId) {
  return apiFetch<{
    opened: boolean;
    terminal?: string;
    headless?: boolean;
    logoutCommand: string;
    message: string;
  }>(`/system/providers/${providerId}/logout-terminal`, { method: 'POST' });
}

export function getProviderDiscoveryPrompt(name: string) {
  return apiFetch<{ prompt: string }>(
    `/system/providers/discovery-prompt?name=${encodeURIComponent(name)}`,
  );
}

export function discoverProviderProfile(providerName: string, binary?: string) {
  return apiFetch<{
    needsManual: boolean;
    usedProvider: string | null;
    discoveryPrompt: string;
    proposedProfile: Record<string, unknown> | null;
  }>('/system/providers/discover', {
    method: 'POST',
    body: JSON.stringify({ providerName, binary }),
  });
}

export function importProviderProfileJson(profileJson: string | Record<string, unknown>) {
  return apiFetch<{ profile: ProviderCommandProfile; providers: ProviderHealthEntry[] }>(
    '/system/providers/import-profile',
    {
      method: 'POST',
      body: JSON.stringify({ profileJson }),
    },
  );
}

export function updateProviderProfile(
  providerId: string,
  patch: Partial<ProviderCommandProfile>,
) {
  return apiFetch<{ profile: ProviderCommandProfile; providers: ProviderHealthEntry[] }>(
    `/system/providers/${encodeURIComponent(providerId)}/profile`,
    {
      method: 'PATCH',
      body: JSON.stringify(patch),
    },
  );
}

export function repairProviderProfile(providerId: string) {
  return apiFetch<{
    usedProvider: string;
    proposedProfile: Record<string, unknown>;
    dryRunPassed: boolean;
    dryRunOutput: string;
    providers: ProviderHealthEntry[];
  }>(`/system/providers/${encodeURIComponent(providerId)}/repair`, { method: 'POST' });
}

export function applyProviderRepair(providerId: string) {
  return apiFetch<{ profile: ProviderCommandProfile; providers: ProviderHealthEntry[] }>(
    `/system/providers/${encodeURIComponent(providerId)}/apply-repair`,
    { method: 'POST' },
  );
}

export function dismissProviderDrift(providerId: string) {
  return apiFetch<{ profile: ProviderCommandProfile; providers: ProviderHealthEntry[] }>(
    `/system/providers/${encodeURIComponent(providerId)}/dismiss-drift`,
    { method: 'POST' },
  );
}

export function checkProviderUpdates() {
  return apiFetch<{
    updates: Array<{
      providerId: string;
      displayName: string;
      installedVersion: string | null;
      latestVersion: string | null;
      updateAvailable: boolean;
    }>;
    providers: ProviderHealthEntry[];
  }>('/system/providers/check-updates', { method: 'POST' });
}

export function updateProviderCli(providerId: string) {
  return apiFetch<{
    ok: boolean;
    exitCode: number | null;
    output: string;
    durationMs: number;
    postUpdateDryRun: { passed: boolean; output: string } | null;
    autoRepaired: boolean;
    providers: ProviderHealthEntry[];
  }>(`/system/providers/${encodeURIComponent(providerId)}/update`, { method: 'POST' });
}

export function getProjectCosts(projectId: string) {
  return apiFetch<ProjectCostSummary>(`/projects/${projectId}/costs`);
}

export function getSystemSettings() {
  return apiFetch<SystemSettings>('/system/settings');
}

export function updateSystemSettings(payload: Partial<SystemSettings>) {
  return apiFetch<SystemSettings>('/system/settings', {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}
