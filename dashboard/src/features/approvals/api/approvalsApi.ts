import { apiFetch } from '../../../api/client';

export function listApprovals() {
  return apiFetch<{ approvals: any[] }>('/approvals');
}

export function resolveApproval(approvalId: string, decision: 'approved' | 'rejected') {
  return apiFetch<void>(`/approvals/${approvalId}/resolve`, {
    method: 'POST',
    body: JSON.stringify({ decision }),
  });
}
