import { useState } from 'react';

export interface ModelStat {
  model: string;
  agent: string;
  runs: number;
  durationMs: number;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

export interface ProjectAnalytics {
  totals: {
    runs: number;
    durationMs: number;
    inputTokens: number;
    uncachedInputTokens?: number;
    outputTokens: number;
    cachedTokens: number;
    totalTokens: number;
    costUsd: number;
    cacheHitPct?: number;
  };
  byAgent: Array<{
    agent: string;
    runs: number;
    durationMs: number;
    totalTokens: number;
    costUsd: number;
  }>;
  byModel: ModelStat[];
  byMilestone: Array<{
    milestone: string;
    runs: number;
    durationMs: number;
    totalTokens: number;
    costUsd: number;
    models: ModelStat[];
  }>;
  byTask: Array<{
    taskKey: string;
    taskTitle: string;
    milestone: string;
    runs: number;
    durationMs: number;
    totalTokens: number;
    costUsd: number;
    models: ModelStat[];
  }>;
}

function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function fmtDuration(ms: number): string {
  const sec = Math.round(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  if (min < 60) return `${min}m ${rem}s`;
  const hr = Math.floor(min / 60);
  return `${hr}h ${min % 60}m`;
}

function fmtUsd(usd: number): string {
  return `$${usd.toFixed(2)}`;
}

function shortModelName(model: string): string {
  return model.replace(/^claude-/, '');
}

export function AnalyticsPanel({
  projectName,
  analytics,
  onRefresh,
}: {
  projectName: string;
  analytics: ProjectAnalytics | null;
  onRefresh: () => void;
}) {
  const [chartMode, setChartMode] = useState<'cost' | 'tokens'>('cost');

  if (!analytics) {
    return (
      <div className="card">
        <p className="muted">Loading analytics...</p>
      </div>
    );
  }

  const { totals, byAgent, byModel, byMilestone, byTask } = analytics;
  const maxTaskVal = Math.max(
    0.0001,
    ...byTask.map((t) => (chartMode === 'cost' ? t.costUsd : t.totalTokens)),
  );
  const maxModelVal = Math.max(
    0.0001,
    ...byModel.map((m) => (chartMode === 'cost' ? m.costUsd : m.totalTokens)),
  );

  return (
    <div>
      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
          <div>
            <h2 style={{ margin: 0 }}>Token, Duration &amp; Cost Report — {projectName}</h2>
            <div className="muted">
              Per-task, per-milestone, per-model, and per-agent breakdown (cost shows equivalent API list value).
            </div>
          </div>
          <div className="row" style={{ gap: 6 }}>
            <button
              className={chartMode === 'cost' ? 'primary' : ''}
              onClick={() => setChartMode('cost')}
            >
              Chart: Cost ($)
            </button>
            <button
              className={chartMode === 'tokens' ? 'primary' : ''}
              onClick={() => setChartMode('tokens')}
            >
              Chart: Tokens
            </button>
            <button onClick={onRefresh}>Refresh</button>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10 }}>
          <div className="card" style={{ margin: 0, background: '#0d1117' }}>
            <div className="muted">Estimated Equivalent Cost</div>
            <div style={{ fontSize: 22, fontWeight: 700, color: '#3fb950' }}>
              {fmtUsd(totals.costUsd)}
            </div>
          </div>
          <div className="card" style={{ margin: 0, background: '#0d1117' }}>
            <div className="muted">Total Tokens (deduped)</div>
            <div style={{ fontSize: 22, fontWeight: 700, color: '#58a6ff' }}>
              {fmtTokens(totals.totalTokens)}
            </div>
            <div className="muted" style={{ fontSize: 11 }}>
              new in: <strong>{fmtTokens(totals.uncachedInputTokens ?? totals.inputTokens)}</strong> | cached:{' '}
              {fmtTokens(totals.cachedTokens)}
              {typeof totals.cacheHitPct === 'number' ? ` (${totals.cacheHitPct}%)` : ''} | out:{' '}
              <strong>{fmtTokens(totals.outputTokens)}</strong>
            </div>
          </div>
          <div className="card" style={{ margin: 0, background: '#0d1117' }}>
            <div className="muted">Total Execution Time</div>
            <div style={{ fontSize: 22, fontWeight: 700, color: '#bc8cff' }}>
              {fmtDuration(totals.durationMs)}
            </div>
          </div>
          <div className="card" style={{ margin: 0, background: '#0d1117' }}>
            <div className="muted">Total Agent Runs</div>
            <div style={{ fontSize: 22, fontWeight: 700 }}>{totals.runs}</div>
          </div>
        </div>
      </div>

      {/* Cost / Token Bar Charts */}
      <div className="grid-2">
        <div className="card">
          <h4>{chartMode === 'cost' ? 'Equivalent Cost ($) per Subtask' : 'Tokens per Subtask'}</h4>
          {byTask.length === 0 ? (
            <p className="muted">No task executions yet.</p>
          ) : (
            <div style={{ display: 'grid', gap: 8 }}>
              {byTask.map((t) => {
                const val = chartMode === 'cost' ? t.costUsd : t.totalTokens;
                const pct = Math.max(2, Math.round((val / maxTaskVal) * 100));
                return (
                  <div key={t.taskKey}>
                    <div className="row" style={{ justifyContent: 'space-between', fontSize: 12 }}>
                      <strong>{t.taskKey}</strong>
                      <span>
                        {chartMode === 'cost' ? fmtUsd(t.costUsd) : fmtTokens(t.totalTokens)}{' '}
                        <span className="muted">({fmtDuration(t.durationMs)})</span>
                      </span>
                    </div>
                    <div style={{ background: '#21262d', borderRadius: 4, height: 10, overflow: 'hidden', marginTop: 3 }}>
                      <div
                        style={{
                          width: `${pct}%`,
                          height: '100%',
                          background: 'linear-gradient(90deg, #1f6feb, #bc8cff)',
                        }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="card">
          <h4>{chartMode === 'cost' ? 'Equivalent Cost ($) by Model' : 'Tokens by Model'}</h4>
          {byModel.length === 0 ? (
            <p className="muted">No model usage recorded yet.</p>
          ) : (
            <div style={{ display: 'grid', gap: 8 }}>
              {byModel.map((m) => {
                const val = chartMode === 'cost' ? m.costUsd : m.totalTokens;
                const pct = Math.max(2, Math.round((val / maxModelVal) * 100));
                return (
                  <div key={`${m.agent}-${m.model}`}>
                    <div className="row" style={{ justifyContent: 'space-between', fontSize: 12 }}>
                      <div>
                        <span className={`badge ${m.agent === 'claude' ? 'purple' : 'info'}`} style={{ marginRight: 6 }}>
                          {m.agent}
                        </span>
                        <strong>{shortModelName(m.model)}</strong>
                      </div>
                      <span>
                        {chartMode === 'cost' ? fmtUsd(m.costUsd) : fmtTokens(m.totalTokens)}{' '}
                        <span className="muted">({m.runs} runs, {fmtDuration(m.durationMs)})</span>
                      </span>
                    </div>
                    <div style={{ background: '#21262d', borderRadius: 4, height: 10, overflow: 'hidden', marginTop: 3 }}>
                      <div
                        style={{
                          width: `${pct}%`,
                          height: '100%',
                          background: m.agent === 'claude' ? '#bc8cff' : '#3fb950',
                        }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* By Milestone Table */}
      <div className="card">
        <h4>By Milestone (Aggregated)</h4>
        <table>
          <thead>
            <tr>
              <th>Milestone</th>
              <th>Runs</th>
              <th>Duration</th>
              <th>Total Tokens</th>
              <th>Per-Model Breakdown</th>
              <th>Est. Cost</th>
            </tr>
          </thead>
          <tbody>
            {byMilestone.map((ms) => (
              <tr key={ms.milestone}>
                <td><strong>{ms.milestone}</strong></td>
                <td>{ms.runs}</td>
                <td>{fmtDuration(ms.durationMs)}</td>
                <td>{fmtTokens(ms.totalTokens)}</td>
                <td>
                  <div className="row" style={{ gap: 4 }}>
                    {ms.models.map((m) => (
                      <span
                        key={m.model}
                        className={`badge ${m.agent === 'claude' ? 'purple' : 'info'}`}
                      >
                        {fmtTokens(m.totalTokens)} {shortModelName(m.model)}
                      </span>
                    ))}
                  </div>
                </td>
                <td><strong>{fmtUsd(ms.costUsd)}</strong></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* By Subtask Table */}
      <div className="card">
        <h4>By Subtask (Per-Model Token &amp; Cost Breakdown)</h4>
        <table>
          <thead>
            <tr>
              <th>Task</th>
              <th>Milestone</th>
              <th>Runs</th>
              <th>Duration</th>
              <th>Models Used</th>
              <th>Total Tokens</th>
              <th>Est. Cost</th>
            </tr>
          </thead>
          <tbody>
            {byTask.map((tk) => (
              <tr key={tk.taskKey}>
                <td>
                  <strong>{tk.taskKey}</strong>
                  <div className="muted">{tk.taskTitle}</div>
                </td>
                <td>{tk.milestone}</td>
                <td>{tk.runs}</td>
                <td>{fmtDuration(tk.durationMs)}</td>
                <td>
                  <div className="row" style={{ gap: 4 }}>
                    {tk.models.map((m) => (
                      <span
                        key={m.model}
                        className={`badge ${m.agent === 'claude' ? 'purple' : 'info'}`}
                      >
                        {fmtTokens(m.totalTokens)} {shortModelName(m.model)}
                      </span>
                    ))}
                  </div>
                </td>
                <td>{fmtTokens(tk.totalTokens)}</td>
                <td><strong>{fmtUsd(tk.costUsd)}</strong></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* By Agent Table */}
      <div className="card">
        <h4>By Agent (Claude vs Codex)</h4>
        <table>
          <thead>
            <tr>
              <th>Agent</th>
              <th>Runs</th>
              <th>Total Duration</th>
              <th>Total Tokens</th>
              <th>Est. Equivalent Cost</th>
            </tr>
          </thead>
          <tbody>
            {byAgent.map((a) => (
              <tr key={a.agent}>
                <td>
                  <span className={`badge ${a.agent === 'claude' ? 'purple' : 'info'}`}>
                    {a.agent.toUpperCase()}
                  </span>
                </td>
                <td>{a.runs}</td>
                <td>{fmtDuration(a.durationMs)}</td>
                <td>{fmtTokens(a.totalTokens)}</td>
                <td><strong>{fmtUsd(a.costUsd)}</strong></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
