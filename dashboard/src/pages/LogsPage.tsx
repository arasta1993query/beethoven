import { useState } from 'react';
import { getExecutionLog } from '../features/logs/api/logsApi';
import { ExecutionLogCard } from '../features/logs/components/ExecutionLogCard';
import { ReviewLogCard } from '../features/logs/components/ReviewLogCard';

export interface LogsPageProps {
  projectName: string;
  dbLogs: { executions: any[]; reviews: any[] };
}

export function LogsPage({ projectName, dbLogs }: LogsPageProps) {
  const [logFilter, setLogFilter] = useState<'all' | 'claude' | 'codex' | 'reviews'>('all');
  const [loadedExecLogs, setLoadedExecLogs] = useState<Record<string, any>>({});

  async function handleLoadFullLog(executionId: string) {
    if (loadedExecLogs[executionId]) return;
    const res = await getExecutionLog(executionId);
    setLoadedExecLogs((prev) => ({ ...prev, [executionId]: res.log }));
  }

  return (
    <div className="card">
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
        <div>
          <h3 style={{ margin: 0 }}>Persisted Agent Prompts &amp; Conversations — {projectName}</h3>
          <div className="muted">
            Stored permanently in SQLite (survives browser refresh &amp; system restarts).
          </div>
        </div>
        <div className="row" style={{ gap: 6 }}>
          <button
            className={logFilter === 'all' ? 'primary' : ''}
            onClick={() => setLogFilter('all')}
          >
            All ({dbLogs.executions.length})
          </button>
          <button
            className={logFilter === 'claude' ? 'primary' : ''}
            onClick={() => setLogFilter('claude')}
          >
            Claude
          </button>
          <button
            className={logFilter === 'codex' ? 'primary' : ''}
            onClick={() => setLogFilter('codex')}
          >
            Codex
          </button>
          <button
            className={logFilter === 'reviews' ? 'primary' : ''}
            onClick={() => setLogFilter('reviews')}
          >
            Reviews &amp; Fixes ({dbLogs.reviews.length})
          </button>
        </div>
      </div>

      {logFilter === 'reviews' ? (
        dbLogs.reviews.length === 0 ? (
          <p className="muted">No code reviews recorded yet.</p>
        ) : (
          dbLogs.reviews.map((r: any) => <ReviewLogCard key={r.id} review={r} />)
        )
      ) : (
        dbLogs.executions
          .filter((ex) => logFilter === 'all' || ex.agent_type === logFilter)
          .map((ex: any) => (
            <ExecutionLogCard
              key={ex.id}
              execution={ex}
              loadedLog={loadedExecLogs[ex.id]}
              onLoadFullLog={handleLoadFullLog}
            />
          ))
      )}
    </div>
  );
}
