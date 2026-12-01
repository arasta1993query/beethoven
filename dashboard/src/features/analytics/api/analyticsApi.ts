import { apiFetch } from '../../../api/client';
import type { ProjectAnalytics } from '../../../components/AnalyticsPanel';

export function getProjectAnalytics(projectId: string) {
  return apiFetch<ProjectAnalytics>(`/projects/${projectId}/analytics`);
}
