import { useState } from 'react';
import { CooldownBanners } from '../features/projects/components/CooldownBanners';
import {
  discoverRoadmap,
  runMilestone,
  startDoItAll,
  stopAutoContinue,
} from '../features/roadmap/api/roadmapApi';
import {
  ActiveMilestoneCard,
  CompletedMilestoneCard,
} from '../features/roadmap/components/MilestoneCard';

export interface RoadmapPageProps {
  projectDetail: any;
  busy: boolean;
  thinkingSec: number;
  nowTick: number;
  runAction: (fn: () => Promise<void>) => Promise<void>;
  setBannerSuccess: (msg: string) => void;
  onGoToExecution: () => void;
}

export function RoadmapPage({
  projectDetail,
  busy,
  thinkingSec,
  nowTick,
  runAction,
  setBannerSuccess,
  onGoToExecution,
}: RoadmapPageProps) {
  const [runningMilestoneKey, setRunningMilestoneKey] = useState<string | null>(null);
  const milestones: any[] = projectDetail.milestones || [];
  const tasks: any[] = projectDetail.tasks || [];
  const remainingMilestones = milestones.filter((m) => m.status !== 'completed');
  const completedMilestones = milestones.filter((m) => m.status === 'completed');

  return (
    <>
      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div>
            <h2 style={{ margin: 0 }}>Roadmap &amp; Milestones — {projectDetail.project.name}</h2>
            <div className="muted">
              Claude scans your roadmap/tasks docs and codebase to detect completed vs remaining
              milestones.
              {projectDetail.project.auto_continue_milestones && (
                <span className="badge ok" style={{ marginLeft: 8 }}>
                  DO IT ALL ACTIVE
                </span>
              )}
            </div>
          </div>
          <div className="row">
            <button
              disabled={busy}
              onClick={() =>
                runAction(async () => {
                  setBannerSuccess('');
                  const out = await discoverRoadmap(projectDetail.project.id);
                  setBannerSuccess(
                    `Detected ${out.milestones?.length ?? 0} milestones from: ${(out.detectedFiles || []).join(', ') || 'repository docs'}`,
                  );
                })
              }
            >
              {busy ? `Scanning (${thinkingSec}s)...` : 'Scan Roadmap with Claude'}
            </button>
            {projectDetail.project.auto_continue_milestones ? (
              <button
                className="danger"
                disabled={busy}
                onClick={() =>
                  runAction(async () => {
                    await stopAutoContinue(projectDetail.project.id);
                    setBannerSuccess('Auto-continue stopped (active tasks will finish safely).');
                  })
                }
              >
                Stop Auto-Continue
              </button>
            ) : (
              <button
                className="success"
                disabled={busy}
                onClick={() =>
                  runAction(async () => {
                    setBannerSuccess('');
                    await startDoItAll(projectDetail.project.id);
                    setBannerSuccess(
                      'Do It All started! Beethoven will run remaining milestones automatically (in parallel where safe).',
                    );
                    onGoToExecution();
                  })
                }
              >
                {busy ? `Planning (${thinkingSec}s)...` : 'Do It All (Auto)'}
              </button>
            )}
          </div>
        </div>
        <CooldownBanners
          project={projectDetail.project}
          nowTick={nowTick}
          busy={busy}
          runAction={runAction}
        />
      </div>

      {milestones.length === 0 ? (
        <div className="card">
          <p className="muted">
            No milestones scanned yet. Click <strong>Scan Roadmap with Claude</strong> to
            automatically detect your project's roadmap, completed work, and remaining milestones.
          </p>
        </div>
      ) : (
        <div className="grid-2">
          <div className="card">
            <h4>Remaining &amp; Active Milestones ({remainingMilestones.length})</h4>
            {remainingMilestones.map((m) => (
              <ActiveMilestoneCard
                key={m.id}
                milestone={m}
                tasks={tasks.filter((t) => t.milestone === m.milestone_key)}
                busy={busy}
                thinkingSec={thinkingSec}
                runningMilestoneKey={runningMilestoneKey}
                onRunMilestone={(milestoneKey) =>
                  runAction(async () => {
                    setBannerSuccess('');
                    setRunningMilestoneKey(milestoneKey);
                    try {
                      await runMilestone(projectDetail.project.id, milestoneKey);
                      setBannerSuccess(`Started milestone ${milestoneKey}!`);
                      onGoToExecution();
                    } finally {
                      setRunningMilestoneKey(null);
                    }
                  })
                }
              />
            ))}
          </div>

          <div className="card">
            <h4>Completed Milestones ({completedMilestones.length})</h4>
            {completedMilestones.map((m) => (
              <CompletedMilestoneCard key={m.id} milestone={m} />
            ))}
          </div>
        </div>
      )}
    </>
  );
}
