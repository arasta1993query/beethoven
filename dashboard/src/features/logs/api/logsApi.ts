import { apiFetch } from '../../../api/client';

export interface ProjectExecutionsResponse {
  executions: any[];
  reviews: any[];
}

export function getProjectExecutions(projectId: string) {
  return apiFetch<ProjectExecutionsResponse>(`/projects/${projectId}/executions`);
}

export function getExecutionLog(executionId: string) {
  return apiFetch<{ log: any }>(`/executions/${executionId}/log`);
}
