import { useState } from 'react';
import { CouncilPanel } from '../features/refinement/components/CouncilPanel';
import { SoloRefinementChat } from '../features/refinement/components/SoloRefinementChat';

export interface RefinementPageProps {
  projectDetail: any;
  busy: boolean;
  thinkingSec: number;
  runAction: (fn: () => Promise<void>) => Promise<void>;
  onRoadmapSynced: () => void;
  onPlanGenerated: () => void;
}

export function RefinementPage({
  projectDetail,
  busy,
  thinkingSec,
  runAction,
  onRoadmapSynced,
  onPlanGenerated,
}: RefinementPageProps) {
  const [refineMode, setRefineMode] = useState<'council' | 'solo'>('council');

  return (
    <div className="card">
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
        <div>
          <h3 style={{ margin: 0 }}>Refinement Studio — {projectDetail.project.name}</h3>
          <div className="muted">
            Pure Q&amp;A, Multi-Agent Council debates, architecture design, and documentation
            updates. Never writes feature code.
          </div>
        </div>
        <div className="row" style={{ gap: 6 }}>
          <button
            className={refineMode === 'council' ? 'primary' : ''}
            onClick={() => setRefineMode('council')}
          >
            Multi-Agent Council
          </button>
          <button
            className={refineMode === 'solo' ? 'primary' : ''}
            onClick={() => setRefineMode('solo')}
          >
            Solo Chat (Claude)
          </button>
          <span className="badge ok">NO-CODE SAFE MODE</span>
        </div>
      </div>

      {refineMode === 'council' ? (
        <CouncilPanel
          projectId={projectDetail.project.id}
          projectName={projectDetail.project.name}
          onRoadmapSynced={onRoadmapSynced}
        />
      ) : (
        <SoloRefinementChat
          project={projectDetail.project}
          messages={projectDetail.refinementMessages || []}
          busy={busy}
          thinkingSec={thinkingSec}
          runAction={runAction}
          onPlanGenerated={onPlanGenerated}
        />
      )}
    </div>
  );
}
