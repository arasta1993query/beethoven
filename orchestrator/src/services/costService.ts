import { query } from '../db/pool.js';

export interface MilestoneCostRow {
  milestone: string;
  costUsd: number;
  totalTokens: number;
  executions: number;
  taskCount: number;
}

export interface TaskCostRow {
  taskId: string;
  taskKey: string;
  title: string;
  milestone: string;
  status: string;
  costUsd: number;
  totalTokens: number;
  executions: number;
}

export interface ProviderCostRow {
  provider: string;
  costUsd: number;
  totalTokens: number;
  executions: number;
}

export interface ProjectCostSummary {
  projectId: string;
  totalCostUsd: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCachedTokens: number;
  totalTokens: number;
  executionCount: number;
  budgetLimitUsd: number | null;
  budgetCheckpointUsd: number | null;
  budgetLastCheckpointUsd: number;
  remainingBudgetUsd: number | null;
  byMilestone: MilestoneCostRow[];
  byTask: TaskCostRow[];
  byProvider: ProviderCostRow[];
}

export interface BudgetEvaluation {
  action: 'ok' | 'hard_stop' | 'checkpoint_pause';
  totalCostUsd: number;
  limitUsd: number | null;
  checkpointUsd: number | null;
  lastCheckpointUsd: number;
}

export async function getProjectCostSummary(projectId: string): Promise<ProjectCostSummary> {
  const [projRes, totalsRes, milestoneRes, taskRes, providerRes] = await Promise.all([
    query<{
      budget_limit_usd: number | null;
      budget_checkpoint_usd: number | null;
      budget_last_checkpoint_usd: number | null;
    }>(
      `SELECT budget_limit_usd, budget_checkpoint_usd, budget_last_checkpoint_usd
       FROM projects WHERE id = $1`,
      [projectId],
    ),
    query<{
      total_cost: number;
      input_tokens: number;
      output_tokens: number;
      cached_tokens: number;
      total_tokens: number;
      exec_count: number;
    }>(
      `SELECT
         COALESCE(SUM(cost_usd), 0) AS total_cost,
         COALESCE(SUM(input_tokens), 0) AS input_tokens,
         COALESCE(SUM(output_tokens), 0) AS output_tokens,
         COALESCE(SUM(cached_tokens), 0) AS cached_tokens,
         COALESCE(SUM(total_tokens), 0) AS total_tokens,
         COUNT(*) AS exec_count
       FROM agent_executions
       WHERE project_id = $1`,
      [projectId],
    ),
    query<{
      milestone: string;
      cost_usd: number;
      total_tokens: number;
      executions: number;
      task_count: number;
    }>(
      `SELECT
         COALESCE(t.milestone, 'Planning / General') AS milestone,
         COALESCE(SUM(e.cost_usd), 0) AS cost_usd,
         COALESCE(SUM(e.total_tokens), 0) AS total_tokens,
         COUNT(e.id) AS executions,
         COUNT(DISTINCT e.task_id) AS task_count
       FROM agent_executions e
       LEFT JOIN tasks t ON t.id = e.task_id
       WHERE e.project_id = $1
       GROUP BY COALESCE(t.milestone, 'Planning / General')
       ORDER BY cost_usd DESC`,
      [projectId],
    ),
    query<{
      task_id: string;
      task_key: string;
      title: string;
      milestone: string;
      status: string;
      cost_usd: number;
      total_tokens: number;
      executions: number;
    }>(
      `SELECT
         t.id AS task_id,
         t.task_key,
         t.title,
         t.milestone,
         t.status,
         COALESCE(SUM(e.cost_usd), 0) AS cost_usd,
         COALESCE(SUM(e.total_tokens), 0) AS total_tokens,
         COUNT(e.id) AS executions
       FROM tasks t
       LEFT JOIN agent_executions e ON e.task_id = t.id
       WHERE t.project_id = $1
       GROUP BY t.id
       HAVING COUNT(e.id) > 0
       ORDER BY cost_usd DESC
       LIMIT 30`,
      [projectId],
    ),
    query<{
      provider: string;
      cost_usd: number;
      total_tokens: number;
      executions: number;
    }>(
      `SELECT
         COALESCE(provider, agent_type) AS provider,
         COALESCE(SUM(cost_usd), 0) AS cost_usd,
         COALESCE(SUM(total_tokens), 0) AS total_tokens,
         COUNT(*) AS executions
       FROM agent_executions
       WHERE project_id = $1
       GROUP BY COALESCE(provider, agent_type)
       ORDER BY cost_usd DESC`,
      [projectId],
    ),
  ]);

  const proj = projRes.rows[0];
  const totals = totalsRes.rows[0];
  const totalCostUsd = Number(Number(totals?.total_cost || 0).toFixed(6));
  const budgetLimitUsd =
    typeof proj?.budget_limit_usd === 'number' && proj.budget_limit_usd > 0
      ? proj.budget_limit_usd
      : null;
  const budgetCheckpointUsd =
    typeof proj?.budget_checkpoint_usd === 'number' && proj.budget_checkpoint_usd > 0
      ? proj.budget_checkpoint_usd
      : null;
  const budgetLastCheckpointUsd = Number(proj?.budget_last_checkpoint_usd || 0);
  const remainingBudgetUsd =
    budgetLimitUsd !== null ? Number(Math.max(0, budgetLimitUsd - totalCostUsd).toFixed(6)) : null;

  return {
    projectId,
    totalCostUsd,
    totalInputTokens: Number(totals?.input_tokens || 0),
    totalOutputTokens: Number(totals?.output_tokens || 0),
    totalCachedTokens: Number(totals?.cached_tokens || 0),
    totalTokens: Number(totals?.total_tokens || 0),
    executionCount: Number(totals?.exec_count || 0),
    budgetLimitUsd,
    budgetCheckpointUsd,
    budgetLastCheckpointUsd,
    remainingBudgetUsd,
    byMilestone: milestoneRes.rows.map((r) => ({
      milestone: r.milestone,
      costUsd: Number(Number(r.cost_usd || 0).toFixed(6)),
      totalTokens: Number(r.total_tokens || 0),
      executions: Number(r.executions || 0),
      taskCount: Number(r.task_count || 0),
    })),
    byTask: taskRes.rows.map((r) => ({
      taskId: r.task_id,
      taskKey: r.task_key,
      title: r.title,
      milestone: r.milestone,
      status: r.status,
      costUsd: Number(Number(r.cost_usd || 0).toFixed(6)),
      totalTokens: Number(r.total_tokens || 0),
      executions: Number(r.executions || 0),
    })),
    byProvider: providerRes.rows.map((r) => ({
      provider: r.provider,
      costUsd: Number(Number(r.cost_usd || 0).toFixed(6)),
      totalTokens: Number(r.total_tokens || 0),
      executions: Number(r.executions || 0),
    })),
  };
}

export async function evaluateProjectBudget(projectId: string): Promise<BudgetEvaluation> {
  const [projRes, spendRes] = await Promise.all([
    query<{
      budget_limit_usd: number | null;
      budget_checkpoint_usd: number | null;
      budget_last_checkpoint_usd: number | null;
    }>(
      `SELECT budget_limit_usd, budget_checkpoint_usd, budget_last_checkpoint_usd
       FROM projects WHERE id = $1`,
      [projectId],
    ),
    query<{ total_cost: number }>(
      `SELECT COALESCE(SUM(cost_usd), 0) AS total_cost FROM agent_executions WHERE project_id = $1`,
      [projectId],
    ),
  ]);

  const proj = projRes.rows[0];
  const totalCostUsd = Number(Number(spendRes.rows[0]?.total_cost || 0).toFixed(6));
  const limitUsd =
    typeof proj?.budget_limit_usd === 'number' && proj.budget_limit_usd > 0
      ? proj.budget_limit_usd
      : null;
  const checkpointUsd =
    typeof proj?.budget_checkpoint_usd === 'number' && proj.budget_checkpoint_usd > 0
      ? proj.budget_checkpoint_usd
      : null;
  const lastCheckpointUsd = Number(proj?.budget_last_checkpoint_usd || 0);

  if (limitUsd !== null && totalCostUsd >= limitUsd) {
    return { action: 'hard_stop', totalCostUsd, limitUsd, checkpointUsd, lastCheckpointUsd };
  }

  if (checkpointUsd !== null && totalCostUsd - lastCheckpointUsd >= checkpointUsd) {
    return { action: 'checkpoint_pause', totalCostUsd, limitUsd, checkpointUsd, lastCheckpointUsd };
  }

  return { action: 'ok', totalCostUsd, limitUsd, checkpointUsd, lastCheckpointUsd };
}

export async function advanceBudgetCheckpoint(
  projectId: string,
  spentUsd?: number,
): Promise<void> {
  let target = spentUsd;
  if (typeof target !== 'number' || Number.isNaN(target)) {
    const spendRes = await query<{ total_cost: number }>(
      `SELECT COALESCE(SUM(cost_usd), 0) AS total_cost FROM agent_executions WHERE project_id = $1`,
      [projectId],
    );
    target = Number(spendRes.rows[0]?.total_cost || 0);
  }
  await query(
    `UPDATE projects SET budget_last_checkpoint_usd = $1, updated_at = NOW() WHERE id = $2`,
    [Number(target.toFixed(6)), projectId],
  );
}
