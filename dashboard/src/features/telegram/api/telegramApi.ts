import { apiFetch } from '../../../api/client';

export interface TelegramUser {
  chat_id: string;
  username: string | null;
  first_name: string | null;
  last_name: string | null;
  status: 'pending' | 'approved' | 'rejected';
  role: 'readonly' | 'write';
  is_admin: number;
  created_at: string;
  updated_at: string;
}

export interface TelegramState {
  enabled: boolean;
  running: boolean;
  hasToken: boolean;
  maskedToken: string;
  botUsername: string | null;
  pairCode: string;
  inviteLink: string | null;
  notificationsEnabled: boolean;
  lastError: string | null;
  users: TelegramUser[];
}

export function getTelegramSettings() {
  return apiFetch<TelegramState>('/telegram/settings');
}

export function updateTelegramSettings(payload: {
  enabled?: boolean;
  botToken?: string;
  notificationsEnabled?: boolean;
}) {
  return apiFetch<TelegramState>('/telegram/settings', {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export function regenerateTelegramInvite() {
  return apiFetch<TelegramState>('/telegram/regenerate-invite', {
    method: 'POST',
  });
}

export function updateTelegramUser(
  chatId: string,
  payload: {
    status?: 'pending' | 'approved' | 'rejected';
    role?: 'readonly' | 'write';
    isAdmin?: boolean;
  },
) {
  return apiFetch<{ user: TelegramUser }>(`/telegram/users/${encodeURIComponent(chatId)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export type ProjectTelegramRole = 'none' | 'readonly' | 'write' | 'project_admin';

export interface ProjectTelegramMember {
  chat_id: string;
  username: string | null;
  first_name: string | null;
  last_name: string | null;
  is_admin: number;
  project_role: ProjectTelegramRole | 'system_admin';
}

export function removeTelegramUser(chatId: string) {
  return apiFetch<void>(`/telegram/users/${encodeURIComponent(chatId)}`, {
    method: 'DELETE',
  });
}

export function getProjectTelegramPermissions(projectId: string) {
  return apiFetch<{ members: ProjectTelegramMember[] }>(
    `/projects/${encodeURIComponent(projectId)}/telegram-permissions`,
  );
}

export interface TelegramAuditEntry {
  id: string;
  project_id: string | null;
  project_name?: string | null;
  actor_chat_id: string;
  actor_name: string;
  actor_role: string;
  action_type: string;
  target_id: string | null;
  decision: string | null;
  content: string;
  created_at: string;
}

export function getTelegramAudit(projectId?: string, limit = 100) {
  const params = new URLSearchParams();
  if (projectId) params.set('projectId', projectId);
  params.set('limit', String(limit));
  return apiFetch<{ entries: TelegramAuditEntry[] }>(`/telegram/audit?${params.toString()}`);
}

export function setProjectTelegramPermission(
  projectId: string,
  chatId: string,
  role: ProjectTelegramRole,
) {
  return apiFetch<{ members: ProjectTelegramMember[] }>(
    `/projects/${encodeURIComponent(projectId)}/telegram-permissions/${encodeURIComponent(chatId)}`,
    {
      method: 'PUT',
      body: JSON.stringify({ role }),
    },
  );
}
