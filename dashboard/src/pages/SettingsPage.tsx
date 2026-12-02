import { useEffect, useState } from 'react';
import {
  detectProjectVerificationCommands,
  updateProjectSettings,
} from '../features/projects/api/projectsApi';
import type { ModelOptions } from '../features/system/api/systemApi';
import { ProjectTelegramAccessCard } from '../features/telegram/components/ProjectTelegramAccessCard';
import { DynamicProjectSettingsCard } from '../features/projects/components/DynamicProjectSettingsCard';
import { ProjectCostBudgetCard } from '../features/projects/components/ProjectCostBudgetCard';

export interface SettingsPageProps {
  project: any;
  modelOptions: ModelOptions;
  busy: boolean;
  runAction: (fn: () => Promise<void>) => Promise<void>;
  setBannerSuccess: (msg: string) => void;
  onOpenGlobalTelegram: () => void;
}

export function SettingsPage({
  project,
  modelOptions,
  busy,
  runAction,
  setBannerSuccess,
  onOpenGlobalTelegram,
}: SettingsPageProps) {
  const [editProj, setEditProj] = useState({
    name: '',
    devBranch: 'develop',
    claudeModel: '',
    claudeDocsModel: 'sonnet',
    codexModel: '',
    claudeEffort: 'medium',
    claudeDocsEffort: 'low',
    codexEffort: 'medium',
    verificationCommands: '',
    maxConcurrentWorkers: 2,
    maxReviewAttempts: 5,
    autoCommit: true,
    autoPush: true,
    autoApproveTaskGates: true,
    responseLanguage: 'auto',
  });

  useEffect(() => {
    if (!project) return;
    setEditProj({
      name: project.name || '',
      devBranch: project.dev_branch || 'develop',
      claudeModel: project.claude_model || '',
      claudeDocsModel: project.claude_docs_model || 'sonnet',
      codexModel: project.codex_model || '',
      claudeEffort: project.claude_effort || 'medium',
      claudeDocsEffort: project.claude_docs_effort || 'low',
      codexEffort: project.codex_effort || 'medium',
      verificationCommands: (project.verification_commands || []).join('\n'),
      maxConcurrentWorkers: project.max_concurrent_workers ?? 2,
      maxReviewAttempts: project.max_review_attempts ?? 5,
      autoCommit: project.git_policy?.autoCommit ?? true,
      autoPush: project.git_policy?.autoPush ?? true,
      autoApproveTaskGates:
        project.auto_approve_task_gates !== 0 && project.auto_approve_task_gates !== false,
      responseLanguage: project.response_language || 'auto',
    });
  }, [project?.id, project?.updated_at]);

  return (
    <>
      <div className="card" style={{ maxWidth: 720 }}>
      <h3>Project Settings — {project.name}</h3>
      <p className="muted">
        Repo: <code>{project.repo_path}</code>
      </p>
      <div className="grid-2">
        <div className="field">
          <label>Project Name</label>
          <input
            value={editProj.name}
            onChange={(e) => setEditProj({ ...editProj, name: e.target.value })}
          />
        </div>
        <div className="field">
          <label>Development Branch</label>
          <input
            value={editProj.devBranch}
            onChange={(e) => setEditProj({ ...editProj, devBranch: e.target.value })}
          />
        </div>
        <div className="field">
          <label>Claude Model (Architect / Plan / Review)</label>
          <select
            value={
              modelOptions.claude.some((m) => m.id === editProj.claudeModel)
                ? editProj.claudeModel
                : ''
            }
            onChange={(e) => setEditProj({ ...editProj, claudeModel: e.target.value })}
          >
            {modelOptions.claude.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>Claude Docs Model (Documentation Updates — Sonnet recommended)</label>
          <select
            value={
              modelOptions.claude.some((m) => m.id === editProj.claudeDocsModel)
                ? editProj.claudeDocsModel
                : 'sonnet'
            }
            onChange={(e) => setEditProj({ ...editProj, claudeDocsModel: e.target.value })}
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
            value={
              modelOptions.codex.some((m) => m.id === editProj.codexModel)
                ? editProj.codexModel
                : ''
            }
            onChange={(e) => setEditProj({ ...editProj, codexModel: e.target.value })}
          >
            {modelOptions.codex.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
          {editProj.codexModel &&
            !modelOptions.codex.some((m) => m.id === editProj.codexModel) && (
              <div className="muted" style={{ color: '#f85149', marginTop: 4 }}>
                Current saved value &quot;{editProj.codexModel}&quot; is not in the standard list —
                click Save Settings to switch to the selected dropdown model.
              </div>
            )}
        </div>
        <div className="field">
          <label>Claude Thinking / Effort Level</label>
          <select
            value={editProj.claudeEffort}
            onChange={(e) => setEditProj({ ...editProj, claudeEffort: e.target.value })}
          >
            <option value="low">Low (fast, fewer tokens)</option>
            <option value="medium">Medium (balanced)</option>
            <option value="high">High (deep reasoning)</option>
          </select>
        </div>
        <div className="field">
          <label>Claude Docs Thinking / Effort Level</label>
          <select
            value={editProj.claudeDocsEffort}
            onChange={(e) => setEditProj({ ...editProj, claudeDocsEffort: e.target.value })}
          >
            <option value="low">Low (recommended for docs)</option>
            <option value="medium">Medium</option>
            <option value="high">High</option>
          </select>
        </div>
        <div className="field">
          <label>Codex Thinking / Reasoning Effort Level</label>
          <select
            value={editProj.codexEffort}
            onChange={(e) => setEditProj({ ...editProj, codexEffort: e.target.value })}
          >
            <option value="low">Low (fast)</option>
            <option value="medium">Medium (balanced)</option>
            <option value="high">High (complex tasks)</option>
          </select>
        </div>
        <div className="field">
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 4 }}>
            <label style={{ marginBottom: 0 }}>Verification Commands (one per line)</label>
            <button
              type="button"
              disabled={busy}
              style={{ padding: '2px 8px', fontSize: 11.5 }}
              onClick={() =>
                runAction(async () => {
                  const res = await detectProjectVerificationCommands(project.id);
                  if (res.commands.length > 0) {
                    setEditProj((prev) => ({
                      ...prev,
                      verificationCommands: res.commands.join('\n'),
                    }));
                    setBannerSuccess(
                      `Detected stacks: ${res.stacks.join(', ')} — filled ${res.commands.length} verification command(s). Click Save Settings to apply.`,
                    );
                  } else {
                    setBannerSuccess('No standard test/build commands were auto-detected.');
                  }
                })
              }
            >
              ✨ Auto-Detect from Repo
            </button>
          </div>
          <textarea
            rows={4}
            value={editProj.verificationCommands}
            onChange={(e) => setEditProj({ ...editProj, verificationCommands: e.target.value })}
          />
        </div>
        <div className="field">
          <label>Max Concurrent Codex Workers</label>
          <input
            type="number"
            min={1}
            max={16}
            value={editProj.maxConcurrentWorkers}
            onChange={(e) =>
              setEditProj({ ...editProj, maxConcurrentWorkers: Number(e.target.value) })
            }
          />
          <label style={{ marginTop: 8 }}>Max Review Attempts</label>
          <input
            type="number"
            min={1}
            max={20}
            value={editProj.maxReviewAttempts}
            onChange={(e) =>
              setEditProj({ ...editProj, maxReviewAttempts: Number(e.target.value) })
            }
          />
        </div>
      </div>
      <div className="row" style={{ marginBottom: 12 }}>
        <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <input
            type="checkbox"
            style={{ width: 'auto' }}
            checked={editProj.autoCommit}
            onChange={(e) => setEditProj({ ...editProj, autoCommit: e.target.checked })}
          />
          Auto Commit
        </label>
        <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <input
            type="checkbox"
            style={{ width: 'auto' }}
            checked={editProj.autoPush}
            onChange={(e) => setEditProj({ ...editProj, autoPush: e.target.checked })}
          />
          Auto Push
        </label>
        <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <input
            type="checkbox"
            style={{ width: 'auto' }}
            checked={editProj.autoApproveTaskGates}
            onChange={(e) =>
              setEditProj({ ...editProj, autoApproveTaskGates: e.target.checked })
            }
          />
          Skip Pre-Task Approval Gates (Full Autonomous)
        </label>
      </div>
      <button
        className="primary"
        disabled={busy}
        onClick={() =>
          runAction(async () => {
            setBannerSuccess('');
            const safeClaude = modelOptions.claude.some((m) => m.id === editProj.claudeModel)
              ? editProj.claudeModel
              : '';
            const safeCodex = modelOptions.codex.some((m) => m.id === editProj.codexModel)
              ? editProj.codexModel
              : '';
            await updateProjectSettings(project.id, {
              name: editProj.name,
              devBranch: editProj.devBranch,
              claudeModel: safeClaude || null,
              claudeDocsModel: editProj.claudeDocsModel || 'sonnet',
              codexModel: safeCodex || null,
              claudeEffort: editProj.claudeEffort,
              claudeDocsEffort: editProj.claudeDocsEffort,
              codexEffort: editProj.codexEffort,
              maxConcurrentWorkers: editProj.maxConcurrentWorkers,
              maxReviewAttempts: editProj.maxReviewAttempts,
              verificationCommands: editProj.verificationCommands
                .split('\n')
                .map((s) => s.trim())
                .filter(Boolean),
              gitPolicy: {
                ...(project.git_policy || {}),
                autoCommit: editProj.autoCommit,
                autoPush: editProj.autoPush,
              },
              autoApproveTaskGates: editProj.autoApproveTaskGates,
              responseLanguage: editProj.responseLanguage,
            });
            setBannerSuccess('Project settings saved.');
          })
        }
      >
        Save Settings
      </button>
      </div>

      <ProjectCostBudgetCard
        project={project}
        busy={busy}
        runAction={runAction}
        setBannerSuccess={setBannerSuccess}
      />

      <DynamicProjectSettingsCard
        projectId={project.id}
        projectName={project.name}
        setBannerSuccess={setBannerSuccess}
      />

      <ProjectTelegramAccessCard
        projectId={project.id}
        projectName={project.name}
        onOpenGlobalTelegram={onOpenGlobalTelegram}
        setBannerSuccess={setBannerSuccess}
      />
    </>
  );
}
