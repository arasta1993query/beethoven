import { apiFetch } from '../../../api/client';

export function discoverRoadmap(projectId: string) {
  return apiFetch<any>(`/projects/${projectId}/roadmap/discover`, {
    method: 'POST',
  });
}

export function startDoItAll(projectId: string) {
  return apiFetch<void>(`/projects/${projectId}/roadmap/do-it-all`, {
    method: 'POST',
  });
}

export function stopAutoContinue(projectId: string) {
  return apiFetch<void>(`/projects/${projectId}/roadmap/stop-auto`, {
    method: 'POST',
  });
}

export function runMilestone(projectId: string, milestoneKey: string) {
  return apiFetch<void>(
    `/projects/${projectId}/milestones/${encodeURIComponent(milestoneKey)}/run`,
    { method: 'POST' },
  );
}
