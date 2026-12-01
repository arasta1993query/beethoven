import { AnalyticsPanel, type ProjectAnalytics } from '../components/AnalyticsPanel';

export interface AnalyticsPageProps {
  projectName: string;
  analytics: ProjectAnalytics | null;
  onRefresh: () => void;
}

export function AnalyticsPage({ projectName, analytics, onRefresh }: AnalyticsPageProps) {
  return (
    <AnalyticsPanel projectName={projectName} analytics={analytics} onRefresh={onRefresh} />
  );
}
