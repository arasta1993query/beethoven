import { useState } from 'react';
import { apiFetch } from '../api/client';

export interface ModelOptions {
  claude: Array<{ id: string; label: string }>;
  codex: Array<{ id: string; label: string }>;
}

export interface NewProjectPageProps {
  discoveredRepos: any[];
  modelOptions: ModelOptions;
  busy: boolean;
  runAction: (fn: () => Promise<void>) => Promise<void>;
  onCreated: (projectId: string) => void;
}

export function NewProjectPage({
  discoveredRepos,
  modelOptions,
  busy,
  runAction,
  onCreated,
}: NewProjectPageProps) {
  const [newProj, setNewProj] = useState({
    name: '',
    repoPath: '',
    devBranch: 'develop',
    claudeModel: '',
    codexModel: '',
    verificationCommands: 'npm test',
    maxConcurrentWorkers: 2,
    maxReviewAttempts: 5,
    autoCommit: true,
    autoPush: true,
    initializeGitIfMissing: false,
  });

  return (
    <div className="card" style={{ maxWidth: 760 }}>
      <h3>Create or Register Local Project</h3>
      {discoveredRepos.length > 0 && (
        <div className="card" style={{ background: '#0d1117', marginBottom: 14 }}>
          <h4 style={{ marginTop: 0 }}>
            Discovered Local Git Repositories ({discoveredRepos.length})
          </h4>
          <p className="muted" style={{ marginTop: -6 }}>
            Click any existing repository to auto-fill its path and settings (read-only scan;
            nothing is modified until you register and approve a plan).
          </p>
          <div style={{ maxHeight: 220, overflowY: 'auto', display: 'grid', gap: 6 }}>
            {discoveredRepos.map((repo) => (
              <div
                key={repo.repoPath}
                className="row"
                style={{
                  justifyContent: 'space-between',
                  padding: '6px 10px',
                  border: '1px solid #30363d',
                  borderRadius: 6,
                }}
              >
                <div>
                  <strong>{repo.name}</strong>{' '}
                  <span className="muted">({repo.currentBranch})</span>
                  {repo.hasClaudeMd && (
                    <span className="badge info" style={{ marginLeft: 6 }}>
                      CLAUDE.md
                    </span>
                  )}
                  {repo.hasAgentsMd && (
                    <span className="badge purple" style={{ marginLeft: 4 }}>
                      AGENTS.md
                    </span>
                  )}
                  {repo.hasDocsDir && (
                    <span className="badge ok" style={{ marginLeft: 4 }}>
                      docs/
                    </span>
                  )}
                  <div className="muted" style={{ fontSize: 11 }}>
                    {repo.repoPath}
                  </div>
                </div>
                <button
                  disabled={repo.alreadyRegistered}
                  onClick={() =>
                    setNewProj((prev) => ({
                      ...prev,
                      name: repo.name,
                      repoPath: repo.repoPath,
                      devBranch:
                        repo.currentBranch === 'main' || repo.currentBranch === 'master'
                          ? 'develop'
                          : repo.currentBranch,
                    }))
                  }
                >
                  {repo.alreadyRegistered ? 'Registered' : 'Use This Repo'}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
      <div className="grid-2">
        <div className="field">
          <label>Project Name</label>
          <input
            value={newProj.name}
            onChange={(e) => setNewProj({ ...newProj, name: e.target.value })}
            placeholder="My Service"
          />
        </div>
        <div className="field">
          <label>Repository Path (must be under ALLOWED_REPO_ROOTS)</label>
          <input
            value={newProj.repoPath}
            onChange={(e) => setNewProj({ ...newProj, repoPath: e.target.value })}
            placeholder="/path/to/your/project-repo"
          />
        </div>
        <div className="field">
          <label>Development Branch</label>
          <input
            value={newProj.devBranch}
            onChange={(e) => setNewProj({ ...newProj, devBranch: e.target.value })}
          />
        </div>
        <div className="field">
          <label>Verification Commands (one per line)</label>
          <textarea
            rows={2}
            value={newProj.verificationCommands}
            onChange={(e) => setNewProj({ ...newProj, verificationCommands: e.target.value })}
          />
        </div>
        <div className="field">
          <label>Claude Model</label>
          <select
            value={newProj.claudeModel}
            onChange={(e) => setNewProj({ ...newProj, claudeModel: e.target.value })}
          >
            {modelOptions.claude.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>Codex Model</label>
          <select
            value={newProj.codexModel}
            onChange={(e) => setNewProj({ ...newProj, codexModel: e.target.value })}
          >
            {modelOptions.codex.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>Max Concurrent Codex Workers</label>
          <input
            type="number"
            min={1}
            max={16}
            value={newProj.maxConcurrentWorkers}
            onChange={(e) =>
              setNewProj({ ...newProj, maxConcurrentWorkers: Number(e.target.value) })
            }
          />
        </div>
        <div className="field">
          <label>Max Review Attempts</label>
          <input
            type="number"
            min={1}
            max={20}
            value={newProj.maxReviewAttempts}
            onChange={(e) =>
              setNewProj({ ...newProj, maxReviewAttempts: Number(e.target.value) })
            }
          />
        </div>
      </div>
      <div className="row" style={{ marginBottom: 12 }}>
        <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <input
            type="checkbox"
            style={{ width: 'auto' }}
            checked={newProj.autoCommit}
            onChange={(e) => setNewProj({ ...newProj, autoCommit: e.target.checked })}
          />
          Auto Commit
        </label>
        <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <input
            type="checkbox"
            style={{ width: 'auto' }}
            checked={newProj.autoPush}
            onChange={(e) => setNewProj({ ...newProj, autoPush: e.target.checked })}
          />
          Auto Push
        </label>
        <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <input
            type="checkbox"
            style={{ width: 'auto' }}
            checked={newProj.initializeGitIfMissing}
            onChange={(e) =>
              setNewProj({ ...newProj, initializeGitIfMissing: e.target.checked })
            }
          />
          Initialize Git if missing
        </label>
      </div>
      <button
        className="primary"
        disabled={busy}
        onClick={() =>
          runAction(async () => {
            const res = await apiFetch<{ project: any }>('/projects', {
              method: 'POST',
              body: JSON.stringify({
                name: newProj.name,
                repoPath: newProj.repoPath,
                devBranch: newProj.devBranch,
                claudeModel: newProj.claudeModel || null,
                codexModel: newProj.codexModel || null,
                maxConcurrentWorkers: newProj.maxConcurrentWorkers,
                maxReviewAttempts: newProj.maxReviewAttempts,
                verificationCommands: newProj.verificationCommands
                  .split('\n')
                  .map((s) => s.trim())
                  .filter(Boolean),
                gitPolicy: {
                  autoCommit: newProj.autoCommit,
                  autoPush: newProj.autoPush,
                  allowMainPush: false,
                },
                initializeGitIfMissing: newProj.initializeGitIfMissing,
              }),
            });
            onCreated(res.project.id);
          })
        }
      >
        Create Project
      </button>
    </div>
  );
}
