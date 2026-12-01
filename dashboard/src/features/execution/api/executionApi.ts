import { apiFetch } from '../../../api/client';

export function approvePlan(projectId: string, startImmediately = true) {
  return apiFetch<void>(`/projects/${projectId}/plan/approve`, {
    method: 'POST',
    body: JSON.stringify({ startImmediately }),
  });
}

export function getTaskDetail(taskId: string) {
  return apiFetch<any>(`/tasks/${taskId}`);
}

export function retryTask(taskId: string, resetSession: boolean) {
  return apiFetch<void>(`/tasks/${taskId}/retry`, {
    method: 'POST',
    body: JSON.stringify({ resetSession }),
  });
}

export function cancelTask(taskId: string) {
  return apiFetch<void>(`/tasks/${taskId}/cancel`, {
    method: 'POST',
  });
}

export function skipTask(taskId: string, reason = 'Skipped from dashboard') {
  return apiFetch<void>(`/tasks/${taskId}/skip`, {
    method: 'POST',
    body: JSON.stringify({ confirm: true, reason }),
  });
}

export function updateTaskPrompt(taskId: string, implementationPrompt: string) {
  return apiFetch<void>(`/tasks/${taskId}`, {
    method: 'PATCH',
    body: JSON.stringify({ implementationPrompt }),
  });
}

export function sendSessionMessage(sessionId: string, message: string) {
  return apiFetch<any>(`/sessions/${sessionId}/message`, {
    method: 'POST',
    body: JSON.stringify({ message }),
  });
}
