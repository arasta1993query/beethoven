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
