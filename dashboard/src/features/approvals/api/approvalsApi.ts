import { apiFetch } from '../../../api/client';

export function listApprovals() {
  return apiFetch<{ approvals: any[] }>('/approvals');
}

export function resolveApproval(
  approvalId: string,
  decision: 'approved' | 'rejected',
  options?: { note?: string; humanResponse?: string },
) {
  return apiFetch<void>(`/approvals/${approvalId}/resolve`, {
    method: 'POST',
    body: JSON.stringify({
      decision,
      note: options?.note,
      humanResponse: options?.humanResponse,
    }),
  });
}

export function assignApprovalToTeammate(approvalId: string, chatId: string) {
  return apiFetch<void>(`/approvals/${approvalId}/assign`, {
    method: 'POST',
    body: JSON.stringify({ chatId }),
  });
}

export function reclaimApproval(approvalId: string) {
  return apiFetch<void>(`/approvals/${approvalId}/reclaim`, {
    method: 'POST',
  });
}

export function clarifyApprovalDraft(approvalId: string, message: string) {
  return apiFetch<void>(`/approvals/${approvalId}/clarify`, {
    method: 'POST',
    body: JSON.stringify({ message }),
  });
}

export interface HumanGuideMessage {
  role: 'assistant' | 'user';
  content: string;
  action?: 'start' | 'next_step' | 'question' | 'summarize';
  createdAt: string;
}

export interface HumanGuideSession {
  id: string;
  approval_id: string;
  project_id: string;
  task_id: string | null;
  messages: HumanGuideMessage[];
  final_summary: string | null;
  status: 'active' | 'completed';
}

export function getHumanGuide(approvalId: string) {
  return apiFetch<{ session: HumanGuideSession | null }>(`/approvals/${approvalId}/guide`);
}

export function startHumanGuide(approvalId: string) {
  return apiFetch<{ session: HumanGuideSession }>(`/approvals/${approvalId}/guide/start`, {
    method: 'POST',
  });
}

export function replyHumanGuide(
  approvalId: string,
  action: 'next_step' | 'question' | 'summarize',
  message?: string,
) {
  return apiFetch<{ session: HumanGuideSession }>(`/approvals/${approvalId}/guide/reply`, {
    method: 'POST',
    body: JSON.stringify({ action, message }),
  });
}

export function executeHumanGuideStep(approvalId: string, message?: string) {
  return apiFetch<{ session: HumanGuideSession; executionSummary: string }>(
    `/approvals/${approvalId}/guide/execute-step`,
    {
      method: 'POST',
      body: JSON.stringify({ message }),
    },
  );
}
