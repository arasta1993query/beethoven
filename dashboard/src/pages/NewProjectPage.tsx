import { useState } from 'react';
import {
  createProject,
  detectRepoVerificationCommands,
} from '../features/projects/api/projectsApi';
import { DiscoveredReposList } from '../features/projects/components/DiscoveredReposList';
import type { ModelOptions } from '../features/system/api/systemApi';

export type { ModelOptions };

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
    verificationCommands: '',
    maxConcurrentWorkers: 2,
    maxReviewAttempts: 5,
    autoCommit: true,
    autoPush: true,
    responseLanguage: 'auto',
    initializeGitIfMissing: false,
  });

  return (
    <div className="card" style={{ maxWidth: 760 }}>
      <h3>Create or Register Local Project</h3>
      <DiscoveredReposList
        repos={discoveredRepos}
        onSelectRepo={(repo) => {
          setNewProj((prev) => ({
            ...prev,
            name: repo.name,
            repoPath: repo.repoPath,
            devBranch:
              repo.currentBranch === 'main' || repo.currentBranch === 'master'
                ? 'develop'
                : repo.currentBranch,
          }));
          detectRepoVerificationCommands(repo.repoPath)
            .then((res) => {
              if (res.commands.length > 0) {
                setNewProj((prev) => ({
                  ...prev,
                  verificationCommands: res.commands.join('\n'),
                }));
              }
            })
            .catch(() => {});
        }}
      />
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
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 4 }}>
            <label style={{ marginBottom: 0 }}>Verification Commands (one per line)</label>
            <button
              type="button"
              disabled={busy || !newProj.repoPath.trim()}
              style={{ padding: '2px 8px', fontSize: 11.5 }}
              onClick={() =>
                runAction(async () => {
                  const res = await detectRepoVerificationCommands(newProj.repoPath.trim());
                  if (res.commands.length > 0) {
                    setNewProj((prev) => ({
                      ...prev,
                      verificationCommands: res.commands.join('\n'),
                    }));
                  }
                })
              }
            >
              ✨ Auto-Detect
            </button>
          </div>
          <textarea
            rows={3}
            placeholder="Leave empty to auto-detect from repository stack..."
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
            const res = await createProject({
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
              responseLanguage: newProj.responseLanguage,
              initializeGitIfMissing: newProj.initializeGitIfMissing,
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
