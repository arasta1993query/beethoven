import crypto from 'node:crypto';
import { ClaudeCliAdapter } from '../adapters/claudeAdapter.js';
import { CodexCliAdapter } from '../adapters/codexAdapter.js';
import {
  type AgentProviderId,
  AgentProviderRegistry,
  normalizeProviderId,
} from '../adapters/providerRegistry.js';
import type {
  AgentExecutionResult,
  IClaudeAdapter,
  ICodexAdapter,
} from '../adapters/types.js';
import {
  advanceBudgetCheckpoint,
  evaluateProjectBudget,
} from '../services/costService.js';
import {
  buildProviderDiscoveryPrompt,
  discoverProviderProfileWithAdapter,
  getProviderProfile,
} from '../services/providerProfileService.js';
import {
  detectCliFlagDriftError,
  dismissProviderDrift,
  markProviderDrift,
  repairProviderProfileWithAdapter,
  runProfileDryRun,
} from '../services/providerDriftService.js';
import {
  checkAllProviderUpdates,
  runProviderCliUpdate,
} from '../services/providerUpdateService.js';
import { getModelsForProvider } from '../services/providerModelService.js';
import { config } from '../config/env.js';
import { query, withTransaction } from '../db/pool.js';
import { gitService } from '../git/gitService.js';
import { notificationService } from '../notifications/notificationService.js';
import {
  DOCS_UPDATE_JSON_SCHEMA,
  DocsUpdateOutputSchema,
  type GitPolicy,
  GitPolicySchema,
  PLAN_JSON_SCHEMA,
  PlanOutputSchema,
  REVIEW_JSON_SCHEMA,
  ReviewOutputSchema,
  ROADMAP_JSON_SCHEMA,
  RoadmapOutputSchema,
  type TaskDefinition,
} from '../schemas/contracts.js';
import { saveExecutionLogFile } from '../services/executionLogStore.js';
import { issueBrokerToken, revokeBrokerToken } from '../services/brokerService.js';
import { getAgentCapabilitiesContext } from '../services/projectSettingsService.js';
import { eventBus, logger } from '../services/logger.js';
import { extractUsageMetrics } from '../services/metricsExtractor.js';
import { processRegistry } from '../services/processRegistry.js';
import {
  CLAUDE_ARCHITECT_SYSTEM_PROMPT,
  buildClaudeDocsUpdatePrompt,
  buildClaudeReviewPrompt,
  buildCodexFixPrompt,
  buildCodexImplementationPrompt,
  buildLanguageDirective,
  buildMultiMilestonePlanningPrompt,
  buildPlanningPrompt,
  buildRefinementPrompt,
  buildRoadmapDiscoveryPrompt,
} from '../services/prompts.js';
import {
  detectSensitiveChanges,
  validateAllowedFilesScope,
  validateVerificationCommand,
} from '../services/security.js';
import { parseQuotaResetAt } from '../services/quotaResetParser.js';
import { getSystemSettings } from '../services/systemSettingsService.js';
import { extractCoveredTestScenarios } from '../services/testCoverageExtractor.js';
import {
  cleanupOrphanWorktreeProcesses,
  cleanupStaleTempDirs,
  cleanupTaskTmpDir,
  getTaskTmpDirSync,
} from '../services/tmpManager.js';
import { runVerificationCommands } from '../services/verifier.js';
import { detectDependencyCycle, fileScopesOverlap, selectEligibleTasks } from './scheduler.js';

export interface ProjectRow {
  id: string;
  name: string;
  slug: string;
  description: string;
  repo_path: string;
  worktree_root: string;
  dev_branch: string;
  default_branch: string;
  status: string;
  current_milestone: string;
  claude_model: string | null;
  claude_docs_model: string | null;
  codex_model: string | null;
  claude_effort: string | null;
  claude_docs_effort: string | null;
  codex_effort: string | null;
  architect_provider?: string | null;
  implementer_provider?: string | null;
  reviewer_provider?: string | null;
  docs_provider?: string | null;
  architect_model?: string | null;
  implementer_model?: string | null;
  reviewer_model?: string | null;
  docs_model?: string | null;
  budget_limit_usd?: number | null;
  budget_checkpoint_usd?: number | null;
  budget_last_checkpoint_usd?: number | null;
  auto_resume_at?: string | null;
  claude_cooldown_until?: string | null;
  codex_cooldown_until?: string | null;
  pause_reason?: string | null;
  auto_approve_task_gates?: number | boolean | null;
  response_language?: string | null;
  max_concurrent_workers: number;
  max_review_attempts: number;
  verification_commands: string[];
  allowed_command_prefixes: string[];
  git_policy: GitPolicy;
  docs_paths: string[];
  auto_continue_milestones: boolean;
}

export interface MilestoneRow {
  id: string;
  project_id: string;
  milestone_key: string;
  title: string;
  description: string;
  status: 'pending' | 'in_progress' | 'completed' | 'skipped' | 'failed';
  dependencies: string[];
  parallelizable: boolean;
  estimated_scope: string[];
  source_doc: string;
  sort_order: number;
  started_at: string | null;
  completed_at: string | null;
}

export interface TaskRow {
  id: string;
  project_id: string;
  task_key: string;
  milestone: string;
  title: string;
  description: string;
  implementation_prompt: string;
  dependencies: string[];
  parallelizable: boolean;
  priority: number;
  estimated_complexity: string;
  allowed_files: string[];
  acceptance_criteria: string[];
  verification_commands: string[];
  requires_human_approval: boolean;
  executor?: 'codex' | 'human';
  human_checklist?: string[];
  human_output?: string | null;
  status: string;
  review_attempts: number;
  max_review_attempts: number | null;
  codex_session_id: string | null;
  claude_review_session_id: string | null;
  worktree_path: string | null;
  branch_name: string | null;
  commit_hash: string | null;
  lease_owner: string | null;
  lease_expires_at: string | null;
  awaiting_claude_cooldown?: number | boolean | null;
  codex_model?: string | null;
  codex_effort?: string | null;
  review_model?: string | null;
  review_effort?: string | null;
  last_error: string | null;
  created_at: string;
}

class AsyncSemaphore {
  private active = 0;
  private readonly queue: Array<() => void> = [];

  constructor(private readonly maxConcurrent: number) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.maxConcurrent) {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      const next = this.queue.shift();
      if (next) next();
    }
  }
}

export class OrchestratorEngine {
  private readonly claude: IClaudeAdapter;
  private readonly codex: ICodexAdapter;
  private readonly providerRegistry: AgentProviderRegistry;
  private readonly claudeSemaphore: AsyncSemaphore;
  private readonly instanceId: string;
  private pollTimer: NodeJS.Timeout | null = null;
  private dailyUpdateTimer: NodeJS.Timeout | null = null;
  private ticking = false;
  private lastRecoveryAt = 0;
  private readonly runningTasks = new Set<string>();
  private readonly planningProjects = new Set<string>();
  private readonly integrationQueues = new Map<string, Promise<void>>();

  private async withProjectIntegrationQueue<T>(projectId: string, fn: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const prev = this.integrationQueues.get(projectId) ?? Promise.resolve();
    this.integrationQueues.set(projectId, prev.then(() => next));
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  constructor(deps?: { claude?: IClaudeAdapter; codex?: ICodexAdapter }) {
    this.claude = deps?.claude ?? new ClaudeCliAdapter();
    this.codex = deps?.codex ?? new CodexCliAdapter();
    this.providerRegistry = new AgentProviderRegistry(this.claude, this.codex);
    this.claudeSemaphore = new AsyncSemaphore(Math.max(1, config.maxConcurrentClaudeExecutions));
    this.instanceId = `orch-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  }

  async checkAllProvidersHealth() {
    return this.providerRegistry.checkAllHealth();
  }

  async discoverProviderProfile(providerName: string, binaryHint?: string) {
    const active = await this.providerRegistry.findFirstAuthenticatedAdapter();
    if (!active) {
      return {
        needsManual: true,
        usedProvider: null,
        discoveryPrompt: buildProviderDiscoveryPrompt(providerName),
        proposedProfile: null,
      };
    }
    const { proposedProfile } = await discoverProviderProfileWithAdapter({
      providerName,
      binaryHint,
      adapter: active.adapter,
      workingDir: process.cwd(),
    });
    return {
      needsManual: false,
      usedProvider: active.providerId,
      discoveryPrompt: buildProviderDiscoveryPrompt(providerName),
      proposedProfile,
    };
  }

  async repairProviderProfile(providerId: string) {
    const active = await this.providerRegistry.findFirstAuthenticatedAdapter(providerId);
    if (!active) {
      throw new Error(
        'No authenticated AI agent is available to auto-repair this profile. Edit the Command Profile manually or log in to a provider first.',
      );
    }
    const repair = await repairProviderProfileWithAdapter({
      providerId,
      adapter: active.adapter,
      workingDir: process.cwd(),
    });
    return {
      usedProvider: active.providerId,
      ...repair,
    };
  }

  async updateProviderAndVerify(providerId: string) {
    const updateRes = await runProviderCliUpdate(providerId);
    await this.checkAllProvidersHealth();

    let postUpdateDryRun: { passed: boolean; output: string } | null = null;
    let autoRepaired = false;

    if (updateRes.ok) {
      await query(
        `UPDATE provider_command_profiles
         SET update_available = 0, updated_at = NOW()
         WHERE provider_id = $1`,
        [providerId],
      ).catch(() => {});

      const profile = await getProviderProfile(providerId);
      if (profile) {
        postUpdateDryRun = await runProfileDryRun(profile as unknown as Record<string, unknown>);
        if (postUpdateDryRun.passed) {
          await dismissProviderDrift(providerId);
        } else {
          await markProviderDrift(
            providerId,
            `Post-update command verification failed after CLI upgrade. Auto-repair triggered.`,
          );
          try {
            await this.repairProviderProfile(providerId);
            autoRepaired = true;
          } catch (err) {
            logger.warn({ err, providerId }, 'Post-update auto-repair could not run');
          }
        }
      }
    }

    const providers = await this.checkAllProvidersHealth();
    return {
      ...updateRes,
      postUpdateDryRun,
      autoRepaired,
      providers,
    };
  }

  private resolveProviderForPhase(
    project: ProjectRow | null,
    phase: string,
    fallbackSlot: 'claude' | 'codex',
  ): string {
    if (!project) return fallbackSlot;
    if (phase === 'refinement' || phase === 'planning') {
      return normalizeProviderId(project.architect_provider, 'claude');
    }
    if (phase === 'implementing' || phase === 'fixing') {
      return normalizeProviderId(project.implementer_provider, 'codex');
    }
    if (phase === 'reviewing') {
      return normalizeProviderId(project.reviewer_provider, 'claude');
    }
    if (phase === 'documentation') {
      return normalizeProviderId(project.docs_provider, 'claude');
    }
    return fallbackSlot;
  }

  private resolveModelForPhase(
    project: ProjectRow | null,
    phase: string,
    explicitModel?: string | null,
  ): string | null | undefined {
    if (explicitModel && explicitModel.trim()) return explicitModel;
    if (!project) return explicitModel;
    if (phase === 'refinement' || phase === 'planning') {
      return project.architect_model || project.claude_model || null;
    }
    if (phase === 'implementing' || phase === 'fixing') {
      return project.implementer_model || project.codex_model || null;
    }
    if (phase === 'reviewing') {
      return project.reviewer_model || project.claude_model || null;
    }
    if (phase === 'documentation') {
      return project.docs_model || project.claude_docs_model || null;
    }
    return explicitModel;
  }

  private async buildPlanningProviderContext(project: ProjectRow) {
    const implementerProvider = normalizeProviderId(project.implementer_provider, 'codex');
    const reviewerProvider = normalizeProviderId(project.reviewer_provider, 'claude');
    const [implModels, revModels] = await Promise.all([
      getModelsForProvider(implementerProvider).catch(() => []),
      getModelsForProvider(reviewerProvider).catch(() => []),
    ]);
    return {
      implementerProvider,
      implementerModel: project.implementer_model || project.codex_model || null,
      reviewerProvider,
      reviewerModel: project.reviewer_model || project.claude_model || null,
      availableImplementerModels: implModels.map((m) => m.id).filter(Boolean),
      availableReviewerModels: revModels.map((m) => m.id).filter(Boolean),
    };
  }

  async checkAgentsHealth() {
    const [claude, codex] = await Promise.all([
      this.claude.checkAuthStatus(),
      this.codex.checkAuthStatus(),
    ]);
    return { claude, codex };
  }

  async start(): Promise<void> {
    await this.recoverInterruptedWork();
    if (this.pollTimer) return;
    this.pollTimer = setInterval(() => {
      this.tick().catch((err) => logger.error({ err }, 'Scheduler tick failed'));
    }, config.schedulerPollIntervalMs);
    this.pollTimer.unref();

    // Daily external check for newer Provider CLI releases (outside any AI agent)
    if (!process.env.VITEST && process.env.NODE_ENV !== 'test') {
      const runDailyCheck = async () => {
        try {
          await this.checkAllProvidersHealth();
          await checkAllProviderUpdates({ notifyOnNewUpdate: true });
        } catch (err) {
          logger.warn({ err }, 'Daily provider update check failed');
        }
      };
      const startupTimer = setTimeout(() => void runDailyCheck(), 60_000);
      startupTimer.unref();
      this.dailyUpdateTimer = setInterval(() => void runDailyCheck(), 24 * 60 * 60 * 1000);
      this.dailyUpdateTimer.unref();
    }

    logger.info({ instanceId: this.instanceId }, 'Orchestrator scheduler started');
  }

  stop(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.dailyUpdateTimer) {
      clearInterval(this.dailyUpdateTimer);
      this.dailyUpdateTimer = null;
    }
  }

  /**
   * Crash / Restart Recovery:
   * Resets expired leases, marks orphaned 'running' executions as failed,
   * and returns interrupted active tasks to TASK_READY while preserving
   * Codex session IDs and Git worktrees.
   */
  async recoverInterruptedWork(): Promise<{ recoveredTasks: number; staleExecutions: number }> {
    const execRes = await query<{ id: string; pid: number | null }>(
      `SELECT id, pid FROM agent_executions WHERE status = 'running'`,
    );
    let staleExecutions = 0;
    for (const row of execRes.rows) {
      let alive = false;
      if (row.pid) {
        try {
          process.kill(row.pid, 0);
          alive = true;
        } catch {
          alive = false;
        }
      }
      if (!alive) {
        await query(
          `UPDATE agent_executions
           SET status = 'failed', error_message = 'Recovered after process restart (orphaned execution)', finished_at = NOW()
           WHERE id = $1`,
          [row.id],
        );
        staleExecutions++;
      }
    }

    const activeRes = await query<TaskRow>(
      `SELECT * FROM tasks
       WHERE status IN ('IMPLEMENTING', 'VERIFYING', 'REVIEWING', 'FIXING', 'UPDATING_DOCUMENTATION', 'COMMITTING', 'PUSHING')
         AND COALESCE(awaiting_claude_cooldown, 0) = 0
         AND (lease_expires_at IS NULL OR lease_expires_at < NOW() OR lease_owner <> $1)`,
      [this.instanceId],
    );

    let recoveredTasks = 0;
    for (const task of activeRes.rows) {
      if (this.runningTasks.has(task.id)) continue;

      // Reconcile Git state if interrupted during COMMITTING or PUSHING to avoid duplicate commits/merges
      if ((task.status === 'COMMITTING' || task.status === 'PUSHING') && task.branch_name) {
        const project = await this.getProject(task.project_id);
        if (project) {
          try {
            const { stdout: mergedBranches } = await gitService.git(project.repo_path, [
              'branch',
              '--merged',
              project.dev_branch,
            ]);
            const alreadyMerged = mergedBranches
              .split('\n')
              .map((b) => b.replace(/^\*?\s+/, '').trim())
              .includes(task.branch_name);
            if (alreadyMerged) {
              const headHash = await gitService.getHeadCommit(project.repo_path);
              await query(
                `UPDATE tasks SET commit_hash = COALESCE(commit_hash, $1), lease_owner = NULL, lease_expires_at = NULL, completed_at = NOW(), updated_at = NOW() WHERE id = $2`,
                [headHash, task.id],
              );
              await this.transitionTask(
                task.project_id,
                task.id,
                task.status,
                'COMPLETED',
                'Reconciled after restart: task branch was already merged into development branch',
                'recovery',
                { commitHash: headHash },
              );
              recoveredTasks++;
              continue;
            }
          } catch {
            // Fall through to safe TASK_READY recovery
          }
        }
      }

      // Never assume an interrupted implementation/review succeeded; return to TASK_READY
      // while preserving codex_session_id and worktree_path for seamless resumption.
      await this.transitionTask(
        task.project_id,
        task.id,
        task.status,
        'TASK_READY',
        'Recovered interrupted task after restart/sleep; preserved worktree and session context',
        'recovery',
      );
      await query(
        `UPDATE tasks SET lease_owner = NULL, lease_expires_at = NULL, updated_at = NOW() WHERE id = $1`,
        [task.id],
      );
      recoveredTasks++;
    }

    if (recoveredTasks > 0 || staleExecutions > 0) {
      logger.warn({ recoveredTasks, staleExecutions }, 'Startup recovery completed');
    }
    return { recoveredTasks, staleExecutions };
  }

  async transitionTask(
    projectId: string,
    taskId: string,
    fromState: string | null,
    toState: string,
    reason: string,
    actor = 'orchestrator',
    metadata: Record<string, unknown> = {},
  ): Promise<void> {
    await withTransaction(async (client) => {
      await client.query(
        `UPDATE tasks SET status = $1, updated_at = NOW() WHERE id = $2`,
        [toState, taskId],
      );
      await client.query(
        `INSERT INTO task_state_transitions (project_id, task_id, from_state, to_state, reason, actor, metadata)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
        [projectId, taskId, fromState, toState, reason, actor, JSON.stringify(metadata)],
      );
      if (toState === 'COMPLETED' || toState === 'CANCELLED' || toState === 'SKIPPED') {
        await client
          .query(`UPDATE task_qa_threads SET active = 0, updated_at = NOW() WHERE task_id = $1`, [
            taskId,
          ])
          .catch(() => {});
      }
    });

    eventBus.emitEvent({
      type: 'task.state',
      projectId,
      taskId,
      payload: { fromState, toState, reason, actor, metadata },
    });
  }

  async createApprovalGate(params: {
    projectId: string;
    taskId?: string | null;
    gateType:
      | 'plan_approval'
      | 'task_approval'
      | 'security_gate'
      | 'human_intervention'
      | 'merge_conflict'
      | 'rate_limit'
      | 'auth_expired';
    title: string;
    description: string;
    payload?: Record<string, unknown>;
    questionScope?: 'new_topic' | 'same_thread';
    routedDirectly?: boolean;
    assignedToChatId?: string | null;
    assignedToName?: string | null;
    assignedByName?: string | null;
  }): Promise<string> {
    const res = await query<{ id: string }>(
      `INSERT INTO human_approvals
         (project_id, task_id, gate_type, title, description, payload,
          question_scope, routed_directly, assigned_to_chat_id, assigned_to_name, assigned_by_name)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11)
       RETURNING id`,
      [
        params.projectId,
        params.taskId ?? null,
        params.gateType,
        params.title,
        params.description,
        JSON.stringify(params.payload ?? {}),
        params.questionScope ?? 'new_topic',
        params.routedDirectly ? 1 : 0,
        params.assignedToChatId ?? null,
        params.assignedToName ?? null,
        params.assignedByName ?? null,
      ],
    );
    const id = res.rows[0].id;
    eventBus.emitEvent({
      type: 'approval.created',
      projectId: params.projectId,
      taskId: params.taskId ?? undefined,
      payload: {
        id,
        gateType: params.gateType,
        title: params.title,
        questionScope: params.questionScope ?? 'new_topic',
        routedDirectly: Boolean(params.routedDirectly),
        assignedToChatId: params.assignedToChatId ?? null,
      },
    });
    await notificationService.notify({
      projectId: params.projectId,
      taskId: params.taskId ?? null,
      eventType: params.gateType,
      severity:
        params.gateType === 'rate_limit' || params.gateType === 'auth_expired'
          ? 'critical'
          : 'warning',
      title: params.title,
      message: params.description,
      metadata: { approvalId: id, ...(params.payload ?? {}) },
    });
    return id;
  }

  // -------------------------------------------------------------------------
  // Interactive Refinement & Planning
  // -------------------------------------------------------------------------

  async sendRefinementMessage(
    projectId: string,
    userMessage: string,
    allowDocEdits = true,
    attachExternalSessionId?: string,
  ) {
    const project = await this.getProject(projectId);
    if (!project) throw new Error('Project not found');

    // Find, attach, or create refinement session for this project
    let session = await this.getLatestSession(projectId, null, 'claude', 'refinement');
    let isNewSession = !session;
    const requestedSessionId =
      attachExternalSessionId || session?.external_session_id || crypto.randomUUID();

    if (attachExternalSessionId && (!session || session.external_session_id !== attachExternalSessionId)) {
      const ins = await query<{ id: string }>(
        `INSERT INTO agent_sessions (project_id, agent_type, role, external_session_id, working_dir, status)
         VALUES ($1, 'claude', 'refinement', $2, $3, 'active') RETURNING id`,
        [projectId, attachExternalSessionId, project.repo_path],
      );
      session = {
        id: ins.rows[0].id,
        external_session_id: attachExternalSessionId,
      };
      isNewSession = false; // Resume the attached session ID
    } else if (!session) {
      const ins = await query<{ id: string }>(
        `INSERT INTO agent_sessions (project_id, agent_type, role, external_session_id, working_dir, status)
         VALUES ($1, 'claude', 'refinement', $2, $3, 'active') RETURNING id`,
        [projectId, requestedSessionId, project.repo_path],
      );
      session = {
        id: ins.rows[0].id,
        external_session_id: requestedSessionId,
      };
    }

    await query(
      `INSERT INTO refinement_messages (project_id, session_id, role, content)
       VALUES ($1, $2, 'user', $3)`,
      [projectId, session.id, userMessage],
    );

    const prompt = buildRefinementPrompt({
      projectName: project.name,
      userMessage,
      docsPaths: project.docs_paths,
      allowDocEdits,
    });

    const result = await this.runTrackedAgent({
      projectId,
      taskId: null,
      sessionId: session.id,
      agentType: 'claude',
      phase: 'refinement',
      workingDir: project.repo_path,
      prompt,
      model: project.claude_model,
      effort: project.claude_effort || 'medium',
      systemPrompt: CLAUDE_ARCHITECT_SYSTEM_PROMPT,
      externalSessionId: isNewSession ? requestedSessionId : undefined,
      resumeExternalSessionId: isNewSession ? undefined : session.external_session_id || undefined,
      readOnly: !allowDocEdits,
      allowedTools: allowDocEdits ? ['Read', 'Glob', 'Grep', 'Edit', 'Write'] : undefined,
    });

    if (result.status !== 'succeeded') {
      await this.handleAgentInfrastructureFailure(projectId, null, 'claude', result);
      throw new Error(result.errorMessage || `Claude refinement failed (${result.status})`);
    }

    await query(
      `INSERT INTO refinement_messages (project_id, session_id, role, content)
       VALUES ($1, $2, 'assistant', $3)`,
      [projectId, session.id, result.textOutput],
    );

    return {
      sessionId: session.id,
      externalSessionId: result.sessionId || session.external_session_id,
      reply: result.textOutput,
      durationMs: result.durationMs,
    };
  }

  async completeRefinementAndGeneratePlan(
    projectId: string,
    additionalInstructions?: string,
  ) {
    const project = await this.getProject(projectId);
    if (!project) throw new Error('Project not found');

    await query(
      `UPDATE projects SET status = 'PLANNING', refinement_completed_at = NOW(), updated_at = NOW() WHERE id = $1`,
      [projectId],
    );

    const existingTasks = await query<{ task_key: string }>(
      `SELECT task_key FROM tasks WHERE project_id = $1`,
      [projectId],
    );

    const planningSessionId = crypto.randomUUID();
    const sessIns = await query<{ id: string }>(
      `INSERT INTO agent_sessions (project_id, agent_type, role, external_session_id, working_dir, status)
       VALUES ($1, 'claude', 'planning', $2, $3, 'active') RETURNING id`,
      [projectId, planningSessionId, project.repo_path],
    );
    const dbSessionId = sessIns.rows[0].id;

    const providerContext = await this.buildPlanningProviderContext(project);
    const prompt = buildPlanningPrompt({
      projectName: project.name,
      milestone: project.current_milestone,
      docsPaths: project.docs_paths,
      existingTaskKeys: existingTasks.rows.map((r) => r.task_key),
      additionalInstructions,
      providerContext,
    });

    const result = await this.runTrackedAgent({
      projectId,
      taskId: null,
      sessionId: dbSessionId,
      agentType: 'claude',
      phase: 'planning',
      workingDir: project.repo_path,
      prompt,
      model: project.claude_model,
      systemPrompt: CLAUDE_ARCHITECT_SYSTEM_PROMPT,
      externalSessionId: planningSessionId,
      jsonSchema: PLAN_JSON_SCHEMA,
      readOnly: true,
    });

    if (result.status !== 'succeeded') {
      await query(`UPDATE projects SET status = 'REFINEMENT', updated_at = NOW() WHERE id = $1`, [
        projectId,
      ]);
      await this.handleAgentInfrastructureFailure(projectId, null, 'claude', result);
      throw new Error(result.errorMessage || `Planning failed (${result.status})`);
    }

    const parsed = PlanOutputSchema.safeParse(result.structuredOutput);
    if (!parsed.success) {
      await query(`UPDATE projects SET status = 'REFINEMENT', updated_at = NOW() WHERE id = $1`, [
        projectId,
      ]);
      throw new Error(`Invalid structured plan output from Claude: ${parsed.error.message}`);
    }

    const plan = parsed.data;
    const cycle = detectDependencyCycle(plan.tasks);
    if (cycle) {
      await query(`UPDATE projects SET status = 'REFINEMENT', updated_at = NOW() WHERE id = $1`, [
        projectId,
      ]);
      throw new Error(`Circular dependency detected in generated plan: ${cycle.join(' -> ')}`);
    }

    // Validate verification commands against project security policy
    for (const task of plan.tasks) {
      for (const cmd of task.verificationCommands) {
        const check = validateVerificationCommand(cmd, project.allowed_command_prefixes);
        if (!check.valid) {
          throw new Error(`Task ${task.taskId} has disallowed verification command: ${check.reason}`);
        }
      }
    }

    const insertedTasks = await this.insertPlannedTasks(projectId, plan.milestone, plan.tasks);

    await query(
      `UPDATE projects SET status = 'AWAITING_PLAN_APPROVAL', current_milestone = $1, updated_at = NOW() WHERE id = $2`,
      [plan.milestone, projectId],
    );

    await this.createApprovalGate({
      projectId,
      gateType: 'plan_approval',
      title: `Approve implementation plan: ${plan.milestone}`,
      description: `${plan.summary} (${insertedTasks.length} tasks generated)`,
      payload: { milestone: plan.milestone, taskCount: insertedTasks.length },
    });

    return { plan, tasks: insertedTasks };
  }

  async insertPlannedTasks(
    projectId: string,
    milestone: string,
    tasks: TaskDefinition[],
    initialStatus: 'PLANNING' | 'TASK_READY' = 'PLANNING',
  ): Promise<TaskRow[]> {
    const proj = await this.getProject(projectId);
    const reviewerProvider = normalizeProviderId(proj?.reviewer_provider, 'claude');
    const inserted: TaskRow[] = [];
    for (const t of tasks) {
      const taskMilestone = t.milestoneKey || milestone;
      const defaultCodexEffort = t.estimatedComplexity === 'high' ? 'medium' : 'low';
      const cappedCodexEffort = t.codexEffort === 'high' ? 'medium' : (t.codexEffort ?? defaultCodexEffort);
      const defaultReviewModel =
        reviewerProvider === 'claude'
          ? t.estimatedComplexity === 'high'
            ? 'opus'
            : 'sonnet'
          : (proj?.reviewer_model || null);
      const defaultReviewEffort = t.estimatedComplexity === 'low' ? 'low' : 'medium';
      const executor: 'codex' | 'human' = t.executor === 'human' ? 'human' : 'codex';
      const humanChecklist = Array.isArray(t.humanChecklist) ? t.humanChecklist : [];
      const res = await query<TaskRow>(
        `INSERT INTO tasks (
          project_id, task_key, milestone, title, description, implementation_prompt,
          dependencies, parallelizable, priority, estimated_complexity,
          codex_model, codex_effort, review_model, review_effort,
          allowed_files, acceptance_criteria, verification_commands, requires_human_approval,
          executor, human_checklist, status
        ) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16::jsonb,$17::jsonb,$18,$19,$20::jsonb,$21)
        RETURNING *`,
        [
          projectId,
          t.taskId,
          taskMilestone,
          t.title,
          t.description,
          t.implementationPrompt,
          JSON.stringify(t.dependencies),
          t.parallelizable,
          t.priority,
          t.estimatedComplexity,
          t.codexModel ?? null,
          cappedCodexEffort,
          t.reviewModel ?? defaultReviewModel,
          t.reviewEffort ?? defaultReviewEffort,
          JSON.stringify(t.allowedFiles),
          JSON.stringify(t.acceptanceCriteria),
          JSON.stringify(t.verificationCommands),
          t.requiresHumanApproval,
          executor,
          JSON.stringify(humanChecklist),
          initialStatus,
        ],
      );
      inserted.push(res.rows[0]);
    }
    return inserted;
  }

  // -------------------------------------------------------------------------
  // Roadmap Discovery, Single-Milestone Run & Autonomous "Do It All"
  // -------------------------------------------------------------------------

  async discoverRoadmap(projectId: string) {
    const project = await this.getProject(projectId);
    if (!project) throw new Error('Project not found');

    const sessionExtId = crypto.randomUUID();
    const sessIns = await query<{ id: string }>(
      `INSERT INTO agent_sessions (project_id, agent_type, role, external_session_id, working_dir, status)
       VALUES ($1, 'claude', 'planning', $2, $3, 'active') RETURNING id`,
      [projectId, sessionExtId, project.repo_path],
    );
    const dbSessionId = sessIns.rows[0].id;

    const prompt = buildRoadmapDiscoveryPrompt({
      projectName: project.name,
      docsPaths: project.docs_paths,
    });

    const result = await this.runTrackedAgent({
      projectId,
      taskId: null,
      sessionId: dbSessionId,
      agentType: 'claude',
      phase: 'planning',
      workingDir: project.repo_path,
      prompt,
      model: project.claude_model,
      systemPrompt: CLAUDE_ARCHITECT_SYSTEM_PROMPT,
      externalSessionId: sessionExtId,
      jsonSchema: ROADMAP_JSON_SCHEMA,
      readOnly: true,
    });

    await query(`UPDATE agent_sessions SET status = 'completed', updated_at = NOW() WHERE id = $1`, [
      dbSessionId,
    ]);

    if (result.status !== 'succeeded') {
      await this.handleAgentInfrastructureFailure(projectId, null, 'claude', result);
      throw new Error(result.errorMessage || `Roadmap discovery failed (${result.status})`);
    }

    const parsed = RoadmapOutputSchema.safeParse(result.structuredOutput);
    if (!parsed.success) {
      throw new Error(`Invalid roadmap output from Claude: ${parsed.error.message}`);
    }

    const roadmap = parsed.data;
    const saved: MilestoneRow[] = [];

    for (let idx = 0; idx < roadmap.milestones.length; idx++) {
      const m = roadmap.milestones[idx];
      const existing = await query<MilestoneRow>(
        `SELECT * FROM milestones WHERE project_id = $1 AND milestone_key = $2`,
        [projectId, m.milestoneKey],
      );
      if (existing.rows[0]) {
        const preservedStatus =
          existing.rows[0].status === 'completed' ? 'completed' : m.status;
        const upd = await query<MilestoneRow>(
          `UPDATE milestones
           SET title = $1, description = $2, status = $3, dependencies = $4,
               parallelizable = $5, estimated_scope = $6, source_doc = $7,
               sort_order = $8, updated_at = NOW()
           WHERE id = $9 RETURNING *`,
          [
            m.title,
            m.description,
            preservedStatus,
            JSON.stringify(m.dependencies),
            m.parallelizable,
            JSON.stringify(m.estimatedScope),
            m.sourceDoc,
            idx + 1,
            existing.rows[0].id,
          ],
        );
        saved.push(upd.rows[0]);
      } else {
        const ins = await query<MilestoneRow>(
          `INSERT INTO milestones (
            project_id, milestone_key, title, description, status,
            dependencies, parallelizable, estimated_scope, source_doc, sort_order
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
          [
            projectId,
            m.milestoneKey,
            m.title,
            m.description,
            m.status,
            JSON.stringify(m.dependencies),
            m.parallelizable,
            JSON.stringify(m.estimatedScope),
            m.sourceDoc,
            idx + 1,
          ],
        );
        saved.push(ins.rows[0]);
      }
    }

    eventBus.emitEvent({
      type: 'project.updated',
      projectId,
      payload: { roadmapSummary: roadmap.summary, milestoneCount: saved.length },
    });

    return {
      summary: roadmap.summary,
      detectedFiles: roadmap.detectedFiles,
      milestones: saved,
    };
  }

  private selectNextEligibleMilestones(
    allMilestones: MilestoneRow[],
    maxConcurrent: number,
  ): MilestoneRow[] {
    const byKey = new Map(allMilestones.map((m) => [m.milestone_key, m]));
    const active = allMilestones.filter((m) => m.status === 'in_progress');
    const slots = Math.max(0, maxConcurrent - active.length);
    if (slots === 0) return [];
    if (active.some((m) => !m.parallelizable)) return [];

    const eligible = allMilestones
      .filter((m) => m.status === 'pending')
      .filter((m) =>
        (m.dependencies || []).every((depKey) => {
          const dep = byKey.get(depKey);
          return !dep || dep.status === 'completed' || dep.status === 'skipped';
        }),
      )
      .sort((a, b) => a.sort_order - b.sort_order);

    const chosen: MilestoneRow[] = [];
    const running = [...active];

    for (const cand of eligible) {
      if (chosen.length >= slots) break;
      if (!cand.parallelizable && running.length > 0) continue;
      const overlaps = running.some((other) =>
        fileScopesOverlap(cand.estimated_scope || [], other.estimated_scope || []),
      );
      if (overlaps) continue;
      chosen.push(cand);
      running.push(cand);
      if (!cand.parallelizable) break;
    }

    return chosen;
  }

  async runMilestonesNow(projectId: string, targets: MilestoneRow[]) {
    if (targets.length === 0) return { tasks: [], milestones: [] };
    if (this.planningProjects.has(projectId)) {
      throw new Error('Planning is already in progress for this project');
    }

    const project = await this.getProject(projectId);
    if (!project) throw new Error('Project not found');

    this.planningProjects.add(projectId);
    try {
      await gitService.ensureDevBranch(project.repo_path, project.dev_branch);

      const existingTasksRes = await query<{ task_key: string }>(
        `SELECT task_key FROM tasks WHERE project_id = $1`,
        [projectId],
      );

      const label = targets.map((t) => t.milestone_key).join(' + ');
      await query(
        `UPDATE projects SET status = 'PLANNING', current_milestone = $1, updated_at = NOW() WHERE id = $2`,
        [label, projectId],
      );

      // Check if we already have a cached succeeded planning execution for these target milestone(s)
      // so retries after validation/config fixes reuse the saved plan instantly without re-running Claude!
      let plan: ReturnType<typeof PlanOutputSchema.parse> | null = null;
      const targetKeys = new Set(targets.map((t) => t.milestone_key));
      const existingTaskKeySet = new Set(existingTasksRes.rows.map((r) => r.task_key));
      const cachedRes = await query<{ id: string; parsed_output: unknown }>(
        `SELECT id, parsed_output FROM agent_executions
         WHERE project_id = $1 AND phase = 'planning' AND status = 'succeeded' AND parsed_output IS NOT NULL
         ORDER BY started_at DESC LIMIT 5`,
        [projectId],
      );
      for (const row of cachedRes.rows) {
        const candidate = PlanOutputSchema.safeParse(row.parsed_output);
        if (!candidate.success) continue;
        const c = candidate.data;
        const matchesTarget =
          targetKeys.has(c.milestone) ||
          c.tasks.some((t) => t.milestoneKey && targetKeys.has(t.milestoneKey));
        const hasDuplicateKeys = c.tasks.some((t) => existingTaskKeySet.has(t.taskId));
        if (matchesTarget && !hasDuplicateKeys) {
          plan = c;
          logger.info(
            { projectId, label, cachedExecutionId: row.id, taskCount: c.tasks.length },
            'Reusing cached Claude plan without re-running planning',
          );
          break;
        }
      }

      if (!plan) {
        const planningSessionId = crypto.randomUUID();
        const sessIns = await query<{ id: string }>(
          `INSERT INTO agent_sessions (project_id, agent_type, role, external_session_id, working_dir, status)
           VALUES ($1, 'claude', 'planning', $2, $3, 'active') RETURNING id`,
          [projectId, planningSessionId, project.repo_path],
        );
        const dbSessionId = sessIns.rows[0].id;

        const providerContext = await this.buildPlanningProviderContext(project);
        const prompt = buildMultiMilestonePlanningPrompt({
          projectName: project.name,
          targetMilestones: targets.map((m) => ({
            milestoneKey: m.milestone_key,
            title: m.title,
            description: m.description,
            estimatedScope: m.estimated_scope || [],
          })),
          docsPaths: project.docs_paths,
          existingTaskKeys: existingTasksRes.rows.map((r) => r.task_key),
          maxConcurrentWorkers: project.max_concurrent_workers,
          providerContext,
        });

        const result = await this.runTrackedAgent({
          projectId,
          taskId: null,
          sessionId: dbSessionId,
          agentType: 'claude',
          phase: 'planning',
          workingDir: project.repo_path,
          prompt,
          model: project.claude_model,
          systemPrompt: CLAUDE_ARCHITECT_SYSTEM_PROMPT,
          externalSessionId: planningSessionId,
          jsonSchema: PLAN_JSON_SCHEMA,
          readOnly: true,
        });

        await query(`UPDATE agent_sessions SET status = 'completed', updated_at = NOW() WHERE id = $1`, [
          dbSessionId,
        ]);

        if (result.status !== 'succeeded') {
          await query(`UPDATE projects SET status = 'PAUSED', updated_at = NOW() WHERE id = $1`, [
            projectId,
          ]);
          await this.handleAgentInfrastructureFailure(projectId, null, 'claude', result);
          throw new Error(result.errorMessage || `Milestone planning failed (${result.status})`);
        }

        const parsed = PlanOutputSchema.safeParse(result.structuredOutput);
        if (!parsed.success) {
          await query(`UPDATE projects SET status = 'PAUSED', updated_at = NOW() WHERE id = $1`, [
            projectId,
          ]);
          throw new Error(`Invalid plan output from Claude: ${parsed.error.message}`);
        }
        plan = parsed.data;
      }
      const cycle = detectDependencyCycle(plan.tasks);
      if (cycle) {
        await query(`UPDATE projects SET status = 'PAUSED', updated_at = NOW() WHERE id = $1`, [
          projectId,
        ]);
        throw new Error(`Circular dependency detected: ${cycle.join(' -> ')}`);
      }

      // Sanitize verification commands against project security policy (drop non-allowlisted extras like `grep || true` with a warning instead of discarding the entire plan)
      for (const task of plan.tasks) {
        const safeCommands: string[] = [];
        for (const cmd of task.verificationCommands) {
          const check = validateVerificationCommand(cmd, project.allowed_command_prefixes);
          if (check.valid) {
            safeCommands.push(cmd);
          } else {
            logger.warn(
              { projectId, taskId: task.taskId, cmd, reason: check.reason },
              'Dropped disallowed verification command from planned task',
            );
          }
        }
        task.verificationCommands = safeCommands;
      }

      const insertedTasks = await this.insertPlannedTasks(
        projectId,
        targets[0].milestone_key,
        plan.tasks,
        'TASK_READY',
      );

      for (const m of targets) {
        await query(
          `UPDATE milestones SET status = 'in_progress', started_at = COALESCE(started_at, NOW()), updated_at = NOW() WHERE id = $1`,
          [m.id],
        );
      }

      await query(
        `UPDATE projects SET status = 'ACTIVE', plan_approved_at = COALESCE(plan_approved_at, NOW()), updated_at = NOW() WHERE id = $1`,
        [projectId],
      );

      await notificationService.notify({
        projectId,
        eventType: 'milestone_started',
        severity: 'info',
        title: `Started milestone(s): ${label}`,
        message: `${insertedTasks.length} tasks queued for autonomous Codex execution and Claude review.`,
      });

      this.tick().catch((err) => logger.error({ err }, 'Milestone start tick failed'));
      return { tasks: insertedTasks, milestones: targets };
    } finally {
      this.planningProjects.delete(projectId);
    }
  }

  async runSingleMilestone(projectId: string, milestoneKey: string) {
    const res = await query<MilestoneRow>(
      `SELECT * FROM milestones WHERE project_id = $1 AND milestone_key = $2`,
      [projectId, milestoneKey],
    );
    const milestone = res.rows[0];
    if (!milestone) throw new Error(`Milestone "${milestoneKey}" not found`);
    if (milestone.status === 'completed') {
      throw new Error(`Milestone "${milestoneKey}" is already completed`);
    }
    return this.runMilestonesNow(projectId, [milestone]);
  }

  async startDoItAll(projectId: string) {
    const project = await this.getProject(projectId);
    if (!project) throw new Error('Project not found');

    await query(
      `UPDATE projects SET auto_continue_milestones = 1, updated_at = NOW() WHERE id = $1`,
      [projectId],
    );

    const msRes = await query<MilestoneRow>(
      `SELECT * FROM milestones WHERE project_id = $1 ORDER BY sort_order ASC`,
      [projectId],
    );
    if (msRes.rows.length === 0) {
      await this.discoverRoadmap(projectId);
    }

    const updatedMs = (
      await query<MilestoneRow>(
        `SELECT * FROM milestones WHERE project_id = $1 ORDER BY sort_order ASC`,
        [projectId],
      )
    ).rows;

    const next = this.selectNextEligibleMilestones(updatedMs, project.max_concurrent_workers);
    if (next.length > 0) {
      return this.runMilestonesNow(projectId, next);
    }

    // If milestones are already in_progress, resume execution
    await query(`UPDATE projects SET status = 'ACTIVE', updated_at = NOW() WHERE id = $1`, [
      projectId,
    ]);
    this.tick().catch((err) => logger.error({ err }, 'Do-It-All resume tick failed'));
    return { tasks: [], milestones: updatedMs.filter((m) => m.status === 'in_progress') };
  }

  async stopAutoContinue(projectId: string) {
    await query(
      `UPDATE projects SET auto_continue_milestones = 0, updated_at = NOW() WHERE id = $1`,
      [projectId],
    );
    eventBus.emitEvent({
      type: 'project.updated',
      projectId,
      payload: { autoContinueMilestones: false },
    });
  }

  async approvePlanAndStart(projectId: string, startImmediately = true): Promise<void> {
    const project = await this.getProject(projectId);
    if (!project) throw new Error('Project not found');

    await gitService.ensureDevBranch(project.repo_path, project.dev_branch);

    await withTransaction(async (client) => {
      await client.query(
        `UPDATE human_approvals
         SET status = 'approved', resolved_by = 'human', resolved_at = NOW()
         WHERE project_id = $1 AND gate_type = 'plan_approval' AND status = 'pending'`,
        [projectId],
      );
      await client.query(
        `UPDATE tasks SET status = 'TASK_READY', updated_at = NOW()
         WHERE project_id = $1 AND status = 'PLANNING'`,
        [projectId],
      );
      await client.query(
        `UPDATE projects
         SET status = $1, plan_approved_at = NOW(), updated_at = NOW()
         WHERE id = $2`,
        [startImmediately ? 'ACTIVE' : 'PAUSED', projectId],
      );
    });

    await notificationService.notify({
      projectId,
      eventType: 'project_started',
      severity: 'info',
      title: `Project "${project.name}" plan approved`,
      message: startImmediately
        ? 'Autonomous development started.'
        : 'Plan approved. Start autonomous development when ready.',
    });

    eventBus.emitEvent({
      type: 'project.updated',
      projectId,
      payload: { status: startImmediately ? 'ACTIVE' : 'PAUSED' },
    });

    if (startImmediately) {
      this.tick().catch((err) => logger.error({ err }, 'Immediate tick failed'));
    }
  }

  // -------------------------------------------------------------------------
  // Scheduler Tick & Parallel Execution
  // -------------------------------------------------------------------------

  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      // Periodically recover any tasks with expired leases (e.g. after workstation sleep or worker crash)
      if (Date.now() - this.lastRecoveryAt > 30_000) {
        this.lastRecoveryAt = Date.now();
        await this.recoverInterruptedWork().catch((err) =>
          logger.warn({ err }, 'Periodic lease recovery failed'),
        );
      }
      const nowIso = new Date().toISOString();
      const globalSettings = await getSystemSettings();

      if (globalSettings.autoResumeOnQuotaReset) {
      // Clear expired per-agent cooldowns (Claude / Codex) and notify
      const expiredClaudeRes = await query<ProjectRow>(
        `SELECT * FROM projects WHERE claude_cooldown_until IS NOT NULL AND claude_cooldown_until <= $1`,
        [nowIso],
      );
      for (const p of expiredClaudeRes.rows) {
        logger.info({ projectId: p.id }, 'Claude quota cooldown elapsed — resuming Claude operations');
        await query(
          `UPDATE projects
           SET claude_cooldown_until = NULL,
               pause_reason = CASE WHEN codex_cooldown_until IS NULL AND auto_resume_at IS NULL THEN NULL ELSE pause_reason END,
               updated_at = NOW()
           WHERE id = $1`,
          [p.id],
        );
        eventBus.emitEvent({
          type: 'project.updated',
          projectId: p.id,
          payload: { claudeCooldownUntil: null },
        });
        await notificationService.notify({
          projectId: p.id,
          eventType: 'quota_auto_resumed',
          severity: 'info',
          title: `Claude quota reset — ${p.name} reviews resumed`,
          message: 'Claude 5-hour cooldown elapsed. Resuming pending reviews and planning automatically.',
        });
      }

      const expiredCodexRes = await query<ProjectRow>(
        `SELECT * FROM projects WHERE codex_cooldown_until IS NOT NULL AND codex_cooldown_until <= $1`,
        [nowIso],
      );
      for (const p of expiredCodexRes.rows) {
        logger.info({ projectId: p.id }, 'Codex quota cooldown elapsed — resuming Codex operations');
        await query(
          `UPDATE projects
           SET codex_cooldown_until = NULL,
               pause_reason = CASE WHEN claude_cooldown_until IS NULL AND auto_resume_at IS NULL THEN NULL ELSE pause_reason END,
               updated_at = NOW()
           WHERE id = $1`,
          [p.id],
        );
        eventBus.emitEvent({
          type: 'project.updated',
          projectId: p.id,
          payload: { codexCooldownUntil: null },
        });
        await notificationService.notify({
          projectId: p.id,
          eventType: 'quota_auto_resumed',
          severity: 'info',
          title: `Codex quota reset — ${p.name} implementation resumed`,
          message: 'Codex cooldown elapsed. Resuming queued implementation tasks automatically.',
        });
      }

      // Auto-resume any PAUSED project whose full-project quota reset timer has elapsed
      const dueAutoResumeRes = await query<ProjectRow>(
        `SELECT * FROM projects
         WHERE status = 'PAUSED' AND auto_resume_at IS NOT NULL AND auto_resume_at <= $1`,
        [nowIso],
      );
      for (const pausedProj of dueAutoResumeRes.rows) {
        logger.info(
          { projectId: pausedProj.id, autoResumeAt: pausedProj.auto_resume_at },
          'Quota reset timer elapsed — automatically resuming project',
        );
        await query(
          `UPDATE projects SET status = 'ACTIVE', auto_resume_at = NULL, pause_reason = NULL, updated_at = NOW() WHERE id = $1`,
          [pausedProj.id],
        );
        await query(
          `UPDATE human_approvals
           SET status = 'approved', resolved_by = 'quota-auto-resume', resolution_note = 'Quota reset timer elapsed', resolved_at = NOW()
           WHERE project_id = $1 AND gate_type = 'rate_limit' AND status = 'pending'`,
          [pausedProj.id],
        );
        eventBus.emitEvent({
          type: 'project.updated',
          projectId: pausedProj.id,
          payload: { status: 'ACTIVE', autoResumeAt: null, pauseReason: null },
        });
        await notificationService.notify({
          projectId: pausedProj.id,
          eventType: 'quota_auto_resumed',
          severity: 'info',
          title: `Quota reset — ${pausedProj.name} resumed automatically`,
          message: 'Scheduled quota reset timer elapsed. Continuing autonomous execution.',
        });
      }
      } // end if (globalSettings.autoResumeOnQuotaReset)

      const projectsRes = await query<ProjectRow>(
        `SELECT * FROM projects WHERE status = 'ACTIVE'`,
      );
      for (const project of projectsRes.rows) {
        await this.scheduleProject(project);
      }
    } finally {
      this.ticking = false;
    }
  }

  private async scheduleProject(project: ProjectRow): Promise<void> {
    const tasksRes = await query<TaskRow>(
      `SELECT * FROM tasks WHERE project_id = $1 ORDER BY priority ASC, created_at ASC`,
      [project.id],
    );
    const allTasks = tasksRes.rows;

    // Auto-complete any in_progress milestones whose tasks are all COMPLETED/SKIPPED
    const msRes = await query<MilestoneRow>(
      `SELECT * FROM milestones WHERE project_id = $1 ORDER BY sort_order ASC`,
      [project.id],
    );
    const allMilestones = msRes.rows;
    for (const m of allMilestones) {
      if (m.status !== 'in_progress') continue;
      const mTasks = allTasks.filter((t) => t.milestone === m.milestone_key);
      if (
        mTasks.length > 0 &&
        mTasks.every((t) => ['COMPLETED', 'SKIPPED'].includes(t.status))
      ) {
        await query(
          `UPDATE milestones SET status = 'completed', completed_at = NOW(), updated_at = NOW() WHERE id = $1`,
          [m.id],
        );
        m.status = 'completed';
        await notificationService.notify({
          projectId: project.id,
          eventType: 'milestone_completed',
          severity: 'info',
          title: `Milestone ${m.milestone_key} completed: ${m.title}`,
          message: `All ${mTasks.length} tasks passed verification, Claude review, and Git integration.`,
        });
      }
    }

    const claudeCoolingDown = this.isAgentCoolingDown(project, 'claude');
    const codexCoolingDown = this.isAgentCoolingDown(project, 'codex');

    // In Do-It-All mode, automatically advance to next eligible milestone(s) without waiting for approval
    if (project.auto_continue_milestones && !claudeCoolingDown && !this.planningProjects.has(project.id)) {
      const nextMs = this.selectNextEligibleMilestones(allMilestones, project.max_concurrent_workers);
      if (nextMs.length > 0) {
        this.runMilestonesNow(project.id, nextMs).catch((err) => {
          logger.error({ err, projectId: project.id }, 'Auto-continue next milestone failed');
        });
        return;
      }
    }

    // Check if all tasks (and milestones when auto_continue_milestones is on) are done
    const hasPendingMilestones =
      project.auto_continue_milestones &&
      allMilestones.some((m) => m.status === 'pending' || m.status === 'in_progress');

    if (
      !hasPendingMilestones &&
      allTasks.length > 0 &&
      allTasks.every((t) => ['COMPLETED', 'SKIPPED', 'CANCELLED'].includes(t.status))
    ) {
      await query(
        `UPDATE projects SET status = 'COMPLETED', auto_continue_milestones = 0, updated_at = NOW() WHERE id = $1`,
        [project.id],
      );
      await notificationService.notify({
        projectId: project.id,
        eventType: 'project_completed',
        severity: 'info',
        title: `Project "${project.name}" completed`,
        message: `All ${allTasks.length} tasks in milestone "${project.current_milestone}" are finished.`,
      });
      eventBus.emitEvent({
        type: 'project.updated',
        projectId: project.id,
        payload: { status: 'COMPLETED' },
      });
      return;
    }

    const inFlightStatuses = new Set([
      'IMPLEMENTING',
      'VERIFYING',
      'REVIEWING',
      'FIXING',
      'UPDATING_DOCUMENTATION',
      'COMMITTING',
      'PUSHING',
    ]);
    const activeInFlightCount = allTasks.filter(
      (t) => inFlightStatuses.has(t.status) && !t.awaiting_claude_cooldown,
    ).length;
    let remainingSlots = Math.max(0, project.max_concurrent_workers - activeInFlightCount);

    // 1. If Claude is available, prioritize resuming tasks parked for Claude review (awaiting_claude_cooldown = 1)
    if (!claudeCoolingDown && remainingSlots > 0) {
      const waitingReview = allTasks.filter(
        (t) => t.status === 'REVIEWING' && Boolean(t.awaiting_claude_cooldown),
      );
      for (const wt of waitingReview) {
        if (remainingSlots <= 0) break;
        if (this.runningTasks.has(wt.id)) continue;
        const acquired = await this.acquireTaskLease(wt.id, 'REVIEWING');
        if (!acquired) continue;

        remainingSlots--;
        this.runningTasks.add(wt.id);
        this.executeTaskLifecycle(project.id, wt.id)
          .catch((err) => {
            logger.error({ err, projectId: project.id, taskId: wt.id }, 'Task review resume crashed');
          })
          .finally(() => {
            this.runningTasks.delete(wt.id);
          });
      }
    }

    // 2. If Codex is available, dispatch new TASK_READY tasks (even while Claude is cooling down!)
    if (!codexCoolingDown && remainingSlots > 0) {
      const eligible = selectEligibleTasks(
        allTasks.map((t) => ({
          id: t.id,
          taskKey: t.task_key,
          status: t.awaiting_claude_cooldown ? 'WAITING_FOR_REVIEW' : t.status,
          dependencies: Array.isArray(t.dependencies) ? t.dependencies : [],
          parallelizable: t.parallelizable,
          priority: t.priority,
          allowedFiles: Array.isArray(t.allowed_files) ? t.allowed_files : [],
          createdAt: new Date(t.created_at).toISOString(),
        })),
        project.max_concurrent_workers,
      );

      for (const candidate of eligible) {
        if (remainingSlots <= 0) break;
        if (this.runningTasks.has(candidate.id)) continue;
        const acquired = await this.acquireTaskLease(candidate.id, 'TASK_READY');
        if (!acquired) continue;

        remainingSlots--;
        this.runningTasks.add(candidate.id);
        this.executeTaskLifecycle(project.id, candidate.id)
          .catch((err) => {
            logger.error({ err, projectId: project.id, taskId: candidate.id }, 'Task execution crashed');
          })
          .finally(() => {
            this.runningTasks.delete(candidate.id);
          });
      }
    }
  }

  private async acquireTaskLease(
    taskId: string,
    expectedStatus: string = 'TASK_READY',
  ): Promise<boolean> {
    const expiresAt = new Date(Date.now() + config.workerLeaseTtlMs).toISOString();
    const res = await query<{ id: string }>(
      `UPDATE tasks
       SET lease_owner = $1,
           lease_expires_at = $2,
           updated_at = NOW()
       WHERE id = $3
         AND status = $4
         AND (lease_owner IS NULL OR lease_expires_at < NOW())
       RETURNING id`,
      [this.instanceId, expiresAt, taskId, expectedStatus],
    );
    return res.rowCount === 1;
  }

  private startLeaseHeartbeat(taskId: string): NodeJS.Timeout {
    const intervalMs = Math.max(5_000, Math.floor(config.workerLeaseTtlMs / 3));
    const timer = setInterval(() => {
      const expiresAt = new Date(Date.now() + config.workerLeaseTtlMs).toISOString();
      query(
        `UPDATE tasks
         SET lease_expires_at = $1
         WHERE id = $2 AND lease_owner = $3`,
        [expiresAt, taskId, this.instanceId],
      ).catch((err) => logger.warn({ err, taskId }, 'Lease heartbeat update failed'));
    }, intervalMs);
    timer.unref();
    return timer;
  }

  private async releaseTaskLease(taskId: string): Promise<void> {
    await query(
      `UPDATE tasks SET lease_owner = NULL, lease_expires_at = NULL WHERE id = $1 AND lease_owner = $2`,
      [taskId, this.instanceId],
    );
  }

  // -------------------------------------------------------------------------
  // Complete Single-Task Lifecycle (with Review/Fix Loop)
  // -------------------------------------------------------------------------

  async executeTaskLifecycle(projectId: string, taskId: string): Promise<void> {
    const heartbeat = this.startLeaseHeartbeat(taskId);
    let taskKeyForCleanup: string | null = null;
    let worktreePathForCleanup: string | null = null;
    try {
      const project = await this.getProject(projectId);
      let task = await this.getTask(taskId);
      if (!project || !task) return;
      taskKeyForCleanup = task.task_key;

      // Human Action Task: executed by a human (via Telegram or Dashboard) instead of Codex.
      // Skips git worktree & Codex worker, creates an actionable checklist gate, and unblocks
      // downstream tasks once marked completed.
      if (task.executor === 'human') {
        const checklist = Array.isArray(task.human_checklist) ? task.human_checklist : [];
        const checklistLines =
          checklist.length > 0
            ? `\n\nChecklist:\n${checklist.map((step, i) => `${i + 1}. ${step}`).join('\n')}`
            : '';
        await this.transitionTask(
          projectId,
          taskId,
          task.status,
          'AWAITING_HUMAN',
          'Human action task — waiting for human execution',
        );
        await this.createApprovalGate({
          projectId,
          taskId,
          gateType: 'human_intervention',
          title: `👤 Human Action [${task.task_key}]: ${task.title}`,
          description: `${task.description}${checklistLines}`,
          payload: {
            isHumanActionTask: true,
            checklist,
          },
        });
        return;
      }

      const taskTmpDir = getTaskTmpDirSync(task.task_key);

      // Human approval gate before starting sensitive tasks (skipped when Full Autonomous / auto_approve_task_gates is enabled)
      if (task.requires_human_approval && !project.auto_approve_task_gates) {
        const approved = await this.hasApprovedGate(projectId, taskId, 'task_approval');
        if (!approved) {
          await this.transitionTask(
            projectId,
            taskId,
            task.status,
            'AWAITING_HUMAN',
            'Task requires human approval before execution',
          );
          await this.createApprovalGate({
            projectId,
            taskId,
            gateType: 'task_approval',
            title: `Approve task ${task.task_key}: ${task.title}`,
            description: task.description,
          });
          return;
        }
      }

      const gitPolicy = GitPolicySchema.parse(project.git_policy || {});
      await gitService.ensureDevBranch(project.repo_path, project.dev_branch);

      // 1. Create / Reuse isolated Git worktree
      const { worktreePath, branchName } = await gitService.createTaskWorktree({
        repoPath: project.repo_path,
        worktreeRoot: project.worktree_root,
        taskKey: task.task_key,
        devBranch: project.dev_branch,
        branchPrefix: gitPolicy.featureBranchPrefix,
      });
      worktreePathForCleanup = worktreePath;

      await query(
        `UPDATE tasks SET worktree_path = $1, branch_name = $2, started_at = COALESCE(started_at, NOW()), updated_at = NOW() WHERE id = $3`,
        [worktreePath, branchName, taskId],
      );

      // Check if this task ALREADY has an approved review (e.g. retried after a merge/approval gate or restart).
      // If so, skip redundant Codex implementation & Claude re-review and go straight to COMMITTING -> DOCS -> PUSHING!
      const priorApprovedRes = await query<{ summary: string; changed_files: string[] }>(
        `SELECT summary, changed_files FROM task_reviews
         WHERE task_id = $1 AND decision = 'approved'
         ORDER BY attempt_number DESC LIMIT 1`,
        [taskId],
      );
      const priorApproved = priorApprovedRes.rows[0];

      let approvedReviewSummary = priorApproved?.summary || '';
      let lastChangedFiles: string[] = Array.isArray(priorApproved?.changed_files)
        ? priorApproved.changed_files
        : [];
      let codexSessionDbId: string | null = task.codex_session_id;
      const resumeAtReview = task.status === 'REVIEWING' && Boolean(task.awaiting_claude_cooldown);
      if (resumeAtReview) {
        await query(`UPDATE tasks SET awaiting_claude_cooldown = 0, updated_at = NOW() WHERE id = $1`, [
          taskId,
        ]);
      }

      if (!priorApproved) {
        let codexExternalId: string | undefined;
        if (codexSessionDbId) {
          const sess = await query<{ external_session_id: string | null }>(
            `SELECT external_session_id FROM agent_sessions WHERE id = $1`,
            [codexSessionDbId],
          );
          codexExternalId = sess.rows[0]?.external_session_id || undefined;
        }

        if (!resumeAtReview) {
          // 2. IMPLEMENTING (Codex)
          await this.transitionTask(projectId, taskId, task.status, 'IMPLEMENTING', 'Assigned to Codex worker');

          const baseImplPrompt = buildCodexImplementationPrompt({
            taskKey: task.task_key,
            title: task.title,
            description: task.description,
            implementationPrompt: task.implementation_prompt,
            acceptanceCriteria: task.acceptance_criteria,
            allowedFiles: task.allowed_files,
            verificationCommands:
              task.verification_commands.length > 0
                ? task.verification_commands
                : project.verification_commands,
          });
          const guidanceRes = await query<{
            human_response: string;
            assigned_to_name: string | null;
            draft_by_name: string | null;
          }>(
            `SELECT human_response, assigned_to_name, draft_by_name
             FROM human_approvals
             WHERE task_id = $1 AND status = 'approved' AND human_response IS NOT NULL AND TRIM(human_response) != ''
             ORDER BY resolved_at ASC`,
            [taskId],
          );

          let humanPrereqBlock = '';
          if (Array.isArray(task.dependencies) && task.dependencies.length > 0) {
            const prereqRes = await query<{
              task_key: string;
              title: string;
              human_output: string;
            }>(
              `SELECT task_key, title, human_output
               FROM tasks
               WHERE project_id = $1
                 AND executor = 'human'
                 AND status = 'COMPLETED'
                 AND human_output IS NOT NULL
                 AND TRIM(human_output) != ''`,
              [projectId],
            );
            const depSet = new Set(task.dependencies);
            const matchedPrereqs = prereqRes.rows.filter((r) => depSet.has(r.task_key));
            if (matchedPrereqs.length > 0) {
              humanPrereqBlock = [
                '',
                '=== COMPLETED HUMAN PREREQUISITE OUTPUTS ===',
                'The following prerequisite human action tasks have been completed. Use their reported outputs/confirmations below:',
                ...matchedPrereqs.map((p) => `- [${p.task_key}] ${p.title}: ${p.human_output}`),
              ].join('\n');
            }
          }

          const guidanceBlock =
            (guidanceRes.rows.length > 0
              ? [
                  '',
                  '=== HUMAN GUIDANCE & APPROVED ANSWERS ===',
                  ...guidanceRes.rows.map((g, idx) => {
                    const who = g.draft_by_name || g.assigned_to_name;
                    return `${idx + 1}. ${who ? `[Approved answer from specialist ${who}] ` : ''}${g.human_response}`;
                  }),
                  '',
                  'HUMAN QUESTION ROUTING PROTOCOL (use ONLY if you are genuinely blocked by missing product/domain info):',
                  '- If you have a follow-up question on the SAME topic for the SAME specialist who answered above, stop and output this exact line:',
                  '  [NEED_HUMAN_FOLLOWUP: <your concise question>]',
                  '- If you have a NEW unrelated question on a DIFFERENT topic/domain (so the Project Admin should decide who answers), stop and output this exact line:',
                  '  [NEED_HUMAN_NEW: <your concise question>]',
                ].join('\n')
              : [
                  '',
                  'HUMAN QUESTION ROUTING PROTOCOL (use ONLY if genuinely blocked by missing product/domain requirements):',
                  '- Output `[NEED_HUMAN_NEW: <your concise question>]` on its own line to pause and ask the Project Admin.',
                ].join('\n')) + humanPrereqBlock;

          let capabilitiesBlock = '';
          try {
            const caps = await getAgentCapabilitiesContext(projectId);
            const capLines: string[] = [];
            if (Object.keys(caps.readableConfig).length > 0) {
              capLines.push(
                'Project Non-Secret Config:',
                ...Object.entries(caps.readableConfig).map(([k, v]) => `- ${k}: ${v}`),
              );
            }
            if (caps.readySshTargets.length > 0) {
              capLines.push(
                'Zero-Secret Remote SSH Targets (raw keys/secrets are NEVER exposed; use `beethoven-ops`):',
                ...caps.readySshTargets.map(
                  (t) => `- target="${t.name}" (scope: ${t.scope}) -> run via: beethoven-ops ssh ${t.name} "<command>"`,
                ),
                'Note: Production mutating commands automatically trigger a Human Approval Gate; never attempt to read ~/.ssh or printenv.',
              );
            }
            if (capLines.length > 0) {
              capabilitiesBlock = ['', '=== BEETHOVEN PROJECT CONFIG & ZERO-SECRET OPS ===', ...capLines].join('\n');
            }
          } catch {
            // non-fatal
          }

          const implPrompt = codexExternalId
            ? [
                `RESUME NOTICE: Your previous Codex session (${codexExternalId}) was paused mid-task (e.g. quota cooldown, restart, or waiting for human answer).`,
                `All files you already wrote in this worktree are intact. Run \`git status\` / \`git diff --stat\` first, do NOT redo completed work, apply any Human Guidance below, and continue directly until all acceptance criteria and verification commands pass.`,
                guidanceBlock,
                capabilitiesBlock,
                '',
                baseImplPrompt,
              ].join('\n')
            : `${baseImplPrompt}\n${guidanceBlock}${capabilitiesBlock}`;

          if (!codexSessionDbId) {
            const sessIns = await query<{ id: string }>(
              `INSERT INTO agent_sessions (project_id, task_id, agent_type, role, working_dir, worktree_path, branch_name, status)
               VALUES ($1, $2, 'codex', 'implementation', $3, $3, $4, 'active') RETURNING id`,
              [projectId, taskId, worktreePath, branchName],
            );
            codexSessionDbId = sessIns.rows[0].id;
            await query(`UPDATE tasks SET codex_session_id = $1 WHERE id = $2`, [
              codexSessionDbId,
              taskId,
            ]);
          }

          const taskCodexModel = task.codex_model || project.codex_model;
          const taskCodexEffort = task.codex_effort || project.codex_effort || 'medium';

          let implResult = await this.runTrackedAgent({
            projectId,
            taskId,
            sessionId: codexSessionDbId,
            agentType: 'codex',
            phase: 'implementing',
            workingDir: worktreePath,
            prompt: implPrompt,
            model: taskCodexModel,
            effort: taskCodexEffort,
            tmpDir: taskTmpDir,
            resumeExternalSessionId: codexExternalId,
          });

          if (implResult.sessionId) {
            codexExternalId = implResult.sessionId;
            await query(
              `UPDATE agent_sessions SET external_session_id = $1, last_used_at = NOW(), updated_at = NOW() WHERE id = $2`,
              [codexExternalId, codexSessionDbId],
            );
          }

          // Auto-retry once in the SAME Codex session on timeout so near-finished work completes without human approval
          if (implResult.status === 'timed_out' && codexExternalId) {
            logger.warn(
              { projectId, taskId, codexExternalId },
              'Codex timed out during implementation — auto-resuming same session once',
            );
            implResult = await this.runTrackedAgent({
              projectId,
              taskId,
              sessionId: codexSessionDbId,
              agentType: 'codex',
              phase: 'implementing',
              workingDir: worktreePath,
              prompt: `TIMEOUT RESUME: Your previous Codex run timed out after making partial progress in this worktree. Run \`git status\` / \`git diff --stat\`, do NOT redo completed work, finish any remaining acceptance criteria, and ensure verification commands pass.`,
              model: taskCodexModel,
              effort: taskCodexEffort,
              resumeExternalSessionId: codexExternalId,
            });
            if (implResult.sessionId) {
              codexExternalId = implResult.sessionId;
              await query(
                `UPDATE agent_sessions SET external_session_id = $1, last_used_at = NOW(), updated_at = NOW() WHERE id = $2`,
                [codexExternalId, codexSessionDbId],
              );
            }
          }

          if (implResult.status !== 'succeeded') {
            await this.handleTaskAgentFailure(projectId, taskId, 'IMPLEMENTING', 'codex', implResult);
            return;
          }

          // Check if the agent explicitly paused to ask a human question ([NEED_HUMAN_FOLLOWUP: ...] or [NEED_HUMAN_NEW: ...])
          const followMatch = implResult.textOutput.match(/\[NEED_HUMAN_FOLLOWUP:\s*([^\]]+)\]/i);
          const newQMatch = implResult.textOutput.match(/\[NEED_HUMAN_NEW:\s*([^\]]+)\]/i);
          if (followMatch || newQMatch) {
            const isFollowUp = Boolean(followMatch);
            const questionText = (followMatch?.[1] || newQMatch?.[1] || '').trim();
            let stickyAssignee: {
              assigned_chat_id: string;
              assigned_name: string;
              assigned_by_name: string;
            } | null = null;

            if (isFollowUp) {
              const tRes = await query<{
                assigned_chat_id: string;
                assigned_name: string;
                assigned_by_name: string;
              }>(
                `SELECT assigned_chat_id, assigned_name, assigned_by_name
                 FROM task_qa_threads WHERE task_id = $1 AND active = 1`,
                [taskId],
              );
              stickyAssignee = tRes.rows[0] ?? null;
            }

            await this.transitionTask(
              projectId,
              taskId,
              'IMPLEMENTING',
              'AWAITING_HUMAN',
              isFollowUp && stickyAssignee
                ? `Agent asked follow-up question (auto-routed to ${stickyAssignee.assigned_name})`
                : 'Agent asked a human question',
            );

            await this.createApprovalGate({
              projectId,
              taskId,
              gateType: 'human_intervention',
              title: isFollowUp && stickyAssignee
                ? `Follow-up question on ${task.task_key}`
                : `Agent question on ${task.task_key}`,
              description: questionText || implResult.textOutput.slice(-1200),
              questionScope: isFollowUp && stickyAssignee ? 'same_thread' : 'new_topic',
              routedDirectly: Boolean(isFollowUp && stickyAssignee),
              assignedToChatId: stickyAssignee?.assigned_chat_id ?? null,
              assignedToName: stickyAssignee?.assigned_name ?? null,
              assignedByName: stickyAssignee?.assigned_by_name ?? null,
            });
            return;
          }
        }

        // 3. VERIFYING -> REVIEWING -> FIXING loop
        const maxAttempts = task.max_review_attempts ?? project.max_review_attempts;

        while (true) {
          task = (await this.getTask(taskId))!;
          if (task.status === 'CANCELLED' || task.status === 'SKIPPED') return;

          // 3a. VERIFYING
          await this.transitionTask(projectId, taskId, task.status, 'VERIFYING', 'Running verification commands');
          const commands =
            task.verification_commands.length > 0
              ? task.verification_commands
              : project.verification_commands;
          const verification = await runVerificationCommands({
            workingDir: worktreePath,
            commands,
            allowedPrefixes: project.allowed_command_prefixes,
            tmpDir: taskTmpDir,
            projectId,
            taskId,
            taskKey: task.task_key,
          });
          await query(
            `UPDATE tasks SET last_verification_results = $1::jsonb, updated_at = NOW() WHERE id = $2`,
            [JSON.stringify(verification), taskId],
          );

          // If Claude is currently cooling down (5-hour quota), park task in REVIEWING with awaiting_claude_cooldown = 1
          // so Codex is immediately freed to implement other tasks without waiting for Claude!
          const freshProjForReview = await this.getProject(projectId);
          if (freshProjForReview && this.isAgentCoolingDown(freshProjForReview, 'claude')) {
            await this.transitionTask(
              projectId,
              taskId,
              'VERIFYING',
              'REVIEWING',
              `Implementation & verification finished; parked for Claude quota reset (${freshProjForReview.claude_cooldown_until})`,
            );
            await query(
              `UPDATE tasks SET awaiting_claude_cooldown = 1, updated_at = NOW() WHERE id = $1`,
              [taskId],
            );
            return;
          }

          // 3b. REVIEWING (Claude — read-only, inspecting actual Git diff & test output)
          await this.transitionTask(projectId, taskId, 'VERIFYING', 'REVIEWING', 'Independent Claude code review');
          const diffSnap = await gitService.collectDiffSnapshot(worktreePath, project.dev_branch);
          lastChangedFiles = diffSnap.changedFiles;
          const scopeCheck = validateAllowedFilesScope(diffSnap.changedFiles, task.allowed_files);

          const prevReviewsRes = await query<{
            attempt_number: number;
            decision: string;
            summary: string;
          }>(
            `SELECT attempt_number, decision, summary FROM task_reviews WHERE task_id = $1 ORDER BY attempt_number ASC`,
            [taskId],
          );

          const attemptNumber = task.review_attempts + 1;
          const reviewResult = await this.runClaudeReview({
            project,
            task,
            worktreePath,
            attemptNumber,
            diffSnap,
            verification,
            scopeViolations: scopeCheck.violations,
            previousReviews: prevReviewsRes.rows.map((r) => ({
              attemptNumber: r.attempt_number,
              decision: r.decision,
              summary: r.summary,
            })),
          });

          if (!reviewResult) {
            return;
          }

          const { review, executionId } = reviewResult;
          await query(
            `INSERT INTO task_reviews (
              task_id, attempt_number, execution_id, decision, summary, issues,
              fix_prompt, requires_human_intervention, git_diff, changed_files, verification_results
            ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10::jsonb,$11::jsonb)`,
            [
              taskId,
              attemptNumber,
              executionId,
              review.status,
              review.summary,
              JSON.stringify(review.issues),
              review.fixPrompt || null,
              review.requiresHumanIntervention,
              diffSnap.diff,
              JSON.stringify(diffSnap.changedFiles),
              JSON.stringify(verification.results),
            ],
          );
          await query(`UPDATE tasks SET review_attempts = $1, updated_at = NOW() WHERE id = $2`, [
            attemptNumber,
            taskId,
          ]);

          if (
            review.status === 'blocked' ||
            review.status === 'human_review_required' ||
            review.requiresHumanIntervention
          ) {
            await this.transitionTask(
              projectId,
              taskId,
              'REVIEWING',
              'AWAITING_HUMAN',
              `Claude review requested human intervention: ${review.summary}`,
            );
            await this.createApprovalGate({
              projectId,
              taskId,
              gateType: 'human_intervention',
              title: `Human review required for ${task.task_key}`,
              description: review.summary,
              payload: { issues: review.issues, decision: review.status },
            });
            return;
          }

          if (review.status === 'rejected') {
            if (attemptNumber >= maxAttempts) {
              await this.transitionTask(
                projectId,
                taskId,
                'REVIEWING',
                'AWAITING_HUMAN',
                `Exceeded maximum review correction attempts (${maxAttempts})`,
              );
              await this.createApprovalGate({
                projectId,
                taskId,
                gateType: 'human_intervention',
                title: `${task.task_key} reached max review attempts (${maxAttempts})`,
                description: review.summary,
                payload: { issues: review.issues, attempts: attemptNumber },
              });
              return;
            }

            // 3c. FIXING in the SAME Codex session & SAME worktree
            await this.transitionTask(
              projectId,
              taskId,
              'REVIEWING',
              'FIXING',
              `Sending corrective prompt to Codex session (attempt ${attemptNumber}/${maxAttempts})`,
            );

            // Smart context reset: if the prior Codex execution on this task grew very large (>= 3M tokens),
            // start a fresh lightweight fix session instead of resuming a bloated multi-million-token thread.
            const lastCodexTokRes = await query<{ total_tokens: number }>(
              `SELECT total_tokens FROM agent_executions
               WHERE task_id = $1 AND agent_type = 'codex' AND total_tokens > 0
               ORDER BY started_at DESC LIMIT 1`,
              [taskId],
            );
            const lastCodexTokens = Number(lastCodexTokRes.rows[0]?.total_tokens || 0);
            const useFreshFixSession = lastCodexTokens >= 3_000_000;
            if (useFreshFixSession) {
              logger.info(
                { taskId, lastCodexTokens },
                'Prior Codex session exceeded 3M tokens — using fresh lightweight session for review fix',
              );
            }

            const fixPrompt = buildCodexFixPrompt({
              taskKey: task.task_key,
              attemptNumber,
              reviewSummary: review.summary,
              issues: review.issues,
              fixPrompt: review.fixPrompt || review.summary,
              reconstructedContext: useFreshFixSession
                ? `Task: ${task.title}\nChanged files in this worktree: ${diffSnap.changedFiles.slice(0, 25).join(', ')}\nInspect only the files mentioned in the issues above and apply targeted fixes.`
                : undefined,
            });

            let fixResult = await this.runTrackedAgent({
              projectId,
              taskId,
              sessionId: useFreshFixSession ? null : codexSessionDbId,
              agentType: 'codex',
              phase: 'fixing',
              workingDir: worktreePath,
              prompt: fixPrompt,
              model: task.codex_model || project.codex_model,
              effort: 'low',
              tmpDir: taskTmpDir,
              resumeExternalSessionId: useFreshFixSession ? undefined : codexExternalId,
            });

            if (useFreshFixSession && fixResult.sessionId) {
              codexExternalId = fixResult.sessionId;
              codexSessionDbId = null;
            }

            if (
              !useFreshFixSession &&
              fixResult.status === 'failed' &&
              codexExternalId &&
              /session|thread|not\s+found|unavailable/i.test(
                `${fixResult.errorMessage || ''} ${fixResult.rawStderr}`,
              )
            ) {
              logger.warn(
                { taskId, codexExternalId },
                'Codex session unavailable during fix; marking incident and reconstructing context',
              );
              await query(
                `UPDATE agent_sessions SET status = 'unavailable', last_error = $1, updated_at = NOW() WHERE id = $2`,
                [fixResult.errorMessage || 'Session unavailable during resume', codexSessionDbId],
              );
              const previousSessionId: string | null = codexSessionDbId;
              const newSess: { rows: Array<{ id: string }> } = await query<{ id: string }>(
                `INSERT INTO agent_sessions (project_id, task_id, agent_type, role, working_dir, worktree_path, branch_name, status, metadata)
                 VALUES ($1, $2, 'codex', 'implementation', $3, $3, $4, 'active', $5::jsonb) RETURNING id`,
                [
                  projectId,
                  taskId,
                  worktreePath,
                  branchName,
                  JSON.stringify({ reconstructedFrom: previousSessionId }),
                ],
              );
              codexSessionDbId = newSess.rows[0].id;
              codexExternalId = undefined;
              await query(`UPDATE tasks SET codex_session_id = $1 WHERE id = $2`, [
                codexSessionDbId,
                taskId,
              ]);

              const reconstructedPrompt = buildCodexFixPrompt({
                taskKey: task.task_key,
                attemptNumber,
                reviewSummary: review.summary,
                issues: review.issues,
                fixPrompt: review.fixPrompt || review.summary,
                reconstructedContext: `Task: ${task.title}\nDescription: ${task.description}\nChanged files so far: ${diffSnap.changedFiles.join(', ')}`,
              });

              fixResult = await this.runTrackedAgent({
                projectId,
                taskId,
                sessionId: codexSessionDbId,
                agentType: 'codex',
                phase: 'fixing',
                workingDir: worktreePath,
                prompt: reconstructedPrompt,
                model: project.codex_model,
              });
              if (fixResult.sessionId) {
                codexExternalId = fixResult.sessionId;
                await query(
                  `UPDATE agent_sessions SET external_session_id = $1, updated_at = NOW() WHERE id = $2`,
                  [codexExternalId, codexSessionDbId],
                );
              }
            }

            if (fixResult.status !== 'succeeded') {
              await this.handleTaskAgentFailure(projectId, taskId, 'FIXING', 'codex', fixResult);
              return;
            }

            continue;
          }

          // APPROVED! Check sensitive-changes security gate
          const sensitiveReasons = detectSensitiveChanges(diffSnap.changedFiles, diffSnap.diff);
          if (sensitiveReasons.length > 0) {
            const gateOk = await this.hasApprovedGate(projectId, taskId, 'security_gate');
            if (!gateOk) {
              await this.transitionTask(
                projectId,
                taskId,
                'REVIEWING',
                'AWAITING_HUMAN',
                `Security gate triggered: ${sensitiveReasons.join('; ')}`,
              );
              await this.createApprovalGate({
                projectId,
                taskId,
                gateType: 'security_gate',
                title: `Security approval required for ${task.task_key}`,
                description: sensitiveReasons.join('\n'),
                payload: { reasons: sensitiveReasons, changedFiles: diffSnap.changedFiles },
              });
              return;
            }
          }

          approvedReviewSummary = review.summary;
          break;
        }
      }

      // 4-6. Strict per-project FIFO integration queue:
      // Only ONE task merges into dev_branch, updates docs, runs post-merge verification, and pushes at a time.
      const integratedCommitHash = await this.withProjectIntegrationQueue(projectId, async () => {
        const currentState = (await this.getTask(taskId))?.status || 'REVIEWING';
        await this.transitionTask(
          projectId,
          taskId,
          currentState,
          'COMMITTING',
          priorApproved
            ? 'Resuming already-approved task directly into commit & integration queue'
            : 'Committing and integrating approved code changes (queued)',
        );

        const commitMsg =
          gitPolicy.commitConvention === 'conventional'
            ? `feat(${task.task_key.toLowerCase()}): ${task.title}`
            : `${task.task_key}: ${task.title}`;

        if (gitPolicy.autoCommit) {
          await gitService.commitWorktreeChanges(worktreePath, commitMsg);
        }

        let mergeRes = await gitService.integrateTaskBranch({
          repoPath: project.repo_path,
          devBranch: project.dev_branch,
          taskBranch: branchName,
          mergeStrategy: gitPolicy.mergeStrategy,
          commitMessage: `merge(${task.task_key.toLowerCase()}): ${task.title}`,
        });

        // Auto-resolve code merge conflicts via Codex (1 attempt) before escalating to human approval
        if (!mergeRes.merged && mergeRes.conflict) {
          const freshProjForConflict = await this.getProject(projectId);
          if (freshProjForConflict && !this.isAgentCoolingDown(freshProjForConflict, 'codex')) {
            logger.warn(
              { projectId, taskId, conflictFiles: mergeRes.conflictFiles },
              'Code merge conflict detected — attempting automatic resolution via Codex in worktree',
            );
            const wtMerge = await gitService.startMergeDevIntoWorktree(
              worktreePath,
              project.dev_branch,
            );
            if (wtMerge.conflicted) {
              const conflictPrompt = [
                `MERGE CONFLICT RESOLUTION for task ${task.task_key} (${task.title}).`,
                `Merging latest \`${project.dev_branch}\` into your task worktree produced Git conflict markers in:`,
                ...wtMerge.conflictFiles.map((f) => `- ${f}`),
                '',
                `Instructions:`,
                `1. Inspect and resolve ALL conflict markers (<<<<<<< / ======= / >>>>>>>) cleanly, preserving BOTH the latest \`${project.dev_branch}\` changes AND all requirements of ${task.task_key}.`,
                `2. Do NOT drop features or break API contracts introduced by other merged tasks.`,
                `3. Run verification commands (${(task.verification_commands.length > 0 ? task.verification_commands : project.verification_commands).join(' ; ') || 'project tests'}) and confirm everything builds and passes.`,
              ].join('\n');

              const conflictFixRes = await this.runTrackedAgent({
                projectId,
                taskId,
                sessionId: codexSessionDbId,
                agentType: 'codex',
                phase: 'fixing',
                workingDir: worktreePath,
                prompt: conflictPrompt,
                model: project.codex_model,
                effort: 'low',
              });

              if (conflictFixRes.status === 'rate_limited' || conflictFixRes.status === 'auth_expired') {
                await gitService.abortMergeIfInProgress(worktreePath);
                await this.handleTaskAgentFailure(projectId, taskId, 'COMMITTING', 'codex', conflictFixRes);
                return null;
              }
              if (conflictFixRes.status === 'succeeded') {
                const verifyCmds =
                  task.verification_commands.length > 0
                    ? task.verification_commands
                    : project.verification_commands;
                const verif =
                  verifyCmds.length > 0
                    ? await runVerificationCommands({
                        workingDir: worktreePath,
                        commands: verifyCmds,
                        allowedPrefixes: project.allowed_command_prefixes,
                        projectId,
                        taskId,
                        taskKey: task.task_key,
                      })
                    : { allPassed: true, results: [] };
                if (verif.allPassed) {
                  await gitService.commitWorktreeChanges(
                    worktreePath,
                    `merge(${task.task_key.toLowerCase()}): resolve merge conflicts with ${project.dev_branch}`,
                  );
                  mergeRes = await gitService.integrateTaskBranch({
                    repoPath: project.repo_path,
                    devBranch: project.dev_branch,
                    taskBranch: branchName,
                    mergeStrategy: gitPolicy.mergeStrategy,
                    commitMessage: `merge(${task.task_key.toLowerCase()}): ${task.title}`,
                  });
                } else {
                  await gitService.abortMergeIfInProgress(worktreePath);
                }
              } else {
                await gitService.abortMergeIfInProgress(worktreePath);
              }
            }
          }
        }

        if (!mergeRes.merged) {
          await this.transitionTask(
            projectId,
            taskId,
            'COMMITTING',
            'AWAITING_HUMAN',
            mergeRes.conflict
              ? `Merge conflict in files: ${mergeRes.conflictFiles.join(', ')}`
              : mergeRes.error || 'Merge failed',
          );
          await this.createApprovalGate({
            projectId,
            taskId,
            gateType: 'merge_conflict',
            title: `Merge issue integrating ${task.task_key} into ${project.dev_branch}`,
            description: mergeRes.error || `Conflicting files: ${mergeRes.conflictFiles.join(', ')}`,
            payload: { conflictFiles: mergeRes.conflictFiles },
          });
          return null;
        }

        // 5. UPDATING_DOCUMENTATION (Claude) sequentially on dev_branch (skip if Claude is cooling down)
        const freshProjForDocs = await this.getProject(projectId);
        if (!freshProjForDocs || !this.isAgentCoolingDown(freshProjForDocs, 'claude')) {
          await this.transitionTask(
            projectId,
            taskId,
            'COMMITTING',
            'UPDATING_DOCUMENTATION',
            'Updating project documentation on development branch after integration',
          );
          await this.runClaudeDocsUpdate({
            project,
            task: (await this.getTask(taskId))!,
            worktreePath: project.repo_path,
            changedFiles: lastChangedFiles,
            reviewSummary: approvedReviewSummary,
          });
          if (gitPolicy.autoCommit) {
            await gitService.commitWorktreeChanges(
              project.repo_path,
              `docs(${task.task_key.toLowerCase()}): update project documentation`,
            );
          }
        } else {
          logger.info(
            { projectId, taskId },
            'Skipping Claude documentation update because Claude is in quota cooldown',
          );
          await this.transitionTask(
            projectId,
            taskId,
            'COMMITTING',
            'UPDATING_DOCUMENTATION',
            'Skipped docs update while Claude is in quota cooldown',
          );
        }

        // If dev_branch moved during parallel work, run post-merge integration tests
        const finalCommands =
          task.verification_commands.length > 0
            ? task.verification_commands
            : project.verification_commands;
        if (mergeRes.alteredReviewedCode && finalCommands.length > 0) {
          let postMergeVerif = await runVerificationCommands({
            workingDir: project.repo_path,
            commands: finalCommands,
            allowedPrefixes: project.allowed_command_prefixes,
            projectId,
            taskId,
            taskKey: task.task_key,
          });

          // Auto-fix post-merge integration failures via Codex (up to 2 attempts) before escalating to human
          if (!postMergeVerif.allPassed) {
            const freshProjForFix = await this.getProject(projectId);
            if (freshProjForFix && !this.isAgentCoolingDown(freshProjForFix, 'codex')) {
              for (let fixAttempt = 1; fixAttempt <= 2 && !postMergeVerif.allPassed; fixAttempt++) {
                const failureSummary = postMergeVerif.results
                  .filter((r) => !r.passed)
                  .map(
                    (r) =>
                      `Command: ${r.command} (exit ${r.exitCode})\nSTDOUT:\n${r.stdout.slice(-2500)}\nSTDERR:\n${r.stderr.slice(-2500)}`,
                  )
                  .join('\n\n---\n\n');

                logger.warn(
                  { projectId, taskId, fixAttempt },
                  'Post-merge integration test failed — attempting automatic fix via Codex on dev branch',
                );
                const pmFixRes = await this.runTrackedAgent({
                  projectId,
                  taskId,
                  sessionId: codexSessionDbId,
                  agentType: 'codex',
                  phase: 'fixing',
                  workingDir: project.repo_path,
                  prompt: [
                    `POST-MERGE INTEGRATION FIX (Attempt ${fixAttempt}/2) for ${task.task_key}: ${task.title}`,
                    `Your task merged cleanly into \`${project.dev_branch}\`, which had parallel changes from another task, causing post-merge verification to fail.`,
                    `Make the smallest targeted fix on \`${project.dev_branch}\` so ALL commands pass without reverting other merged tasks' features.`,
                    '',
                    `=== FAILED VERIFICATION OUTPUT ===`,
                    failureSummary,
                  ].join('\n'),
                  model: project.codex_model,
                  effort: 'low',
                });
                if (pmFixRes.status === 'rate_limited' || pmFixRes.status === 'auth_expired') {
                  await this.handleTaskAgentFailure(
                    projectId,
                    taskId,
                    'UPDATING_DOCUMENTATION',
                    'codex',
                    pmFixRes,
                  );
                  return null;
                }
                if (pmFixRes.status !== 'succeeded') break;

                postMergeVerif = await runVerificationCommands({
                  workingDir: project.repo_path,
                  commands: finalCommands,
                  allowedPrefixes: project.allowed_command_prefixes,
                  projectId,
                  taskId,
                  taskKey: task.task_key,
                });
                if (postMergeVerif.allPassed && gitPolicy.autoCommit) {
                  await gitService.commitWorktreeChanges(
                    project.repo_path,
                    `fix(${task.task_key.toLowerCase()}): resolve post-merge integration test failure`,
                  );
                }
              }
            }
          }

          if (!postMergeVerif.allPassed) {
            await this.transitionTask(
              projectId,
              taskId,
              'UPDATING_DOCUMENTATION',
              'AWAITING_HUMAN',
              'Post-merge integration tests failed on development branch',
            );
            await this.createApprovalGate({
              projectId,
              taskId,
              gateType: 'human_intervention',
              title: `Post-merge integration test failure for ${task.task_key}`,
              description: 'Integration tests failed after merging parallel task into dev branch.',
              payload: { results: postMergeVerif.results },
            });
            return null;
          }
        }

        const commitHash = await gitService.getHeadCommit(project.repo_path);
        await query(`UPDATE tasks SET commit_hash = $1, updated_at = NOW() WHERE id = $2`, [
          commitHash,
          taskId,
        ]);

        // 6. PUSHING
        await this.transitionTask(
          projectId,
          taskId,
          'UPDATING_DOCUMENTATION',
          'PUSHING',
          'Pushing approved changes',
        );
        if (gitPolicy.autoPush) {
          try {
            await gitService.pushBranch({
              repoPath: project.repo_path,
              branch: project.dev_branch,
              gitPolicy,
            });
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            await this.transitionTask(
              projectId,
              taskId,
              'PUSHING',
              'AWAITING_HUMAN',
              `Git push failed: ${msg}`,
            );
            await this.createApprovalGate({
              projectId,
              taskId,
              gateType: 'human_intervention',
              title: `Git push failed for ${task.task_key}`,
              description: msg,
            });
            return null;
          }
        }

        return commitHash;
      });

      if (!integratedCommitHash) return;
      const commitHash = integratedCommitHash;

      // Cleanup worktree and safely delete merged local task branch
      await gitService.removeTaskWorktree(project.repo_path, worktreePath).catch(() => {});
      await gitService.deleteLocalBranch(project.repo_path, branchName).catch(() => {});

      // 7. COMPLETED (always clear lease_owner & lease_expires_at unconditionally)
      await query(
        `UPDATE tasks SET completed_at = NOW(), worktree_path = NULL, lease_owner = NULL, lease_expires_at = NULL WHERE id = $1`,
        [taskId],
      );
      await this.transitionTask(
        projectId,
        taskId,
        'PUSHING',
        'COMPLETED',
        `Completed and integrated at commit ${commitHash}`,
        'orchestrator',
        { commitHash },
      );

      // Mark Codex session completed
      if (codexSessionDbId) {
        await query(`UPDATE agent_sessions SET status = 'completed', updated_at = NOW() WHERE id = $1`, [
          codexSessionDbId,
        ]);
      }

      // Trigger next eligible tasks immediately
      this.tick().catch((err) => logger.error({ err }, 'Post-completion tick failed'));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error({ err, taskId }, 'Unhandled error in task lifecycle');
      await query(`UPDATE tasks SET last_error = $1, updated_at = NOW() WHERE id = $2`, [
        msg,
        taskId,
      ]);
      const current = await this.getTask(taskId);
      if (current && !['COMPLETED', 'CANCELLED', 'SKIPPED', 'AWAITING_HUMAN'].includes(current.status)) {
        await query(
          `UPDATE tasks SET lease_owner = NULL, lease_expires_at = NULL WHERE id = $1`,
          [taskId],
        );
        await this.transitionTask(projectId, taskId, current.status, 'FAILED', msg);
        await notificationService.notify({
          projectId,
          taskId,
          eventType: 'critical_error',
          severity: 'error',
          title: `Task ${current.task_key} failed`,
          message: msg,
        });
      }
    } finally {
      clearInterval(heartbeat);
      await this.releaseTaskLease(taskId).catch(() => {});
      if (worktreePathForCleanup) {
        const killed = await cleanupOrphanWorktreeProcesses(worktreePathForCleanup).catch(() => 0);
        if (killed > 0) {
          logger.info(
            { projectId, taskId, worktreePath: worktreePathForCleanup, killed },
            'Cleaned up orphaned child processes after task completion',
          );
        }
      }
      if (taskKeyForCleanup) {
        await cleanupTaskTmpDir(taskKeyForCleanup).catch(() => {});
      }
      await cleanupStaleTempDirs().catch(() => {});
    }
  }

  private async runClaudeReview(params: {
    project: ProjectRow;
    task: TaskRow;
    worktreePath: string;
    attemptNumber: number;
    diffSnap: { diff: string; changedFiles: string[] };
    verification: Awaited<ReturnType<typeof runVerificationCommands>>;
    scopeViolations: string[];
    previousReviews: Array<{ attemptNumber: number; decision: string; summary: string }>;
  }): Promise<{ review: ReturnType<typeof ReviewOutputSchema.parse>; executionId: string } | null> {
    const { project, task } = params;
    let reviewSessionDbId = task.claude_review_session_id;
    let reviewExternalId: string | undefined;
    let isNew = false;

    if (reviewSessionDbId) {
      const s = await query<{ external_session_id: string | null }>(
        `SELECT external_session_id FROM agent_sessions WHERE id = $1`,
        [reviewSessionDbId],
      );
      reviewExternalId = s.rows[0]?.external_session_id || undefined;
    } else {
      isNew = true;
      reviewExternalId = crypto.randomUUID();
      const ins = await query<{ id: string }>(
        `INSERT INTO agent_sessions (project_id, task_id, agent_type, role, external_session_id, working_dir, worktree_path, status)
         VALUES ($1, $2, 'claude', 'review', $3, $4, $4, 'active') RETURNING id`,
        [project.id, task.id, reviewExternalId, params.worktreePath],
      );
      reviewSessionDbId = ins.rows[0].id;
      await query(`UPDATE tasks SET claude_review_session_id = $1 WHERE id = $2`, [
        reviewSessionDbId,
        task.id,
      ]);
    }

    const [coveredTestScenarios, humanGuidanceRes] = await Promise.all([
      extractCoveredTestScenarios(params.worktreePath, params.diffSnap.changedFiles),
      query<{ human_response: string; draft_by_name: string | null; assigned_to_name: string | null }>(
        `SELECT human_response, draft_by_name, assigned_to_name
         FROM human_approvals
         WHERE task_id = $1 AND status = 'approved'
           AND human_response IS NOT NULL AND TRIM(human_response) != ''
         ORDER BY resolved_at ASC`,
        [task.id],
      ),
    ]);
    const humanGuidance = humanGuidanceRes.rows.map((g) => {
      const who = g.draft_by_name || g.assigned_to_name;
      return who ? `[Approved specialist answer from ${who}] ${g.human_response}` : g.human_response;
    });

    const basePrompt = buildClaudeReviewPrompt({
      taskKey: task.task_key,
      title: task.title,
      description: task.description,
      acceptanceCriteria: task.acceptance_criteria,
      allowedFiles: task.allowed_files,
      attemptNumber: params.attemptNumber,
      changedFiles: params.diffSnap.changedFiles,
      gitDiff: params.diffSnap.diff,
      verification: params.verification,
      previousReviews: params.previousReviews,
      scopeViolations: params.scopeViolations,
      coveredTestScenarios,
      humanGuidance,
    });

    // Retry once on malformed structured output
    for (let parseTry = 0; parseTry < 2; parseTry++) {
      const prompt =
        parseTry === 0
          ? basePrompt
          : `${basePrompt}\n\nYour previous output was not valid JSON matching the schema. Return ONLY valid JSON.`;

      const taskReviewModel = task.review_model || project.claude_model;
      const taskReviewEffort = task.review_effort || project.claude_effort || 'medium';

      let execOut = await this.runTrackedAgentWithId({
        projectId: project.id,
        taskId: task.id,
        sessionId: reviewSessionDbId,
        agentType: 'claude',
        phase: 'reviewing',
        workingDir: params.worktreePath,
        prompt,
        model: taskReviewModel,
        effort: taskReviewEffort,
        systemPrompt: CLAUDE_ARCHITECT_SYSTEM_PROMPT,
        externalSessionId: isNew && parseTry === 0 ? reviewExternalId : undefined,
        resumeExternalSessionId: isNew && parseTry === 0 ? undefined : reviewExternalId,
        jsonSchema: REVIEW_JSON_SCHEMA,
        readOnly: true,
      });

      // If --resume failed because the prior Claude session was never saved (e.g. spawn error/restart),
      // seamlessly start a fresh Claude review session and update the task record.
      if (
        execOut.result.status === 'failed' &&
        /no\s+conversation\s+found\s+with\s+session\s+id/i.test(
          `${execOut.result.errorMessage || ''} ${execOut.result.rawStderr}`,
        )
      ) {
        logger.warn(
          { taskId: task.id, reviewExternalId },
          'Claude review session not found on disk; starting fresh review session',
        );
        const freshExtId = crypto.randomUUID();
        const freshIns = await query<{ id: string }>(
          `INSERT INTO agent_sessions (project_id, task_id, agent_type, role, external_session_id, working_dir, worktree_path, status)
           VALUES ($1, $2, 'claude', 'review', $3, $4, $4, 'active') RETURNING id`,
          [project.id, task.id, freshExtId, params.worktreePath],
        );
        reviewSessionDbId = freshIns.rows[0].id;
        reviewExternalId = freshExtId;
        await query(`UPDATE tasks SET claude_review_session_id = $1 WHERE id = $2`, [
          reviewSessionDbId,
          task.id,
        ]);

        execOut = await this.runTrackedAgentWithId({
          projectId: project.id,
          taskId: task.id,
          sessionId: reviewSessionDbId,
          agentType: 'claude',
          phase: 'reviewing',
          workingDir: params.worktreePath,
          prompt,
          model: project.claude_model,
          systemPrompt: CLAUDE_ARCHITECT_SYSTEM_PROMPT,
          externalSessionId: freshExtId,
          jsonSchema: REVIEW_JSON_SCHEMA,
          readOnly: true,
        });
      }

      if (execOut.result.status !== 'succeeded') {
        await this.handleTaskAgentFailure(
          project.id,
          task.id,
          'REVIEWING',
          'claude',
          execOut.result,
        );
        return null;
      }

      const parsed = ReviewOutputSchema.safeParse(execOut.result.structuredOutput);
      if (parsed.success) {
        return { review: parsed.data, executionId: execOut.executionId };
      }
      isNew = false;
    }

    await this.transitionTask(
      project.id,
      task.id,
      'REVIEWING',
      'AWAITING_HUMAN',
      'Claude returned invalid structured review output after retry',
    );
    await this.createApprovalGate({
      projectId: project.id,
      taskId: task.id,
      gateType: 'human_intervention',
      title: `Invalid review schema output for ${task.task_key}`,
      description: 'Claude review response could not be validated against ReviewOutputSchema.',
    });
    return null;
  }

  private async runClaudeDocsUpdate(params: {
    project: ProjectRow;
    task: TaskRow;
    worktreePath: string;
    changedFiles: string[];
    reviewSummary: string;
  }): Promise<void> {
    const docSessionExtId = crypto.randomUUID();
    const sessIns = await query<{ id: string }>(
      `INSERT INTO agent_sessions (project_id, task_id, agent_type, role, external_session_id, working_dir, worktree_path, status)
       VALUES ($1, $2, 'claude', 'documentation', $3, $4, $4, 'active') RETURNING id`,
      [params.project.id, params.task.id, docSessionExtId, params.worktreePath],
    );
    const dbSessionId = sessIns.rows[0].id;

    const docsGuidanceRes = await query<{ human_response: string }>(
      `SELECT human_response
       FROM human_approvals
       WHERE task_id = $1 AND status = 'approved'
         AND human_response IS NOT NULL AND TRIM(human_response) != ''
       ORDER BY resolved_at ASC`,
      [params.task.id],
    );
    const prompt = buildClaudeDocsUpdatePrompt({
      taskKey: params.task.task_key,
      title: params.task.title,
      description: params.task.description,
      changedFiles: params.changedFiles,
      docsPaths: params.project.docs_paths,
      reviewSummary: params.reviewSummary,
      humanGuidance: docsGuidanceRes.rows.map((r) => r.human_response),
    });

    const result = await this.runTrackedAgent({
      projectId: params.project.id,
      taskId: params.task.id,
      sessionId: dbSessionId,
      agentType: 'claude',
      phase: 'documentation',
      workingDir: params.worktreePath,
      prompt,
      model: params.project.claude_docs_model || 'sonnet',
      systemPrompt: CLAUDE_ARCHITECT_SYSTEM_PROMPT,
      externalSessionId: docSessionExtId,
      jsonSchema: DOCS_UPDATE_JSON_SCHEMA,
      allowedTools: ['Read', 'Glob', 'Grep', 'Edit', 'Write'],
    });

    if (result.status === 'succeeded' && result.structuredOutput) {
      DocsUpdateOutputSchema.safeParse(result.structuredOutput);
    }
    await query(`UPDATE agent_sessions SET status = 'completed', updated_at = NOW() WHERE id = $1`, [
      dbSessionId,
    ]);
  }

  // -------------------------------------------------------------------------
  // Manual Controls & Session Messaging
  // -------------------------------------------------------------------------

  async pauseProject(projectId: string): Promise<void> {
    await query(`UPDATE projects SET status = 'PAUSED', updated_at = NOW() WHERE id = $1`, [
      projectId,
    ]);
    eventBus.emitEvent({ type: 'project.updated', projectId, payload: { status: 'PAUSED' } });
  }

  async resumeProject(projectId: string): Promise<void> {
    await query(
      `UPDATE projects
       SET status = 'ACTIVE',
           auto_resume_at = NULL,
           claude_cooldown_until = NULL,
           codex_cooldown_until = NULL,
           pause_reason = NULL,
           updated_at = NOW()
       WHERE id = $1`,
      [projectId],
    );
    await query(
      `UPDATE human_approvals
       SET status = 'approved', resolved_by = 'human', resolution_note = 'Resumed manually', resolved_at = NOW()
       WHERE project_id = $1 AND gate_type = 'rate_limit' AND status = 'pending'`,
      [projectId],
    );
    eventBus.emitEvent({
      type: 'project.updated',
      projectId,
      payload: {
        status: 'ACTIVE',
        autoResumeAt: null,
        claudeCooldownUntil: null,
        codexCooldownUntil: null,
        pauseReason: null,
      },
    });
    this.tick().catch((err) => logger.error({ err }, 'Resume tick failed'));
  }

  async cancelTask(taskId: string): Promise<{ killedProcesses: number }> {
    const task = await this.getTask(taskId);
    if (!task) throw new Error('Task not found');
    const killedProcesses = processRegistry.cancelByTask(taskId);
    await this.transitionTask(
      task.project_id,
      taskId,
      task.status,
      'CANCELLED',
      'Cancelled by user',
      'human',
    );
    await this.releaseTaskLease(taskId);
    return { killedProcesses };
  }

  async retryTask(taskId: string, resetSession = false): Promise<void> {
    const task = await this.getTask(taskId);
    if (!task) throw new Error('Task not found');
    if (resetSession) {
      await query(
        `UPDATE tasks SET codex_session_id = NULL, review_attempts = 0, last_error = NULL WHERE id = $1`,
        [taskId],
      );
    } else {
      await query(`UPDATE tasks SET last_error = NULL WHERE id = $1`, [taskId]);
    }
    await this.transitionTask(
      task.project_id,
      taskId,
      task.status,
      'TASK_READY',
      resetSession ? 'Reassigned/retried with fresh session' : 'Retried by user',
      'human',
    );
    this.tick().catch((err) => logger.error({ err }, 'Retry tick failed'));
  }

  async skipTask(taskId: string, reason = 'Skipped by user'): Promise<void> {
    const task = await this.getTask(taskId);
    if (!task) throw new Error('Task not found');
    processRegistry.cancelByTask(taskId);
    await this.transitionTask(task.project_id, taskId, task.status, 'SKIPPED', reason, 'human');
    this.tick().catch((err) => logger.error({ err }, 'Skip tick failed'));
  }

  async resolveApproval(
    approvalId: string,
    decision: 'approved' | 'rejected',
    note?: string,
    humanResponse?: string,
  ): Promise<void> {
    const res = await query<{
      id: string;
      project_id: string;
      task_id: string | null;
      gate_type: string;
      payload: Record<string, unknown> | null;
    }>(
      `UPDATE human_approvals
       SET status = $1,
           resolution_note = $2,
           human_response = COALESCE($3, human_response),
           resolved_by = 'human',
           resolved_at = NOW()
       WHERE id = $4 AND status = 'pending'
       RETURNING id, project_id, task_id, gate_type, payload`,
      [decision, note ?? null, humanResponse?.trim() || null, approvalId],
    );
    if (res.rowCount === 0) throw new Error('Pending approval not found');
    const approval = res.rows[0];

    eventBus.emitEvent({
      type: 'approval.resolved',
      projectId: approval.project_id,
      taskId: approval.task_id ?? undefined,
      payload: { id: approvalId, decision, note, humanResponse: humanResponse?.trim() || undefined },
    });

    if (approval.gate_type === 'plan_approval' && decision === 'approved') {
      await this.approvePlanAndStart(approval.project_id, true);
      return;
    }

    if (decision === 'approved') {
      if (approval.payload?.isBudgetCheckpoint) {
        await advanceBudgetCheckpoint(approval.project_id);
        await this.resumeProject(approval.project_id);
        return;
      }
      if (approval.task_id) {
        const task = await this.getTask(approval.task_id);
        if (task?.executor === 'human') {
          const outputText = humanResponse?.trim() || note?.trim() || 'Completed by human';
          await query(
            `UPDATE tasks
             SET human_output = $1,
                 completed_at = NOW(),
                 updated_at = NOW()
             WHERE id = $2`,
            [outputText, approval.task_id],
          );
          await this.transitionTask(
            approval.project_id,
            approval.task_id,
            task.status,
            'COMPLETED',
            `Human action task completed: ${outputText.slice(0, 200)}`,
            'human',
          );
          void this.tick();
          return;
        }
        await this.retryTask(approval.task_id, false);
      }
      if (approval.gate_type === 'rate_limit' || approval.gate_type === 'auth_expired') {
        await this.resumeProject(approval.project_id);
      }
    } else if (approval.task_id) {
      const task = await this.getTask(approval.task_id);
      if (task) {
        await this.transitionTask(
          approval.project_id,
          approval.task_id,
          task.status,
          'CANCELLED',
          `Approval rejected by human: ${note || 'no note'}`,
          'human',
        );
      }
    }
  }

  async sendManualSessionMessage(sessionId: string, message: string) {
    const sessRes = await query<{
      id: string;
      project_id: string;
      task_id: string | null;
      agent_type: 'claude' | 'codex';
      external_session_id: string | null;
      working_dir: string;
      worktree_path: string | null;
    }>(`SELECT * FROM agent_sessions WHERE id = $1`, [sessionId]);
    if (sessRes.rowCount === 0) throw new Error('Agent session not found');
    const sess = sessRes.rows[0];
    const project = await this.getProject(sess.project_id);
    if (!project) throw new Error('Project not found');

    const result = await this.runTrackedAgent({
      projectId: sess.project_id,
      taskId: sess.task_id,
      sessionId: sess.id,
      agentType: sess.agent_type,
      phase: 'manual',
      workingDir: sess.worktree_path || sess.working_dir,
      prompt: message,
      model: sess.agent_type === 'claude' ? project.claude_model : project.codex_model,
      resumeExternalSessionId: sess.external_session_id || undefined,
    });

    return result;
  }

  // -------------------------------------------------------------------------
  // Tracked Agent Execution & Failure Handling
  // -------------------------------------------------------------------------

  private async runTrackedAgent(params: {
    projectId: string;
    taskId: string | null;
    sessionId: string | null;
    agentType: 'claude' | 'codex';
    phase: 'refinement' | 'planning' | 'implementing' | 'fixing' | 'reviewing' | 'documentation' | 'manual';
    workingDir: string;
    prompt: string;
    model?: string | null;
    effort?: string | null;
    systemPrompt?: string;
    externalSessionId?: string;
    resumeExternalSessionId?: string;
    jsonSchema?: Record<string, unknown>;
    readOnly?: boolean;
    allowedTools?: string[];
    tmpDir?: string;
  }): Promise<AgentExecutionResult> {
    const out = await this.runTrackedAgentWithId(params);
    return out.result;
  }

  private async runTrackedAgentWithId(params: {
    projectId: string;
    taskId: string | null;
    sessionId: string | null;
    agentType: 'claude' | 'codex';
    phase: 'refinement' | 'planning' | 'implementing' | 'fixing' | 'reviewing' | 'documentation' | 'manual';
    workingDir: string;
    prompt: string;
    model?: string | null;
    effort?: string | null;
    systemPrompt?: string;
    externalSessionId?: string;
    resumeExternalSessionId?: string;
    jsonSchema?: Record<string, unknown>;
    readOnly?: boolean;
    allowedTools?: string[];
    tmpDir?: string;
  }): Promise<{ executionId: string; result: AgentExecutionResult }> {
    // Automatically resolve project effort level & global communication language directive
    const [proj, sysSettings] = await Promise.all([
      this.getProject(params.projectId),
      getSystemSettings(),
    ]);
    let resolvedEffort = params.effort ?? null;
    if (!resolvedEffort && proj) {
      if (params.agentType === 'codex') {
        resolvedEffort = proj.codex_effort || 'medium';
      } else if (params.phase === 'documentation') {
        resolvedEffort = proj.claude_docs_effort || 'low';
      } else {
        resolvedEffort = proj.claude_effort || 'medium';
      }
    }
    const langDirective = buildLanguageDirective(sysSettings.responseLanguage);
    const effectivePrompt = langDirective
      ? `${params.prompt}\n\n${langDirective}`
      : params.prompt;

    const ins = await query<{ id: string }>(
      `INSERT INTO agent_executions (project_id, task_id, session_id, agent_type, phase, prompt, model_used, effort_level, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'running') RETURNING id`,
      [
        params.projectId,
        params.taskId,
        params.sessionId,
        params.agentType,
        params.phase,
        params.prompt.slice(0, 2000),
        params.model ?? null,
        resolvedEffort,
      ],
    );
    const executionId = ins.rows[0].id;

    eventBus.emitEvent({
      type: 'agent.started',
      projectId: params.projectId,
      taskId: params.taskId ?? undefined,
      executionId,
      payload: { agentType: params.agentType, phase: params.phase, effort: resolvedEffort },
    });

    const providerId = this.resolveProviderForPhase(proj, params.phase, params.agentType);
    const resolvedModel = this.resolveModelForPhase(proj, params.phase, params.model);
    const adapter = await this.providerRegistry.getAdapterAsync(providerId);
    const brokerToken =
      params.agentType === 'codex' && params.taskId
        ? issueBrokerToken(params.projectId, params.taskId)
        : null;
    const extraEnv = brokerToken
      ? {
          BEETHOVEN_BROKER_URL: `http://127.0.0.1:${config.port}`,
          BEETHOVEN_BROKER_TOKEN: brokerToken,
        }
      : undefined;

    const executeRun = () =>
      adapter.run({
        workingDir: params.workingDir,
        prompt: effectivePrompt,
        sessionId: params.externalSessionId,
        resumeSessionId: params.resumeExternalSessionId,
        model: resolvedModel,
        effort: resolvedEffort,
        jsonSchema: params.jsonSchema,
        systemPrompt: params.systemPrompt,
        readOnly: params.readOnly,
        allowedTools: params.allowedTools,
        tmpDir: params.tmpDir,
        extraEnv,
        executionId,
        onSpawn: (pid, child) => {
          processRegistry.register({
            executionId,
            taskId: params.taskId ?? undefined,
            projectId: params.projectId,
            pid,
            child,
            startedAt: Date.now(),
          });
          query(`UPDATE agent_executions SET pid = $1 WHERE id = $2`, [pid, executionId]).catch(
            () => {},
          );
        },
        onStdout: (chunk) => {
          eventBus.emitEvent({
            type: 'agent.output',
            projectId: params.projectId,
            taskId: params.taskId ?? undefined,
            executionId,
            payload: { stream: 'stdout', agentType: params.agentType, chunk },
          });
        },
        onStderr: (chunk) => {
          eventBus.emitEvent({
            type: 'agent.output',
            projectId: params.projectId,
            taskId: params.taskId ?? undefined,
            executionId,
            payload: { stream: 'stderr', agentType: params.agentType, chunk },
          });
        },
      });

    // Enforce maxConcurrentClaudeExecutions (default 1) for workstation resource safety
    let result: AgentExecutionResult;
    try {
      result =
        params.agentType === 'claude'
          ? await this.claudeSemaphore.run(executeRun)
          : await executeRun();
    } finally {
      revokeBrokerToken(brokerToken);
      processRegistry.unregister(executionId);
    }

    // Save full prompt, stdout, stderr, and parsed output to an external JSON file
    // so SQLite stays compact and fast, keeping only log_file_path + compact prompt preview in DB.
    let logFilePath: string | null = null;
    try {
      logFilePath = await saveExecutionLogFile({
        id: executionId,
        projectId: params.projectId,
        taskId: params.taskId,
        sessionId: params.sessionId,
        agentType: params.agentType,
        phase: params.phase,
        status: result.status,
        exitCode: result.exitCode,
        durationMs: result.durationMs,
        prompt: params.prompt,
        parsedOutput: result.structuredOutput,
        rawStdout: result.rawStdout,
        rawStderr: result.rawStderr,
        errorMessage: result.errorMessage ?? null,
        savedAt: new Date().toISOString(),
      });
    } catch (err) {
      logger.warn({ err, executionId }, 'Failed to write external execution log JSON');
    }

    const usage = extractUsageMetrics(providerId, result.rawStdout, params.model);

    // Detect CLI flag/syntax drift on failed executions so the user is alerted to self-heal
    if (result.status === 'failed') {
      const driftReason = detectCliFlagDriftError(result.rawStderr, result.rawStdout);
      if (driftReason) {
        await markProviderDrift(providerId, driftReason);
        await notificationService.notify({
          projectId: params.projectId,
          taskId: params.taskId,
          eventType: 'provider_cli_drift',
          severity: 'warning',
          title: `⚠️ CLI Drift Detected for "${providerId}"`,
          message: `${driftReason}. Open Global Settings → AI CLI Providers and click "Repair / Verify Profile".`,
        });
      }
    }

    await query(
      `UPDATE agent_executions
       SET status = $1, exit_code = $2, prompt = $3, raw_stdout = '', raw_stderr = '',
           parsed_output = $4::jsonb, duration_ms = $5, error_message = $6, log_file_path = $7,
           model_used = $8, input_tokens = $9, output_tokens = $10, cached_tokens = $11,
           total_tokens = $12, cost_usd = $13, provider = $14, finished_at = NOW()
       WHERE id = $15`,
      [
        result.status,
        result.exitCode,
        params.prompt.slice(0, 2000),
        result.structuredOutput !== undefined ? JSON.stringify(result.structuredOutput) : null,
        result.durationMs,
        result.errorMessage ?? null,
        logFilePath,
        usage.modelUsed,
        usage.inputTokens,
        usage.outputTokens,
        usage.cachedTokens,
        usage.totalTokens,
        usage.costUsd,
        providerId,
        executionId,
      ],
    );

    // Enforce per-project API cost guardrails (Hard Budget Limit & Spend Checkpoint Pause)
    try {
      const budget = await evaluateProjectBudget(params.projectId);
      if (budget.action === 'hard_stop') {
        const reason = `Hard budget limit reached ($${budget.totalCostUsd.toFixed(2)} / $${budget.limitUsd?.toFixed(2)}) — project paused`;
        await query(
          `UPDATE projects SET status = 'PAUSED', auto_resume_at = NULL, pause_reason = $1, updated_at = NOW() WHERE id = $2`,
          [reason, params.projectId],
        );
        eventBus.emitEvent({
          type: 'project.updated',
          projectId: params.projectId,
          payload: { status: 'PAUSED', autoResumeAt: null, pauseReason: reason },
        });
        await notificationService.notify({
          projectId: params.projectId,
          taskId: params.taskId,
          eventType: 'budget_limit_reached',
          severity: 'error',
          title: `🛑 Budget limit reached — ${proj?.name || 'Project'} paused`,
          message: reason,
        });
      } else if (budget.action === 'checkpoint_pause') {
        const reason = `Spend checkpoint reached ($${budget.totalCostUsd.toFixed(2)} spent; checkpoint every $${budget.checkpointUsd?.toFixed(2)})`;
        await query(
          `UPDATE projects SET status = 'PAUSED', auto_resume_at = NULL, pause_reason = $1, updated_at = NOW() WHERE id = $2`,
          [reason, params.projectId],
        );
        eventBus.emitEvent({
          type: 'project.updated',
          projectId: params.projectId,
          payload: { status: 'PAUSED', autoResumeAt: null, pauseReason: reason },
        });
        const existingGate = await query<{ id: string }>(
          `SELECT id FROM human_approvals WHERE project_id = $1 AND status = 'pending' AND title LIKE '💰 Budget Checkpoint%' LIMIT 1`,
          [params.projectId],
        );
        if ((existingGate.rowCount ?? 0) === 0) {
          await this.createApprovalGate({
            projectId: params.projectId,
            taskId: params.taskId,
            gateType: 'human_intervention',
            title: `💰 Budget Checkpoint ($${budget.totalCostUsd.toFixed(2)} spent)`,
            description: `Project "${proj?.name || ''}" has spent $${budget.totalCostUsd.toFixed(2)} (checkpoint interval: $${budget.checkpointUsd?.toFixed(2)})${budget.limitUsd ? ` out of $${budget.limitUsd.toFixed(2)} hard limit` : ''}.\n\nApprove to continue execution for the next $${budget.checkpointUsd?.toFixed(2)} interval, or keep paused.`,
            payload: {
              isBudgetCheckpoint: true,
              totalCostUsd: budget.totalCostUsd,
              checkpointUsd: budget.checkpointUsd,
              limitUsd: budget.limitUsd,
            },
          });
        }
      }
    } catch (err) {
      logger.warn({ err, projectId: params.projectId }, 'Budget evaluation failed');
    }

    if (params.sessionId && result.sessionId) {
      await query(
        `UPDATE agent_sessions SET external_session_id = $1, last_used_at = NOW(), updated_at = NOW() WHERE id = $2`,
        [result.sessionId, params.sessionId],
      );
    }

    eventBus.emitEvent({
      type: 'agent.finished',
      projectId: params.projectId,
      taskId: params.taskId ?? undefined,
      executionId,
      payload: {
        agentType: params.agentType,
        phase: params.phase,
        status: result.status,
        durationMs: result.durationMs,
      },
    });

    return { executionId, result };
  }

  private async handleTaskAgentFailure(
    projectId: string,
    taskId: string,
    fromState: string,
    agentType: 'claude' | 'codex',
    result: AgentExecutionResult,
  ): Promise<void> {
    if (result.status === 'cancelled') {
      return;
    }

    if (result.status === 'rate_limited' || result.status === 'auth_expired') {
      const parkForClaudeReview =
        result.status === 'rate_limited' && agentType === 'claude' && fromState === 'REVIEWING';
      if (parkForClaudeReview) {
        await query(
          `UPDATE tasks SET status = 'REVIEWING', awaiting_claude_cooldown = 1, updated_at = NOW() WHERE id = $1`,
          [taskId],
        );
      } else {
        await this.transitionTask(
          projectId,
          taskId,
          fromState,
          'TASK_READY',
          `Paused ${agentType} due to ${result.status}`,
        );
      }
      await this.handleAgentInfrastructureFailure(projectId, taskId, agentType, result);
      return;
    }

    await query(`UPDATE tasks SET last_error = $1, updated_at = NOW() WHERE id = $2`, [
      result.errorMessage || `Agent ${agentType} failed (${result.status})`,
      taskId,
    ]);
    await this.transitionTask(
      projectId,
      taskId,
      fromState,
      'AWAITING_HUMAN',
      result.errorMessage || `${agentType} execution failed (${result.status})`,
    );
    await this.createApprovalGate({
      projectId,
      taskId,
      gateType: 'human_intervention',
      title: `${agentType.toUpperCase()} execution failed (${result.status})`,
      description: result.errorMessage || 'Inspect execution logs and retry or reassign.',
    });
  }

  private async handleAgentInfrastructureFailure(
    projectId: string,
    taskId: string | null,
    agentType: 'claude' | 'codex',
    result: AgentExecutionResult,
  ): Promise<void> {
    if (result.status === 'rate_limited') {
      const resetInfo = parseQuotaResetAt(
        result.rawStdout || '',
        `${result.rawStderr || ''}\n${result.errorMessage || ''}`,
      );
      const resetIso = resetInfo.resetAt.toISOString();
      const localResetStr = resetInfo.resetAt.toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
      });
      const sysSettings = await getSystemSettings();
      if (!sysSettings.autoResumeOnQuotaReset) {
        const manualReason = `${agentType.toUpperCase()} quota limit reached — Auto-Resume is disabled. Resume manually when ready.`;
        await query(
          `UPDATE projects SET status = 'PAUSED', auto_resume_at = NULL, pause_reason = $1, updated_at = NOW() WHERE id = $2`,
          [manualReason, projectId],
        );
        eventBus.emitEvent({
          type: 'project.updated',
          projectId,
          payload: { status: 'PAUSED', autoResumeAt: null, pauseReason: manualReason },
        });
        await this.createApprovalGate({
          projectId,
          taskId,
          gateType: 'rate_limit',
          title: `${agentType.toUpperCase()} quota limit reached (Manual Resume Required)`,
          description: `${manualReason}\n\nDetails: ${result.errorMessage || ''}`,
        });
        return;
      }

      const pauseReason = `${agentType.toUpperCase()} quota limit reached — ${agentType} auto-resuming at ${localResetStr} (${resetInfo.rawHint ? `parsed: ${resetInfo.rawHint}` : '15m fallback'})`;

      if (taskId) {
        // Per-agent cooldown: keep the project ACTIVE so the OTHER agent (e.g. Codex while Claude cools down) keeps working!
        const cooldownCol =
          agentType === 'claude' ? 'claude_cooldown_until' : 'codex_cooldown_until';
        await query(
          `UPDATE projects SET ${cooldownCol} = $1, pause_reason = $2, updated_at = NOW() WHERE id = $3`,
          [resetIso, pauseReason, projectId],
        );
        eventBus.emitEvent({
          type: 'project.updated',
          projectId,
          payload: {
            [agentType === 'claude' ? 'claudeCooldownUntil' : 'codexCooldownUntil']: resetIso,
            pauseReason,
          },
        });
        await notificationService.notify({
          projectId,
          taskId,
          eventType: 'quota_auto_resume_scheduled',
          severity: 'warning',
          title: `${agentType.toUpperCase()} quota reached — cooling down until ${localResetStr}`,
          message: `Only ${agentType.toUpperCase()} is paused until ${localResetStr}. The other agent continues working automatically.`,
        });
      } else {
        // Non-task call (e.g. manual refinement/planning): pause project with auto-resume timer
        await query(
          `UPDATE projects SET status = 'PAUSED', auto_resume_at = $1, pause_reason = $2, updated_at = NOW() WHERE id = $3`,
          [resetIso, pauseReason, projectId],
        );
        eventBus.emitEvent({
          type: 'project.updated',
          projectId,
          payload: { status: 'PAUSED', autoResumeAt: resetIso, pauseReason },
        });
        await this.createApprovalGate({
          projectId,
          taskId,
          gateType: 'rate_limit',
          title: `${agentType.toUpperCase()} quota limit reached (auto-resume at ${localResetStr})`,
          description: `Project paused automatically and scheduled to resume automatically at ${resetIso} (${localResetStr}) with no manual approval required. You may also click Resume Now earlier. Details: ${result.errorMessage || ''}`,
        });
      }
      logger.warn(
        { projectId, taskId, agentType, resetIso, source: resetInfo.source, rawHint: resetInfo.rawHint },
        'Quota limit reached — scheduled automatic resume',
      );
    } else if (result.status === 'auth_expired') {
      await this.pauseProject(projectId);
      await this.createApprovalGate({
        projectId,
        taskId,
        gateType: 'auth_expired',
        title: `${agentType.toUpperCase()} authentication expired`,
        description: `Project paused. Re-authenticate ${agentType} CLI on the server and approve/resume.`,
      });
    }
  }

  // -------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------

  private isAgentCoolingDown(project: ProjectRow, agent: 'claude' | 'codex'): boolean {
    const until = agent === 'claude' ? project.claude_cooldown_until : project.codex_cooldown_until;
    return Boolean(until && Date.parse(until) > Date.now());
  }

  async getProject(projectId: string): Promise<ProjectRow | null> {
    const res = await query<ProjectRow>(`SELECT * FROM projects WHERE id = $1`, [projectId]);
    return res.rows[0] ?? null;
  }

  async getTask(taskId: string): Promise<TaskRow | null> {
    const res = await query<TaskRow>(`SELECT * FROM tasks WHERE id = $1`, [taskId]);
    return res.rows[0] ?? null;
  }

  private async getLatestSession(
    projectId: string,
    taskId: string | null,
    agentType: 'claude' | 'codex',
    role: string,
  ): Promise<{ id: string; external_session_id: string | null } | null> {
    const res = await query<{ id: string; external_session_id: string | null }>(
      `SELECT id, external_session_id FROM agent_sessions
       WHERE project_id = $1 AND ($2::uuid IS NULL OR task_id = $2) AND agent_type = $3 AND role = $4
       ORDER BY created_at DESC LIMIT 1`,
      [projectId, taskId, agentType, role],
    );
    return res.rows[0] ?? null;
  }

  private async hasApprovedGate(
    projectId: string,
    taskId: string,
    gateType: string,
  ): Promise<boolean> {
    const res = await query<{ id: string }>(
      `SELECT id FROM human_approvals
       WHERE project_id = $1 AND task_id = $2 AND gate_type = $3 AND status = 'approved'
       LIMIT 1`,
      [projectId, taskId, gateType],
    );
    return (res.rowCount ?? 0) > 0;
  }
}
