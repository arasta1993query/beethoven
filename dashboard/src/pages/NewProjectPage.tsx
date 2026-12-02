import { useState } from 'react';
import { createProject } from '../features/projects/api/projectsApi';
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
    verificationCommands: 'npm test',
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
        onSelectRepo={(repo) =>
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
        <div className="field">
          <label>Agent Communication Language</label>
          <select
            value={newProj.responseLanguage}
            onChange={(e) => setNewProj({ ...newProj, responseLanguage: e.target.value })}
          >
            <option value="auto">Auto (Match Prompt Language)</option>
            <option value="fa">Persian (فارسی)</option>
            <option value="en">English</option>
            <option value="ar">Arabic (العربية)</option>
            <option value="tr">Turkish (Türkçe)</option>
            <option value="de">German (Deutsch)</option>
            <option value="fr">French (Français)</option>
            <option value="es">Spanish (Español)</option>
            <option value="ru">Russian (Русский)</option>
            <option value="zh">Chinese (中文)</option>
            <option value="ja">Japanese (日本語)</option>
          </select>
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
