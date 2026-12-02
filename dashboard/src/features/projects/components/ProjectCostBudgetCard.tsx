import { useEffect, useState } from 'react';
import {
  type AgentProviderId,
  getAvailableModels,
  getProjectCosts,
  getProvidersHealth,
  type ModelOption,
  type ProjectCostSummary,
} from '../../system/api/systemApi';
import { updateProjectSettings } from '../api/projectsApi';

export interface ProjectCostBudgetCardProps {
  project: any;
  busy: boolean;
  runAction: (fn: () => Promise<void>) => Promise<void>;
  setBannerSuccess: (msg: string) => void;
}

const PROVIDER_OPTIONS: Array<{ id: AgentProviderId; label: string }> = [
  { id: 'claude', label: 'Claude Code' },
  { id: 'codex', label: 'OpenAI Codex' },
  { id: 'gemini', label: 'Google Gemini CLI' },
  { id: 'antigravity', label: 'Google Antigravity (agy)' },
  { id: 'opencode', label: 'OpenCode (Multi-Provider)' },
];

export function ProjectCostBudgetCard({
  project,
  busy,
  runAction,
  setBannerSuccess,
}: ProjectCostBudgetCardProps) {
  const [costs, setCosts] = useState<ProjectCostSummary | null>(null);
  const [providerOptions, setProviderOptions] = useState(PROVIDER_OPTIONS);
  const [modelsByProvider, setModelsByProvider] = useState<Record<string, ModelOption[]>>({});
  const [architectProvider, setArchitectProvider] = useState<AgentProviderId>(
    project.architect_provider || 'claude',
  );
  const [implementerProvider, setImplementerProvider] = useState<AgentProviderId>(
    project.implementer_provider || 'codex',
  );
  const [reviewerProvider, setReviewerProvider] = useState<AgentProviderId>(
    project.reviewer_provider || 'claude',
  );
  const [docsProvider, setDocsProvider] = useState<AgentProviderId>(
    project.docs_provider || 'claude',
  );
  const [architectModel, setArchitectModel] = useState<string>(
    project.architect_model ?? project.claude_model ?? '',
  );
  const [implementerModel, setImplementerModel] = useState<string>(
    project.implementer_model ?? project.codex_model ?? '',
  );
  const [reviewerModel, setReviewerModel] = useState<string>(
    project.reviewer_model ?? project.claude_model ?? '',
  );
  const [docsModel, setDocsModel] = useState<string>(
    project.docs_model ?? project.claude_docs_model ?? '',
  );
  const [budgetLimitUsd, setBudgetLimitUsd] = useState<string>(
    project.budget_limit_usd ? String(project.budget_limit_usd) : '',
  );
  const [budgetCheckpointUsd, setBudgetCheckpointUsd] = useState<string>(
    project.budget_checkpoint_usd ? String(project.budget_checkpoint_usd) : '',
  );

  useEffect(() => {
    setArchitectProvider(project.architect_provider || 'claude');
    setImplementerProvider(project.implementer_provider || 'codex');
    setReviewerProvider(project.reviewer_provider || 'claude');
    setDocsProvider(project.docs_provider || 'claude');
    setArchitectModel(project.architect_model ?? project.claude_model ?? '');
    setImplementerModel(project.implementer_model ?? project.codex_model ?? '');
    setReviewerModel(project.reviewer_model ?? project.claude_model ?? '');
    setDocsModel(project.docs_model ?? project.claude_docs_model ?? '');
    setBudgetLimitUsd(project.budget_limit_usd ? String(project.budget_limit_usd) : '');
    setBudgetCheckpointUsd(
      project.budget_checkpoint_usd ? String(project.budget_checkpoint_usd) : '',
    );
    getProjectCosts(project.id)
      .then(setCosts)
      .catch(() => {});
    getProvidersHealth()
      .then((res) => {
        if (res.providers?.length) {
          setProviderOptions(res.providers.map((p) => ({ id: p.id, label: p.displayName })));
        }
      })
      .catch(() => {});
    getAvailableModels()
      .then((m) => setModelsByProvider(m || {}))
      .catch(() => {});
  }, [
    project.id,
    project.architect_provider,
    project.implementer_provider,
    project.reviewer_provider,
    project.docs_provider,
    project.architect_model,
    project.implementer_model,
    project.reviewer_model,
    project.docs_model,
    project.budget_limit_usd,
    project.budget_checkpoint_usd,
  ]);

  const pct =
    costs && costs.budgetLimitUsd && costs.budgetLimitUsd > 0
      ? Math.min(100, (costs.totalCostUsd / costs.budgetLimitUsd) * 100)
      : null;

  return (
    <div className="card">
      <h3 style={{ marginTop: 0 }}>Role-Based Agent Routing &amp; API Cost Guardrails</h3>
      <p className="muted" style={{ marginTop: 0 }}>
        Assign any installed CLI provider to each role (mix &amp; match or run single-agent), and
        protect API balances with hard spend limits and pause checkpoints.
      </p>

      <div className="grid-2" style={{ marginBottom: 12 }}>
        {(
          [
            {
              title: 'Architect (Refine & Plan)',
              provider: architectProvider,
              setProvider: (v: AgentProviderId) => {
                setArchitectProvider(v);
                setArchitectModel('');
              },
              model: architectModel,
              setModel: setArchitectModel,
            },
            {
              title: 'Implementer (Code & Fix)',
              provider: implementerProvider,
              setProvider: (v: AgentProviderId) => {
                setImplementerProvider(v);
                setImplementerModel('');
              },
              model: implementerModel,
              setModel: setImplementerModel,
            },
            {
              title: 'Reviewer (Code Review)',
              provider: reviewerProvider,
              setProvider: (v: AgentProviderId) => {
                setReviewerProvider(v);
                setReviewerModel('');
              },
              model: reviewerModel,
              setModel: setReviewerModel,
            },
            {
              title: 'Docs Writer (Documentation)',
              provider: docsProvider,
              setProvider: (v: AgentProviderId) => {
                setDocsProvider(v);
                setDocsModel('');
              },
              model: docsModel,
              setModel: setDocsModel,
            },
          ] as const
        ).map((role) => {
          const opts = modelsByProvider[role.provider] || [
            { id: '', label: 'CLI Default (Recommended)' },
          ];
          const hasCurrent = !role.model || opts.some((o) => o.id === role.model);
          return (
            <div key={role.title} className="field">
              <label>{role.title}</label>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                <select
                  value={role.provider}
                  onChange={(e) => role.setProvider(e.target.value as AgentProviderId)}
                >
                  {providerOptions.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
                <select
                  value={role.model}
                  onChange={(e) => role.setModel(e.target.value)}
                >
                  {opts.map((m) => (
                    <option key={m.id || '__default'} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                  {!hasCurrent && (
                    <option value={role.model}>{role.model} (configured)</option>
                  )}
                </select>
              </div>
            </div>
          );
        })}
      </div>

      <div className="grid-2" style={{ marginBottom: 12 }}>
        <div className="field">
          <label>Hard Budget Limit ($ USD — leave empty for unlimited)</label>
          <input
            type="number"
            min={0}
            step="0.5"
            placeholder="e.g. 25"
            value={budgetLimitUsd}
            onChange={(e) => setBudgetLimitUsd(e.target.value)}
          />
          <div className="muted" style={{ fontSize: 11.5, marginTop: 4 }}>
            Automatically pauses the entire project when cumulative spend reaches this amount.
          </div>
        </div>
        <div className="field">
          <label>Pause &amp; Ask Checkpoint every ($ USD — optional)</label>
          <input
            type="number"
            min={0}
            step="0.5"
            placeholder="e.g. 5"
            value={budgetCheckpointUsd}
            onChange={(e) => setBudgetCheckpointUsd(e.target.value)}
          />
          <div className="muted" style={{ fontSize: 11.5, marginTop: 4 }}>
            Pauses and asks you on Telegram &amp; Dashboard before spending the next interval.
          </div>
        </div>
      </div>

      <button
        type="button"
        className="primary"
        disabled={busy}
        style={{ marginBottom: 16 }}
        onClick={() =>
          runAction(async () => {
            await updateProjectSettings(project.id, {
              architectProvider,
              implementerProvider,
              reviewerProvider,
              docsProvider,
              architectModel: architectModel || null,
              implementerModel: implementerModel || null,
              reviewerModel: reviewerModel || null,
              docsModel: docsModel || null,
              budgetLimitUsd: budgetLimitUsd.trim() ? Number(budgetLimitUsd) : null,
              budgetCheckpointUsd: budgetCheckpointUsd.trim() ? Number(budgetCheckpointUsd) : null,
            });
            const refreshed = await getProjectCosts(project.id);
            setCosts(refreshed);
            setBannerSuccess('Role routing & budget guardrails saved.');
          })
        }
      >
        Save Routing &amp; Budget Guardrails
      </button>

      {costs && (
        <div className="card" style={{ background: 'var(--bg-elevated)', marginBottom: 0 }}>
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
            <strong>💰 Live Project Cost &amp; Token Breakdown</strong>
            <span className="badge info">
              Total: ${costs.totalCostUsd.toFixed(4)} ({costs.totalTokens.toLocaleString()} tokens)
            </span>
          </div>

          {pct !== null && (
            <div style={{ marginBottom: 12 }}>
              <div className="row" style={{ justifyContent: 'space-between', fontSize: 12, marginBottom: 4 }}>
                <span>Budget Usage: ${costs.totalCostUsd.toFixed(2)} / ${costs.budgetLimitUsd?.toFixed(2)}</span>
                <span>Remaining: ${costs.remainingBudgetUsd?.toFixed(2)}</span>
              </div>
              <div style={{ height: 8, background: 'rgba(148,163,184,0.2)', borderRadius: 4, overflow: 'hidden' }}>
                <div
                  style={{
                    width: `${pct}%`,
                    height: '100%',
                    background: pct >= 90 ? 'var(--red)' : pct >= 70 ? 'var(--yellow)' : 'var(--green)',
                  }}
                />
              </div>
            </div>
          )}

          <div className="grid-2">
            <div>
              <div className="muted" style={{ fontSize: 12, marginBottom: 4 }}>
                By Milestone
              </div>
              {costs.byMilestone.length === 0 ? (
                <div className="muted" style={{ fontSize: 12 }}>No executions yet.</div>
              ) : (
                <table>
                  <thead>
                    <tr>
                      <th>Milestone</th>
                      <th>Cost</th>
                      <th>Tokens</th>
                    </tr>
                  </thead>
                  <tbody>
                    {costs.byMilestone.map((m) => (
                      <tr key={m.milestone}>
                        <td>{m.milestone}</td>
                        <td>${m.costUsd.toFixed(4)}</td>
                        <td className="muted">{m.totalTokens.toLocaleString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            <div>
              <div className="muted" style={{ fontSize: 12, marginBottom: 4 }}>
                By Provider
              </div>
              {costs.byProvider.length === 0 ? (
                <div className="muted" style={{ fontSize: 12 }}>No executions yet.</div>
              ) : (
                <table>
                  <thead>
                    <tr>
                      <th>Provider</th>
                      <th>Cost</th>
                      <th>Runs</th>
                    </tr>
                  </thead>
                  <tbody>
                    {costs.byProvider.map((p) => (
                      <tr key={p.provider}>
                        <td><code>{p.provider}</code></td>
                        <td>${p.costUsd.toFixed(4)}</td>
                        <td className="muted">{p.executions}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>

          {costs.byTask.length > 0 && (
            <div style={{ marginTop: 12 }}>
              <div className="muted" style={{ fontSize: 12, marginBottom: 4 }}>
                Top Tasks by Cost
              </div>
              <table>
                <thead>
                  <tr>
                    <th>Task</th>
                    <th>Milestone</th>
                    <th>Cost</th>
                    <th>Tokens</th>
                  </tr>
                </thead>
                <tbody>
                  {costs.byTask.slice(0, 10).map((t) => (
                    <tr key={t.taskId}>
                      <td>
                        <strong>{t.taskKey}</strong> — {t.title}
                      </td>
                      <td className="muted">{t.milestone}</td>
                      <td>${t.costUsd.toFixed(4)}</td>
                      <td className="muted">{t.totalTokens.toLocaleString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
