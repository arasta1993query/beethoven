import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { config } from '../config/env.js';
import { checkDbHealth, query } from '../db/pool.js';
import { gitService } from '../git/gitService.js';
import {
  CreateProjectSchema,
  TaskDefinitionSchema,
  UpdateProjectSchema,
  UpdateTaskSchema,
} from '../schemas/contracts.js';
import { COUNCIL_ROLES, councilService } from '../services/councilService.js';
import { readExecutionLogFile } from '../services/executionLogStore.js';
import { processRegistry } from '../services/processRegistry.js';
import { assertAllowedRepoPath, slugify } from '../services/security.js';
import { detectVerificationCommands } from '../services/stackDetector.js';
import { getSystemSettings, updateSystemSettings } from '../services/systemSettingsService.js';
import {
  executeCurrentGuideStep,
  getApprovalContextForGuide,
  getHumanGuideSession,
  replyHumanGuideSession,
  resolveGuideAttachmentPath,
  sendHumanGuideChatMessage,
  startHumanGuideSession,
} from '../services/humanGuideService.js';
import {
  discoverProjectSettingsSchema,
  generateProjectSshKey,
  getAgentCapabilitiesContext,
  getProjectDynamicSettings,
  saveProjectDynamicSettings,
} from '../services/projectSettingsService.js';
import {
  executeBrokerSshCommand,
  verifyBrokerToken,
} from '../services/brokerService.js';
import { getProjectCostSummary } from '../services/costService.js';
import {
  installProviderCli,
  isValidProviderId,
  openProviderLoginTerminal,
  openProviderLogoutTerminal,
} from '../services/providerSetupService.js';
import {
  deleteCustomProvider,
  upsertCustomProvider,
} from '../services/customProviderService.js';
import {
  buildProviderDiscoveryPrompt,
  deleteProviderProfileRow,
  importProviderProfileFromJson,
  updateProviderProfile,
} from '../services/providerProfileService.js';
import {
  applyProposedProviderProfile,
  dismissProviderDrift,
} from '../services/providerDriftService.js';
import { checkAllProviderUpdates } from '../services/providerUpdateService.js';
import { getAllProvidersModels } from '../services/providerModelService.js';
import { listTelegramAudit } from '../services/telegramAuditService.js';
import { telegramBotService } from '../services/telegramBotService.js';
import type { OrchestratorEngine } from '../workflows/orchestratorEngine.js';

const activeDashboardTokens = new Map<string, number>();

export function verifyAuthToken(token: string | undefined): boolean {
  if (!token) return false;
  if (timingSafeEquals(token, config.apiToken)) return true;
  const expiresAt = activeDashboardTokens.get(token);
  if (expiresAt && expiresAt > Date.now()) return true;
  if (expiresAt) activeDashboardTokens.delete(token);
  return false;
}

function timingSafeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function authMiddleware(req: Request, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice('Bearer '.length).trim();
    if (verifyAuthToken(token)) {
      next();
      return;
    }
  } else if (authHeader.startsWith('Basic ')) {
    const decoded = Buffer.from(authHeader.slice('Basic '.length), 'base64').toString('utf8');
    const sep = decoded.indexOf(':');
    if (sep > 0) {
      const user = decoded.slice(0, sep);
      const pass = decoded.slice(sep + 1);
      if (
        timingSafeEquals(user, config.dashboardAdminUser) &&
        timingSafeEquals(pass, config.dashboardAdminPassword)
      ) {
        next();
        return;
      }
    }
  } else if (req.method === 'GET' && typeof req.query.token === 'string') {
    if (verifyAuthToken(req.query.token.trim())) {
      next();
      return;
    }
  }
  res.status(401).json({ error: 'Unauthorized' });
}

export function createApiRouter(engine: OrchestratorEngine): Router {
  const router = Router();

  // Express 4 does not auto-catch async route rejections; wrap router methods safely
  const wrap =
    (fn: (req: Request, res: Response, next: NextFunction) => Promise<void> | void) =>
    (req: Request, res: Response, next: NextFunction) => {
      Promise.resolve(fn(req, res, next)).catch(next);
    };

  const origGet = router.get.bind(router);
  const origPost = router.post.bind(router);
  const origPatch = router.patch.bind(router);
  router.get = ((p: string, ...h: any[]) => origGet(p, ...h.map(wrap))) as typeof router.get;
  router.post = ((p: string, ...h: any[]) => origPost(p, ...h.map(wrap))) as typeof router.post;
  router.patch = ((p: string, ...h: any[]) => origPatch(p, ...h.map(wrap))) as typeof router.patch;

  // --- Public health & login ---
  router.get('/health', async (_req, res) => {
    const dbOk = await checkDbHealth();
    res.status(dbOk ? 200 : 503).json({
      status: dbOk ? 'ok' : 'degraded',
      db: dbOk,
      activeProcesses: processRegistry.listActive().length,
      timestamp: new Date().toISOString(),
    });
  });

  router.post('/auth/login', (req, res) => {
    const { username, password } = req.body || {};
    if (
      typeof username === 'string' &&
      typeof password === 'string' &&
      timingSafeEquals(username, config.dashboardAdminUser) &&
      timingSafeEquals(password, config.dashboardAdminPassword)
    ) {
      const token = crypto.randomBytes(32).toString('hex');
      activeDashboardTokens.set(token, Date.now() + 24 * 60 * 60 * 1000);
      res.json({ token, username });
      return;
    }
    res.status(401).json({ error: 'Invalid credentials' });
  });

  // --- Zero-Secret Ops Broker (authenticated ONLY by short-lived task-scoped broker tokens) ---
  router.get('/broker/targets', async (req, res) => {
    const auth = req.headers.authorization || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    const session = verifyBrokerToken(token);
    if (!session) {
      res.status(401).json({ error: 'Invalid or expired broker token' });
      return;
    }
    const ctx = await getAgentCapabilitiesContext(session.projectId);
    res.json(ctx);
  });

  router.post('/broker/exec', async (req, res) => {
    const auth = req.headers.authorization || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    const session = verifyBrokerToken(token);
    if (!session) {
      res.status(401).json({ error: 'Invalid or expired broker token' });
      return;
    }
    const { target, command } = req.body || {};
    if (typeof target !== 'string' || !target.trim() || typeof command !== 'string' || !command.trim()) {
      res.status(400).json({ error: 'target and command are required' });
      return;
    }
    const result = await executeBrokerSshCommand({
      projectId: session.projectId,
      taskId: session.taskId,
      targetName: target.trim(),
      command: command.trim(),
    });
    if (result.policyDecision === 'require_approval') {
      await engine.createApprovalGate({
        projectId: session.projectId,
        taskId: session.taskId,
        gateType: 'security_gate',
        title: `🔐 Production SSH Approval Required (${target.trim()})`,
        description: `Agent requested a mutating command on production target "${target.trim()}":\n\n${command.trim()}\n\nApprove or execute manually, then report back.`,
        payload: { brokerTarget: target.trim(), brokerCommand: command.trim() },
      });
      res.status(403).json(result);
      return;
    }
    res.status(result.policyDecision === 'deny' ? 403 : 200).json(result);
  });

  // All routes below require authentication
  router.use(authMiddleware);

  // --- System & Agents ---
  router.get('/system/agents', async (_req, res) => {
    const health = await engine.checkAgentsHealth();
    res.json({
      ...health,
      allowedRepoRoots: config.allowedRepoRoots,
      activeProcesses: processRegistry.listActive(),
    });
  });

  // Expose valid CLI model options for Claude Code and Codex dropdowns
  router.get('/system/models', async (_req, res) => {
    const modelsByProvider = await getAllProvidersModels();
    res.json(modelsByProvider);
  });

  router.post('/system/recover', async (_req, res) => {
    const result = await engine.recoverInterruptedWork();
    res.json(result);
  });

  // Discover existing local Git repositories under authorized directories (read-only)
  router.get('/system/discover-repos', async (_req, res) => {
    const existingRes = await query<{ repo_path: string }>(`SELECT repo_path FROM projects`);
    const registeredPaths = new Set(existingRes.rows.map((r) => path.resolve(r.repo_path)));

    const scanRoots = new Set<string>();
    for (const root of config.allowedRepoRoots) {
      // Avoid scanning entire /home/<user> directly; scan common project subfolders if root is $HOME
      if (root === process.env.HOME) {
        for (const sub of ['MyProject', 'Projects', 'projects', 'workspace', 'code', 'dev']) {
          const candidate = path.join(root, sub);
          try {
            const st = await fs.stat(candidate);
            if (st.isDirectory()) scanRoots.add(candidate);
          } catch {
            // ignore missing folder
          }
        }
      } else if (!root.startsWith('/tmp')) {
        scanRoots.add(root);
      }
    }

    const discovered: Array<{
      name: string;
      repoPath: string;
      currentBranch: string;
      hasClaudeMd: boolean;
      hasAgentsMd: boolean;
      hasDocsDir: boolean;
      alreadyRegistered: boolean;
    }> = [];

    for (const scanRoot of scanRoots) {
      let entries;
      try {
        entries = await fs.readdir(scanRoot, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
        const fullPath = path.resolve(scanRoot, entry.name);
        // Skip Beethoven itself
        if (entry.name === 'Beethoven') continue;
        if (!(await gitService.isGitRepo(fullPath))) continue;

        const [currentBranch, hasClaudeMd, hasAgentsMd, hasDocsDir] = await Promise.all([
          gitService.getCurrentBranch(fullPath).catch(() => 'main'),
          fs.access(path.join(fullPath, 'CLAUDE.md')).then(() => true).catch(() => false),
          fs.access(path.join(fullPath, 'AGENTS.md')).then(() => true).catch(() => false),
          fs.access(path.join(fullPath, 'docs')).then(() => true).catch(() => false),
        ]);

        discovered.push({
          name: entry.name,
          repoPath: fullPath,
          currentBranch,
          hasClaudeMd,
          hasAgentsMd,
          hasDocsDir,
          alreadyRegistered: registeredPaths.has(fullPath),
        });
      }
    }

    discovered.sort((a, b) => a.name.localeCompare(b.name));
    res.json({ repos: discovered });
  });

  // --- Projects ---
  router.get('/projects', async (_req, res) => {
    const result = await query(
      `SELECT p.*,
        (SELECT COUNT(*)::int FROM tasks t WHERE t.project_id = p.id) AS total_tasks,
        (SELECT COUNT(*)::int FROM tasks t WHERE t.project_id = p.id AND t.status = 'COMPLETED') AS completed_tasks,
        (SELECT COUNT(*)::int FROM tasks t WHERE t.project_id = p.id AND t.status IN ('IMPLEMENTING','VERIFYING','REVIEWING','FIXING','UPDATING_DOCUMENTATION','COMMITTING','PUSHING')) AS active_tasks,
        (SELECT COUNT(*)::int FROM human_approvals a WHERE a.project_id = p.id AND a.status = 'pending') AS pending_approvals
       FROM projects p
       ORDER BY p.created_at DESC`,
    );
    res.json({ projects: result.rows });
  });

  router.post('/projects', async (req, res) => {
    const parsed = CreateProjectSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }
    const input = parsed.data;
    let safeRepoPath: string;
    try {
      safeRepoPath = assertAllowedRepoPath(input.repoPath);
    } catch (err) {
      res.status(403).json({ error: err instanceof Error ? err.message : String(err) });
      return;
    }

    if (input.initializeGitIfMissing) {
      await gitService.initializeRepo(safeRepoPath, input.defaultBranch);
    } else {
      try {
        await fs.access(safeRepoPath);
      } catch {
        res.status(400).json({ error: `Repository path does not exist: ${safeRepoPath}` });
        return;
      }
      if (!(await gitService.isGitRepo(safeRepoPath))) {
        res.status(400).json({
          error: `Path "${safeRepoPath}" is not a Git repository. Pass initializeGitIfMissing: true to initialize.`,
        });
        return;
      }
    }

    const slug = input.slug || `${slugify(input.name)}-${crypto.randomBytes(2).toString('hex')}`;
    const worktreeRoot = path.join(config.worktreeBaseDir, slug);
    const effectiveVerificationCommands =
      input.verificationCommands.length > 0
        ? input.verificationCommands
        : (await detectVerificationCommands(safeRepoPath)).commands;

    const ins = await query(
      `INSERT INTO projects (
        name, slug, description, repo_path, worktree_root, dev_branch, default_branch,
        claude_model, claude_docs_model, codex_model, claude_effort, claude_docs_effort, codex_effort,
        max_concurrent_workers, max_review_attempts,
        verification_commands, allowed_command_prefixes, git_policy, docs_paths, response_language
      ) VALUES (
        $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,
        COALESCE($17::jsonb, '["npm ","pnpm ","yarn ","node ","npx ","dotnet ","flutter ","dart ","pytest","python3 ","go test","cargo ","make "]'::jsonb),
        COALESCE($18::jsonb, '{"autoCommit":true,"autoPush":true,"featureBranchPrefix":"task/","commitConvention":"conventional","mergeStrategy":"no-ff","allowMainPush":false,"requireHumanApprovalForMerge":false}'::jsonb),
        COALESCE($19::jsonb, '["docs/","CLAUDE.md","AGENTS.md","README.md"]'::jsonb),
        COALESCE($20, 'auto')
      ) RETURNING *`,
      [
        input.name,
        slug,
        input.description,
        safeRepoPath,
        worktreeRoot,
        input.devBranch,
        input.defaultBranch,
        input.claudeModel ?? null,
        input.claudeDocsModel ?? 'sonnet',
        input.codexModel ?? null,
        input.claudeEffort ?? 'medium',
        input.claudeDocsEffort ?? 'low',
        input.codexEffort ?? 'medium',
        input.maxConcurrentWorkers,
        input.maxReviewAttempts,
        JSON.stringify(effectiveVerificationCommands),
        input.allowedCommandPrefixes ? JSON.stringify(input.allowedCommandPrefixes) : null,
        input.gitPolicy ? JSON.stringify(input.gitPolicy) : null,
        input.docsPaths ? JSON.stringify(input.docsPaths) : null,
        input.responseLanguage ?? 'auto',
      ],
    );

    res.status(201).json({ project: ins.rows[0] });
  });

  router.get('/projects/:id', async (req, res) => {
    const project = await engine.getProject(req.params.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    const [tasks, sessions, approvals, refinementMessages, milestones, worktrees] = await Promise.all([
      query(`SELECT * FROM tasks WHERE project_id = $1 ORDER BY priority ASC, created_at ASC`, [
        project.id,
      ]),
      query(`SELECT * FROM agent_sessions WHERE project_id = $1 ORDER BY updated_at DESC`, [
        project.id,
      ]),
      query(`SELECT * FROM human_approvals WHERE project_id = $1 ORDER BY created_at DESC`, [
        project.id,
      ]),
      query(`SELECT * FROM refinement_messages WHERE project_id = $1 ORDER BY created_at ASC`, [
        project.id,
      ]),
      query(`SELECT * FROM milestones WHERE project_id = $1 ORDER BY sort_order ASC`, [
        project.id,
      ]),
      gitService.listWorktrees(project.repo_path).catch(() => []),
    ]);

    res.json({
      project,
      tasks: tasks.rows,
      sessions: sessions.rows,
      approvals: approvals.rows,
      refinementMessages: refinementMessages.rows,
      milestones: milestones.rows,
      worktrees,
    });
  });

  router.get('/projects/:id/executions', async (req, res) => {
    const project = await engine.getProject(req.params.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    const [executions, reviews] = await Promise.all([
      query(
        `SELECT e.id, e.project_id, e.task_id, e.session_id, e.agent_type, e.phase,
                substr(e.prompt, 1, 600) AS prompt_preview, e.exit_code, e.status,
                e.duration_ms, e.error_message, e.log_file_path, e.started_at, e.finished_at,
                t.task_key, t.title AS task_title
         FROM agent_executions e
         LEFT JOIN tasks t ON t.id = e.task_id
         WHERE e.project_id = $1
         ORDER BY e.started_at DESC
         LIMIT 100`,
        [project.id],
      ),
      query(
        `SELECT r.id, r.task_id, r.attempt_number, r.decision, r.summary, r.issues,
                r.fix_prompt, r.requires_human_intervention, r.changed_files, r.created_at,
                t.task_key, t.title AS task_title
         FROM task_reviews r
         JOIN tasks t ON t.id = r.task_id
         WHERE t.project_id = $1
         ORDER BY r.created_at DESC
         LIMIT 100`,
        [project.id],
      ),
    ]);
    res.json({ executions: executions.rows, reviews: reviews.rows });
  });

  // Lazy-load full execution log (prompt, parsedOutput, rawStdout, rawStderr) from JSON file or legacy SQLite columns
  router.get('/executions/:id/log', async (req, res) => {
    const rowRes = await query<{
      id: string;
      log_file_path: string | null;
      prompt: string;
      parsed_output: unknown;
      raw_stdout: string;
      raw_stderr: string;
      error_message: string | null;
    }>(
      `SELECT id, log_file_path, prompt, parsed_output, raw_stdout, raw_stderr, error_message
       FROM agent_executions WHERE id = $1`,
      [req.params.id],
    );
    const row = rowRes.rows[0];
    if (!row) {
      res.status(404).json({ error: 'Execution not found' });
      return;
    }
    if (row.log_file_path) {
      const fromFile = await readExecutionLogFile(row.log_file_path);
      if (fromFile) {
        res.json({ log: fromFile });
        return;
      }
    }
    res.json({
      log: {
        id: row.id,
        prompt: row.prompt,
        parsedOutput: row.parsed_output,
        rawStdout: row.raw_stdout,
        rawStderr: row.raw_stderr,
        errorMessage: row.error_message,
      },
    });
  });

  // Token, duration, and equivalent-cost analytics (per project, milestone, subtask, model, and agent)
  router.get('/projects/:id/analytics', async (req, res) => {
    const project = await engine.getProject(req.params.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    const rowsRes = await query<{
      id: string;
      session_id: string | null;
      task_id: string | null;
      task_key: string | null;
      task_title: string | null;
      milestone: string | null;
      agent_type: string;
      phase: string;
      model_used: string | null;
      effort_level: string | null;
      duration_ms: number | null;
      input_tokens: number;
      output_tokens: number;
      cached_tokens: number;
      total_tokens: number;
      cost_usd: number;
      status: string;
    }>(
      `SELECT e.id, e.session_id, e.task_id, t.task_key, t.title AS task_title, t.milestone,
              e.agent_type, e.phase, e.model_used, e.effort_level, e.duration_ms,
              e.input_tokens, e.output_tokens, e.cached_tokens, e.total_tokens, e.cost_usd, e.status
       FROM agent_executions e
       LEFT JOIN tasks t ON t.id = e.task_id
       WHERE e.project_id = $1
       ORDER BY e.started_at ASC`,
      [project.id],
    );

    const totals = {
      runs: 0,
      durationMs: 0,
      inputTokens: 0,
      uncachedInputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      totalTokens: 0,
      costUsd: 0,
      cacheHitPct: 0,
    };

    type ModelBreakdown = {
      model: string;
      agent: string;
      runs: number;
      durationMs: number;
      totalTokens: number;
      inputTokens: number;
      outputTokens: number;
      costUsd: number;
    };

    const byAgentMap = new Map<string, { agent: string; runs: number; durationMs: number; totalTokens: number; costUsd: number }>();
    const byModelMap = new Map<string, ModelBreakdown>();
    const byTaskMap = new Map<
      string,
      {
        taskKey: string;
        taskTitle: string;
        milestone: string;
        runs: number;
        durationMs: number;
        totalTokens: number;
        costUsd: number;
        models: Map<string, ModelBreakdown>;
      }
    >();
    const byMilestoneMap = new Map<
      string,
      {
        milestone: string;
        runs: number;
        durationMs: number;
        totalTokens: number;
        costUsd: number;
        models: Map<string, ModelBreakdown>;
      }
    >();

    const addModelStat = (
      map: Map<string, ModelBreakdown>,
      model: string,
      agent: string,
      r: { durationMs: number; totalTokens: number; inputTokens: number; outputTokens: number; costUsd: number },
    ) => {
      const cur = map.get(model) || {
        model,
        agent,
        runs: 0,
        durationMs: 0,
        totalTokens: 0,
        inputTokens: 0,
        outputTokens: 0,
        costUsd: 0,
      };
      cur.runs += 1;
      cur.durationMs += r.durationMs;
      cur.totalTokens += r.totalTokens;
      cur.inputTokens += r.inputTokens;
      cur.outputTokens += r.outputTokens;
      cur.costUsd += r.costUsd;
      map.set(model, cur);
    };

    // Deduplicate cumulative usage reported by `codex exec resume` across executions in the same session_id
    const codexSessionHighWater = new Map<
      string,
      { inTok: number; cachedTok: number; outTok: number; costUsd: number }
    >();

    for (const row of rowsRes.rows) {
      const durationMs = Number(row.duration_ms || 0);
      let inputTokens = Number(row.input_tokens || 0);
      let outputTokens = Number(row.output_tokens || 0);
      let cachedTokens = Number(row.cached_tokens || 0);
      let totalTokens = Number(row.total_tokens || 0);
      let costUsd = Number(row.cost_usd || 0);

      if (row.agent_type === 'codex' && row.session_id && inputTokens > 0) {
        const prev = codexSessionHighWater.get(row.session_id);
        if (prev && inputTokens >= prev.inTok && outputTokens >= prev.outTok) {
          const dIn = Math.max(0, inputTokens - prev.inTok);
          const dCached = Math.max(0, cachedTokens - prev.cachedTok);
          const dOut = Math.max(0, outputTokens - prev.outTok);
          const dCost = Math.max(0, costUsd - prev.costUsd);
          codexSessionHighWater.set(row.session_id, {
            inTok: inputTokens,
            cachedTok: Math.max(prev.cachedTok, cachedTokens),
            outTok: outputTokens,
            costUsd: Math.max(prev.costUsd, costUsd),
          });
          inputTokens = dIn;
          cachedTokens = dCached;
          outputTokens = dOut;
          totalTokens = dIn + dOut;
          costUsd = dCost;
        } else {
          codexSessionHighWater.set(row.session_id, {
            inTok: Math.max(prev?.inTok ?? 0, inputTokens),
            cachedTok: Math.max(prev?.cachedTok ?? 0, cachedTokens),
            outTok: Math.max(prev?.outTok ?? 0, outputTokens),
            costUsd: Math.max(prev?.costUsd ?? 0, costUsd),
          });
        }
      }

      const uncachedInput =
        row.agent_type === 'codex' ? Math.max(0, inputTokens - cachedTokens) : inputTokens;

      const model =
        row.model_used ||
        (row.agent_type === 'claude' ? project.claude_model || 'claude-default' : project.codex_model || 'codex-default');
      const milestone = row.milestone || (row.phase === 'refinement' ? 'Refinement' : 'Planning / Project');
      const stats = { durationMs, totalTokens, inputTokens: uncachedInput, outputTokens, costUsd };

      totals.runs += 1;
      totals.durationMs += durationMs;
      totals.inputTokens += inputTokens;
      totals.uncachedInputTokens += uncachedInput;
      totals.outputTokens += outputTokens;
      totals.cachedTokens += cachedTokens;
      totals.totalTokens += totalTokens;
      totals.costUsd += costUsd;

      const ag = byAgentMap.get(row.agent_type) || {
        agent: row.agent_type,
        runs: 0,
        durationMs: 0,
        totalTokens: 0,
        costUsd: 0,
      };
      ag.runs += 1;
      ag.durationMs += durationMs;
      ag.totalTokens += totalTokens;
      ag.costUsd += costUsd;
      byAgentMap.set(row.agent_type, ag);

      addModelStat(byModelMap, model, row.agent_type, stats);

      const ms = byMilestoneMap.get(milestone) || {
        milestone,
        runs: 0,
        durationMs: 0,
        totalTokens: 0,
        costUsd: 0,
        models: new Map<string, ModelBreakdown>(),
      };
      ms.runs += 1;
      ms.durationMs += durationMs;
      ms.totalTokens += totalTokens;
      ms.costUsd += costUsd;
      addModelStat(ms.models, model, row.agent_type, stats);
      byMilestoneMap.set(milestone, ms);

      if (row.task_key) {
        const tk = byTaskMap.get(row.task_key) || {
          taskKey: row.task_key,
          taskTitle: row.task_title || row.task_key,
          milestone,
          runs: 0,
          durationMs: 0,
          totalTokens: 0,
          costUsd: 0,
          models: new Map<string, ModelBreakdown>(),
        };
        tk.runs += 1;
        tk.durationMs += durationMs;
        tk.totalTokens += totalTokens;
        tk.costUsd += costUsd;
        addModelStat(tk.models, model, row.agent_type, stats);
        byTaskMap.set(row.task_key, tk);
      }
    }

    const totalAllInput = totals.uncachedInputTokens + totals.cachedTokens;
    totals.cacheHitPct =
      totalAllInput > 0 ? Math.round((totals.cachedTokens / totalAllInput) * 100) : 0;

    res.json({
      totals: { ...totals, costUsd: Number(totals.costUsd.toFixed(4)) },
      byAgent: Array.from(byAgentMap.values()).map((a) => ({ ...a, costUsd: Number(a.costUsd.toFixed(4)) })),
      byModel: Array.from(byModelMap.values())
        .map((m) => ({ ...m, costUsd: Number(m.costUsd.toFixed(4)) }))
        .sort((a, b) => b.costUsd - a.costUsd),
      byMilestone: Array.from(byMilestoneMap.values()).map((ms) => ({
        milestone: ms.milestone,
        runs: ms.runs,
        durationMs: ms.durationMs,
        totalTokens: ms.totalTokens,
        costUsd: Number(ms.costUsd.toFixed(4)),
        models: Array.from(ms.models.values()).map((m) => ({ ...m, costUsd: Number(m.costUsd.toFixed(4)) })),
      })),
      byTask: Array.from(byTaskMap.values())
        .map((tk) => ({
          taskKey: tk.taskKey,
          taskTitle: tk.taskTitle,
          milestone: tk.milestone,
          runs: tk.runs,
          durationMs: tk.durationMs,
          totalTokens: tk.totalTokens,
          costUsd: Number(tk.costUsd.toFixed(4)),
          models: Array.from(tk.models.values()).map((m) => ({ ...m, costUsd: Number(m.costUsd.toFixed(4)) })),
        }))
        .sort((a, b) => a.taskKey.localeCompare(b.taskKey)),
    });
  });

  router.patch('/projects/:id', async (req, res) => {
    const parsed = UpdateProjectSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }
    const d = parsed.data;
    const hasClaudeModel = Object.prototype.hasOwnProperty.call(req.body || {}, 'claudeModel');
    const hasClaudeDocsModel = Object.prototype.hasOwnProperty.call(req.body || {}, 'claudeDocsModel');
    const hasCodexModel = Object.prototype.hasOwnProperty.call(req.body || {}, 'codexModel');
    const claudeModelVal = d.claudeModel ? d.claudeModel.trim() || null : null;
    const claudeDocsModelVal = d.claudeDocsModel ? d.claudeDocsModel.trim() || null : null;
    const codexModelVal = d.codexModel ? d.codexModel.trim() || null : null;

    const hasBudgetLimit = Object.prototype.hasOwnProperty.call(req.body || {}, 'budgetLimitUsd');
    const hasBudgetCheckpoint = Object.prototype.hasOwnProperty.call(
      req.body || {},
      'budgetCheckpointUsd',
    );
    const hasArchitectModel = Object.prototype.hasOwnProperty.call(req.body || {}, 'architectModel');
    const hasImplementerModel = Object.prototype.hasOwnProperty.call(req.body || {}, 'implementerModel');
    const hasReviewerModel = Object.prototype.hasOwnProperty.call(req.body || {}, 'reviewerModel');
    const hasDocsModel = Object.prototype.hasOwnProperty.call(req.body || {}, 'docsModel');
    const budgetLimitVal =
      typeof d.budgetLimitUsd === 'number' && d.budgetLimitUsd > 0 ? d.budgetLimitUsd : null;
    const budgetCheckpointVal =
      typeof d.budgetCheckpointUsd === 'number' && d.budgetCheckpointUsd > 0
        ? d.budgetCheckpointUsd
        : null;

    const result = await query(
      `UPDATE projects SET
        name = COALESCE($1, name),
        description = COALESCE($2, description),
        dev_branch = COALESCE($3, dev_branch),
        claude_model = CASE WHEN $4 = 1 THEN $5 ELSE claude_model END,
        claude_docs_model = CASE WHEN $6 = 1 THEN $7 ELSE claude_docs_model END,
        codex_model = CASE WHEN $8 = 1 THEN $9 ELSE codex_model END,
        claude_effort = COALESCE($10, claude_effort),
        claude_docs_effort = COALESCE($11, claude_docs_effort),
        codex_effort = COALESCE($12, codex_effort),
        max_concurrent_workers = COALESCE($13, max_concurrent_workers),
        max_review_attempts = COALESCE($14, max_review_attempts),
        verification_commands = COALESCE($15::jsonb, verification_commands),
        allowed_command_prefixes = COALESCE($16::jsonb, allowed_command_prefixes),
        git_policy = COALESCE($17::jsonb, git_policy),
        docs_paths = COALESCE($18::jsonb, docs_paths),
        auto_approve_task_gates = COALESCE($19, auto_approve_task_gates),
        response_language = COALESCE($20, response_language),
        architect_provider = COALESCE($21, architect_provider),
        implementer_provider = COALESCE($22, implementer_provider),
        reviewer_provider = COALESCE($23, reviewer_provider),
        docs_provider = COALESCE($24, docs_provider),
        budget_limit_usd = CASE WHEN $25 = 1 THEN $26 ELSE budget_limit_usd END,
        budget_checkpoint_usd = CASE WHEN $27 = 1 THEN $28 ELSE budget_checkpoint_usd END,
        architect_model = CASE WHEN $29 = 1 THEN $30 ELSE architect_model END,
        implementer_model = CASE WHEN $31 = 1 THEN $32 ELSE implementer_model END,
        reviewer_model = CASE WHEN $33 = 1 THEN $34 ELSE reviewer_model END,
        docs_model = CASE WHEN $35 = 1 THEN $36 ELSE docs_model END,
        updated_at = NOW()
       WHERE id = $37 RETURNING *`,
      [
        d.name ?? null,
        d.description ?? null,
        d.devBranch ?? null,
        hasClaudeModel ? 1 : 0,
        claudeModelVal,
        hasClaudeDocsModel ? 1 : 0,
        claudeDocsModelVal,
        hasCodexModel ? 1 : 0,
        codexModelVal,
        d.claudeEffort ?? null,
        d.claudeDocsEffort ?? null,
        d.codexEffort ?? null,
        d.maxConcurrentWorkers ?? null,
        d.maxReviewAttempts ?? null,
        d.verificationCommands ? JSON.stringify(d.verificationCommands) : null,
        d.allowedCommandPrefixes ? JSON.stringify(d.allowedCommandPrefixes) : null,
        d.gitPolicy ? JSON.stringify(d.gitPolicy) : null,
        d.docsPaths ? JSON.stringify(d.docsPaths) : null,
        typeof d.autoApproveTaskGates === 'boolean' ? (d.autoApproveTaskGates ? 1 : 0) : null,
        d.responseLanguage ?? null,
        d.architectProvider ?? null,
        d.implementerProvider ?? null,
        d.reviewerProvider ?? null,
        d.docsProvider ?? null,
        hasBudgetLimit ? 1 : 0,
        budgetLimitVal,
        hasBudgetCheckpoint ? 1 : 0,
        budgetCheckpointVal,
        hasArchitectModel ? 1 : 0,
        d.architectModel?.trim() || null,
        hasImplementerModel ? 1 : 0,
        d.implementerModel?.trim() || null,
        hasReviewerModel ? 1 : 0,
        d.reviewerModel?.trim() || null,
        hasDocsModel ? 1 : 0,
        d.docsModel?.trim() || null,
        req.params.id,
      ],
    );
    if (result.rowCount === 0) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    res.json({ project: result.rows[0] });
  });

  // --- Interactive Refinement & Planning ---
  router.post('/projects/:id/refinement/message', async (req, res) => {
    const { message, allowDocEdits, attachSessionId } = req.body || {};
    if (typeof message !== 'string' || !message.trim()) {
      res.status(400).json({ error: 'message is required' });
      return;
    }
    const result = await engine.sendRefinementMessage(
      req.params.id,
      message.trim(),
      allowDocEdits !== false,
      typeof attachSessionId === 'string' && attachSessionId.trim()
        ? attachSessionId.trim()
        : undefined,
    );
    res.json(result);
  });

  router.post('/projects/:id/plan/generate', async (req, res) => {
    const { additionalInstructions } = req.body || {};
    const result = await engine.completeRefinementAndGeneratePlan(
      req.params.id,
      typeof additionalInstructions === 'string' ? additionalInstructions : undefined,
    );
    res.json(result);
  });

  router.post('/projects/:id/plan/approve', async (req, res) => {
    const startImmediately = req.body?.startImmediately !== false;
    await engine.approvePlanAndStart(req.params.id, startImmediately);
    res.json({ status: startImmediately ? 'ACTIVE' : 'PAUSED' });
  });

  // --- Roadmap & Autonomous Multi-Milestone Execution ---
  router.post('/projects/:id/roadmap/discover', async (req, res) => {
    const out = await engine.discoverRoadmap(req.params.id);
    res.json(out);
  });

  router.post('/projects/:id/milestones/:milestoneKey/run', async (req, res) => {
    const out = await engine.runSingleMilestone(req.params.id, req.params.milestoneKey);
    res.json(out);
  });

  router.post('/projects/:id/roadmap/do-it-all', async (req, res) => {
    const out = await engine.startDoItAll(req.params.id);
    res.json(out);
  });

  router.post('/projects/:id/roadmap/stop-auto', async (req, res) => {
    await engine.stopAutoContinue(req.params.id);
    res.json({ autoContinueMilestones: false });
  });

  // --- Project Execution Controls ---
  router.post('/projects/:id/start', async (req, res) => {
    await engine.resumeProject(req.params.id);
    res.json({ status: 'ACTIVE' });
  });

  router.post('/projects/:id/pause', async (req, res) => {
    await engine.pauseProject(req.params.id);
    res.json({ status: 'PAUSED' });
  });

  router.post('/projects/:id/resume', async (req, res) => {
    await engine.resumeProject(req.params.id);
    res.json({ status: 'ACTIVE' });
  });

  // --- Tasks ---
  router.post('/projects/:id/tasks', async (req, res) => {
    const parsed = TaskDefinitionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid task payload', details: parsed.error.flatten() });
      return;
    }
    const project = await engine.getProject(req.params.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    const inserted = await engine.insertPlannedTasks(project.id, project.current_milestone, [
      parsed.data,
    ]);
    // If project is already active/paused past planning, make task ready immediately
    if (project.status === 'ACTIVE' || project.status === 'PAUSED') {
      await query(`UPDATE tasks SET status = 'TASK_READY' WHERE id = $1`, [inserted[0].id]);
      inserted[0].status = 'TASK_READY';
    }
    res.status(201).json({ task: inserted[0] });
  });

  router.get('/tasks/:id', async (req, res) => {
    const task = await engine.getTask(req.params.id);
    if (!task) {
      res.status(404).json({ error: 'Task not found' });
      return;
    }
    const [executions, reviews, transitions, sessions, approvals] = await Promise.all([
      query(`SELECT * FROM agent_executions WHERE task_id = $1 ORDER BY started_at DESC`, [
        task.id,
      ]),
      query(`SELECT * FROM task_reviews WHERE task_id = $1 ORDER BY attempt_number DESC`, [
        task.id,
      ]),
      query(`SELECT * FROM task_state_transitions WHERE task_id = $1 ORDER BY created_at DESC`, [
        task.id,
      ]),
      query(`SELECT * FROM agent_sessions WHERE task_id = $1 ORDER BY created_at DESC`, [
        task.id,
      ]),
      query(`SELECT * FROM human_approvals WHERE task_id = $1 ORDER BY created_at DESC`, [
        task.id,
      ]),
    ]);
    res.json({
      task,
      executions: executions.rows,
      reviews: reviews.rows,
      transitions: transitions.rows,
      sessions: sessions.rows,
      approvals: approvals.rows,
    });
  });

  router.patch('/tasks/:id', async (req, res) => {
    const task = await engine.getTask(req.params.id);
    if (!task) {
      res.status(404).json({ error: 'Task not found' });
      return;
    }
    if (!['PLANNING', 'TASK_READY', 'AWAITING_HUMAN', 'FAILED'].includes(task.status)) {
      res.status(409).json({ error: `Cannot modify task while in status ${task.status}` });
      return;
    }
    const parsed = UpdateTaskSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }
    const d = parsed.data;
    const upd = await query(
      `UPDATE tasks SET
        title = COALESCE($1, title),
        description = COALESCE($2, description),
        implementation_prompt = COALESCE($3, implementation_prompt),
        dependencies = COALESCE($4::jsonb, dependencies),
        parallelizable = COALESCE($5, parallelizable),
        priority = COALESCE($6, priority),
        allowed_files = COALESCE($7::jsonb, allowed_files),
        acceptance_criteria = COALESCE($8::jsonb, acceptance_criteria),
        verification_commands = COALESCE($9::jsonb, verification_commands),
        requires_human_approval = COALESCE($10, requires_human_approval),
        max_review_attempts = COALESCE($11, max_review_attempts),
        codex_model = COALESCE($12, codex_model),
        codex_effort = COALESCE($13, codex_effort),
        review_model = COALESCE($14, review_model),
        review_effort = COALESCE($15, review_effort),
        updated_at = NOW()
       WHERE id = $16 RETURNING *`,
      [
        d.title ?? null,
        d.description ?? null,
        d.implementationPrompt ?? null,
        d.dependencies ? JSON.stringify(d.dependencies) : null,
        d.parallelizable ?? null,
        d.priority ?? null,
        d.allowedFiles ? JSON.stringify(d.allowedFiles) : null,
        d.acceptanceCriteria ? JSON.stringify(d.acceptanceCriteria) : null,
        d.verificationCommands ? JSON.stringify(d.verificationCommands) : null,
        d.requiresHumanApproval ?? null,
        d.maxReviewAttempts ?? null,
        d.codexModel ?? null,
        d.codexEffort ?? null,
        d.reviewModel ?? null,
        d.reviewEffort ?? null,
        req.params.id,
      ],
    );
    res.json({ task: upd.rows[0] });
  });

  router.post('/tasks/:id/cancel', async (req, res) => {
    const out = await engine.cancelTask(req.params.id);
    res.json(out);
  });

  router.post('/tasks/:id/retry', async (req, res) => {
    const resetSession = Boolean(req.body?.resetSession);
    await engine.retryTask(req.params.id, resetSession);
    res.json({ status: 'TASK_READY', resetSession });
  });

  router.post('/tasks/:id/skip', async (req, res) => {
    if (req.body?.confirm !== true) {
      res.status(400).json({ error: 'Explicit confirmation { "confirm": true } is required to skip a task' });
      return;
    }
    await engine.skipTask(req.params.id, req.body?.reason || 'Skipped by user');
    res.json({ status: 'SKIPPED' });
  });

  // --- Multi-Agent Refinement Council ---
  router.get('/council/roles', (_req, res) => {
    res.json({ roles: COUNCIL_ROLES });
  });

  router.get('/projects/:id/council', async (req, res) => {
    const sessions = await councilService.listSessions(req.params.id);
    res.json({ sessions, roles: COUNCIL_ROLES });
  });

  router.post('/projects/:id/council', async (req, res) => {
    const { title, topic, referenceUrls, referenceContext, selectedRoles } = req.body || {};
    if (typeof topic !== 'string' || !topic.trim()) {
      res.status(400).json({ error: 'topic (requirement brief) is required' });
      return;
    }
    const session = await councilService.createAndStartSession({
      projectId: req.params.id,
      title: typeof title === 'string' ? title : undefined,
      topic: topic.trim(),
      referenceUrls: Array.isArray(referenceUrls) ? referenceUrls : [],
      referenceContext: typeof referenceContext === 'string' ? referenceContext : '',
      selectedRoles: Array.isArray(selectedRoles) ? selectedRoles : undefined,
    });
    res.status(201).json({ session });
  });

  router.get('/council/:id', async (req, res) => {
    const detail = await councilService.getSessionDetail(req.params.id);
    if (!detail) {
      res.status(404).json({ error: 'Council session not found' });
      return;
    }
    res.json(detail);
  });

  router.post('/council/:id/followup', async (req, res) => {
    const { feedback, extraRoles, extraUrls } = req.body || {};
    if (typeof feedback !== 'string' || !feedback.trim()) {
      res.status(400).json({ error: 'feedback is required' });
      return;
    }
    const session = await councilService.addFeedbackAndRunRound({
      councilId: req.params.id,
      feedback: feedback.trim(),
      extraRoles: Array.isArray(extraRoles) ? extraRoles : [],
      extraUrls: Array.isArray(extraUrls) ? extraUrls : [],
    });
    res.json({ session });
  });

  router.post('/council/:id/generate-docs', async (req, res) => {
    const extraInstructions =
      typeof req.body?.instructions === 'string' ? req.body.instructions.trim() : undefined;
    const contribution = await councilService.generateDocsFromMinutes(
      req.params.id,
      extraInstructions,
    );
    res.json({ contribution });
  });

  router.post('/council/:id/to-roadmap', async (req, res) => {
    const detail = await councilService.getSessionDetail(req.params.id);
    if (!detail) {
      res.status(404).json({ error: 'Council session not found' });
      return;
    }
    const result = await engine.discoverRoadmap(detail.session.project_id);
    await query(`UPDATE council_sessions SET status = 'planned', updated_at = NOW() WHERE id = $1`, [
      req.params.id,
    ]);
    res.json({ status: 'planned', ...result });
  });

  // --- Sessions ---
  router.post('/sessions/:id/message', async (req, res) => {
    const { message } = req.body || {};
    if (typeof message !== 'string' || !message.trim()) {
      res.status(400).json({ error: 'message is required' });
      return;
    }
    const result = await engine.sendManualSessionMessage(req.params.id, message.trim());
    res.json({ result });
  });

  // --- Human Approvals ---
  router.get('/approvals', async (_req, res) => {
    const result = await query(
      `SELECT a.*, p.name AS project_name, t.task_key, t.title AS task_title
       FROM human_approvals a
       JOIN projects p ON p.id = a.project_id
       LEFT JOIN tasks t ON t.id = a.task_id
       ORDER BY (a.status = 'pending') DESC, a.created_at DESC
       LIMIT 100`,
    );
    res.json({ approvals: result.rows });
  });

  router.post('/approvals/:id/resolve', async (req, res) => {
    const { decision, note, humanResponse } = req.body || {};
    if (decision !== 'approved' && decision !== 'rejected') {
      res.status(400).json({ error: 'decision must be "approved" or "rejected"' });
      return;
    }
    const cleanResponse =
      typeof humanResponse === 'string' && humanResponse.trim() ? humanResponse.trim() : undefined;
    await engine.resolveApproval(
      req.params.id,
      decision,
      typeof note === 'string' ? note : undefined,
      cleanResponse,
    );
    res.json({ status: decision });
  });

  router.post('/approvals/:id/assign', async (req, res) => {
    const { chatId } = req.body || {};
    if (typeof chatId !== 'string' || !chatId.trim()) {
      res.status(400).json({ error: 'chatId is required' });
      return;
    }
    await telegramBotService.assignApprovalToMember({
      approvalId: req.params.id,
      targetChatId: chatId.trim(),
      assignedByName: 'Dashboard Admin',
      assignedByChatId: 'dashboard',
      assignedByRole: 'system_admin',
    });
    res.json({ ok: true });
  });

  router.post('/approvals/:id/reclaim', async (req, res) => {
    await telegramBotService.reclaimApproval({
      approvalId: req.params.id,
      actorName: 'Dashboard Admin',
      actorChatId: 'dashboard',
      actorRole: 'system_admin',
    });
    res.json({ ok: true });
  });

  router.post('/approvals/:id/clarify', async (req, res) => {
    const { message } = req.body || {};
    if (typeof message !== 'string' || !message.trim()) {
      res.status(400).json({ error: 'message is required' });
      return;
    }
    await telegramBotService.requestDraftClarification({
      approvalId: req.params.id,
      clarificationText: message.trim(),
      actorName: 'Dashboard Admin',
      actorChatId: 'dashboard',
      actorRole: 'system_admin',
    });
    res.json({ ok: true });
  });

  // --- Notifications ---
  router.get('/notifications', async (_req, res) => {
    const result = await query(
      `SELECT * FROM notifications ORDER BY created_at DESC LIMIT 100`,
    );
    res.json({ notifications: result.rows });
  });

  router.post('/notifications/:id/read', async (req, res) => {
    await query(`UPDATE notifications SET read_at = NOW() WHERE id = $1`, [req.params.id]);
    res.json({ ok: true });
  });

  // --- Telegram Bot Settings & Members ---
  router.get('/system/settings', async (_req, res) => {
    const settings = await getSystemSettings();
    res.json(settings);
  });

  router.get('/system/providers', async (_req, res) => {
    const providers = await engine.checkAllProvidersHealth();
    res.json({ providers });
  });

  router.post('/system/providers/check-updates', async (_req, res) => {
    await engine.checkAllProvidersHealth();
    const updates = await checkAllProviderUpdates({ notifyOnNewUpdate: false });
    const providers = await engine.checkAllProvidersHealth();
    res.json({ updates, providers });
  });

  router.post('/system/providers/:id/update', async (req, res) => {
    const providerId = req.params.id;
    if (!isValidProviderId(providerId)) {
      res.status(400).json({ error: `Unknown provider: ${providerId}` });
      return;
    }
    const result = await engine.updateProviderAndVerify(providerId);
    res.json(result);
  });

  router.get('/system/providers/discovery-prompt', (req, res) => {
    const name = typeof req.query.name === 'string' && req.query.name.trim()
      ? req.query.name.trim()
      : 'My AI Coding CLI';
    res.json({ prompt: buildProviderDiscoveryPrompt(name) });
  });

  router.post('/system/providers/discover', async (req, res) => {
    const { providerName, binary } = req.body || {};
    if (typeof providerName !== 'string' || !providerName.trim()) {
      res.status(400).json({ error: 'providerName is required' });
      return;
    }
    const result = await engine.discoverProviderProfile(
      providerName.trim(),
      typeof binary === 'string' ? binary.trim() : undefined,
    );
    res.json(result);
  });

  router.post('/system/providers/import-profile', async (req, res) => {
    const { profileJson } = req.body || {};
    if (!profileJson) {
      res.status(400).json({ error: 'profileJson (string or object) is required' });
      return;
    }
    const imported = await importProviderProfileFromJson(profileJson);
    const providers = await engine.checkAllProvidersHealth();
    res.status(201).json({ profile: imported, providers });
  });

  router.patch('/system/providers/:id/profile', async (req, res) => {
    const providerId = req.params.id;
    if (!isValidProviderId(providerId)) {
      res.status(400).json({ error: `Unknown provider: ${providerId}` });
      return;
    }
    const updated = await updateProviderProfile(providerId, req.body || {});
    if (!updated) {
      res.status(404).json({ error: 'Provider profile not found' });
      return;
    }
    const providers = await engine.checkAllProvidersHealth();
    res.json({ profile: updated, providers });
  });

  router.post('/system/providers/:id/logout-terminal', async (req, res) => {
    const providerId = req.params.id;
    if (!isValidProviderId(providerId)) {
      res.status(400).json({ error: `Unknown provider: ${providerId}` });
      return;
    }
    const result = await openProviderLogoutTerminal(providerId);
    res.json(result);
  });

  router.post('/system/providers/:id/repair', async (req, res) => {
    const providerId = req.params.id;
    if (!isValidProviderId(providerId)) {
      res.status(400).json({ error: `Unknown provider: ${providerId}` });
      return;
    }
    const result = await engine.repairProviderProfile(providerId);
    const providers = await engine.checkAllProvidersHealth();
    res.json({ ...result, providers });
  });

  router.post('/system/providers/:id/apply-repair', async (req, res) => {
    const providerId = req.params.id;
    if (!isValidProviderId(providerId)) {
      res.status(400).json({ error: `Unknown provider: ${providerId}` });
      return;
    }
    const profile = await applyProposedProviderProfile(providerId);
    const providers = await engine.checkAllProvidersHealth();
    res.json({ profile, providers });
  });

  router.post('/system/providers/:id/dismiss-drift', async (req, res) => {
    const providerId = req.params.id;
    if (!isValidProviderId(providerId)) {
      res.status(400).json({ error: `Unknown provider: ${providerId}` });
      return;
    }
    const profile = await dismissProviderDrift(providerId);
    const providers = await engine.checkAllProvidersHealth();
    res.json({ profile, providers });
  });

  router.post('/system/providers/custom', async (req, res) => {
    const {
      id,
      displayName,
      binary,
      commandTemplate,
      promptMode,
      versionCommand,
      loginCommand,
      installCommand,
    } = req.body || {};
    if (
      typeof displayName !== 'string' ||
      !displayName.trim() ||
      typeof binary !== 'string' ||
      !binary.trim() ||
      typeof commandTemplate !== 'string' ||
      !commandTemplate.trim()
    ) {
      res.status(400).json({ error: 'displayName, binary, and commandTemplate are required' });
      return;
    }
    const created = await upsertCustomProvider({
      id: typeof id === 'string' ? id : undefined,
      displayName,
      binary,
      commandTemplate,
      promptMode: promptMode === 'arg' ? 'arg' : 'stdin',
      versionCommand: typeof versionCommand === 'string' ? versionCommand : undefined,
      loginCommand: typeof loginCommand === 'string' ? loginCommand : undefined,
      installCommand: typeof installCommand === 'string' ? installCommand : null,
    });
    const providers = await engine.checkAllProvidersHealth();
    res.status(201).json({ customProvider: created, providers });
  });

  router.delete('/system/providers/custom/:id', async (req, res) => {
    await deleteCustomProvider(req.params.id);
    await deleteProviderProfileRow(req.params.id);
    const providers = await engine.checkAllProvidersHealth();
    res.json({ providers });
  });

  router.post('/system/providers/:id/install', async (req, res) => {
    const providerId = req.params.id;
    if (!isValidProviderId(providerId)) {
      res.status(400).json({ error: `Unknown provider: ${providerId}` });
      return;
    }
    const result = await installProviderCli(providerId);
    const providers = await engine.checkAllProvidersHealth();
    res.json({ ...result, providers });
  });

  router.post('/system/providers/:id/login-terminal', async (req, res) => {
    const providerId = req.params.id;
    if (!isValidProviderId(providerId)) {
      res.status(400).json({ error: `Unknown provider: ${providerId}` });
      return;
    }
    const result = await openProviderLoginTerminal(providerId);
    res.json(result);
  });

  router.patch('/system/settings', async (req, res) => {
    const {
      responseLanguage,
      autoResumeOnQuotaReset,
      defaultArchitectProvider,
      defaultImplementerProvider,
      defaultReviewerProvider,
      defaultDocsProvider,
    } = req.body || {};
    const settings = await updateSystemSettings({
      responseLanguage: typeof responseLanguage === 'string' ? responseLanguage : undefined,
      autoResumeOnQuotaReset:
        typeof autoResumeOnQuotaReset === 'boolean' ? autoResumeOnQuotaReset : undefined,
      defaultArchitectProvider:
        typeof defaultArchitectProvider === 'string' ? (defaultArchitectProvider as any) : undefined,
      defaultImplementerProvider:
        typeof defaultImplementerProvider === 'string'
          ? (defaultImplementerProvider as any)
          : undefined,
      defaultReviewerProvider:
        typeof defaultReviewerProvider === 'string' ? (defaultReviewerProvider as any) : undefined,
      defaultDocsProvider:
        typeof defaultDocsProvider === 'string' ? (defaultDocsProvider as any) : undefined,
    });
    res.json(settings);
  });

  router.get('/projects/:id/costs', async (req, res) => {
    const summary = await getProjectCostSummary(req.params.id);
    res.json(summary);
  });

  router.post('/system/detect-verification', async (req, res) => {
    const { repoPath } = req.body || {};
    if (typeof repoPath !== 'string' || !repoPath.trim()) {
      res.status(400).json({ error: 'repoPath is required' });
      return;
    }
    const safePath = assertAllowedRepoPath(repoPath.trim());
    const detected = await detectVerificationCommands(safePath);
    res.json(detected);
  });

  router.post('/projects/:id/detect-verification', async (req, res) => {
    const project = await engine.getProject(req.params.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    const detected = await detectVerificationCommands(project.repo_path);
    res.json(detected);
  });

  // --- Human Action Step-by-Step AI Guide / Full Chat ---
  router.get('/approvals/:id/guide', async (req, res) => {
    const [session, approval] = await Promise.all([
      getHumanGuideSession(req.params.id),
      getApprovalContextForGuide(req.params.id),
    ]);
    res.json({ session, approval });
  });

  router.post('/approvals/:id/guide/start', async (req, res) => {
    const session = await startHumanGuideSession(req.params.id);
    res.json({ session });
  });

  router.post('/approvals/:id/guide/chat', async (req, res) => {
    const { message, attachments } = req.body || {};
    const session = await sendHumanGuideChatMessage(req.params.id, {
      message: typeof message === 'string' ? message : undefined,
      attachments: Array.isArray(attachments) ? attachments : undefined,
    });
    res.json({ session });
  });

  router.get('/approvals/:id/guide/attachments/:filename', (req, res) => {
    const filePath = resolveGuideAttachmentPath(req.params.id, req.params.filename);
    if (!filePath) {
      res.status(404).json({ error: 'Attachment not found' });
      return;
    }
    res.sendFile(filePath);
  });

  router.post('/approvals/:id/guide/reply', async (req, res) => {
    const { action, message } = req.body || {};
    if (action !== 'next_step' && action !== 'question' && action !== 'summarize') {
      res.status(400).json({ error: 'action must be next_step, question, or summarize' });
      return;
    }
    const session = await replyHumanGuideSession(req.params.id, {
      action,
      message: typeof message === 'string' ? message : undefined,
    });
    res.json({ session });
  });

  router.post('/approvals/:id/guide/execute-step', async (req, res) => {
    const { message } = req.body || {};
    const result = await executeCurrentGuideStep(
      req.params.id,
      typeof message === 'string' ? message : undefined,
    );
    res.json(result);
  });

  // --- Dynamic Project Settings, Encrypted Vault & SSH Keypair Generator ---
  router.get('/projects/:id/dynamic-settings', async (req, res) => {
    const data = await getProjectDynamicSettings(req.params.id);
    res.json(data);
  });

  router.post('/projects/:id/dynamic-settings/discover', async (req, res) => {
    await discoverProjectSettingsSchema(req.params.id);
    const data = await getProjectDynamicSettings(req.params.id);
    res.json(data);
  });

  router.patch('/projects/:id/dynamic-settings', async (req, res) => {
    const { values } = req.body || {};
    if (!values || typeof values !== 'object') {
      res.status(400).json({ error: 'values object is required' });
      return;
    }
    await saveProjectDynamicSettings(req.params.id, values as Record<string, string>);
    const data = await getProjectDynamicSettings(req.params.id);
    res.json(data);
  });

  router.post('/projects/:id/dynamic-settings/generate-ssh-key', async (req, res) => {
    const { fieldKey } = req.body || {};
    if (typeof fieldKey !== 'string' || !fieldKey.trim()) {
      res.status(400).json({ error: 'fieldKey is required' });
      return;
    }
    const generated = await generateProjectSshKey(req.params.id, fieldKey.trim());
    const data = await getProjectDynamicSettings(req.params.id);
    res.json({ ...generated, settings: data });
  });

  router.post('/projects/:id/dynamic-settings/test-ssh', async (req, res) => {
    const { targetName } = req.body || {};
    if (typeof targetName !== 'string' || !targetName.trim()) {
      res.status(400).json({ error: 'targetName is required' });
      return;
    }
    const result = await executeBrokerSshCommand({
      projectId: req.params.id,
      taskId: null,
      targetName: targetName.trim(),
      command: 'echo BEETHOVEN_SSH_OK && hostname && uname -sr',
      timeoutMs: 20_000,
      adminTest: true,
    });
    res.json(result);
  });

  router.get('/projects/:id/broker-audit', async (req, res) => {
    const rows = await query(
      `SELECT * FROM broker_audit_log WHERE project_id = $1 ORDER BY created_at DESC LIMIT 50`,
      [req.params.id],
    );
    res.json({ logs: rows.rows });
  });

  router.get('/telegram/settings', async (_req, res) => {
    const state = await telegramBotService.getDashboardState();
    res.json(state);
  });

  router.patch('/telegram/settings', async (req, res) => {
    const { enabled, botToken, notificationsEnabled } = req.body || {};
    const state = await telegramBotService.saveSettings({
      enabled: typeof enabled === 'boolean' ? enabled : undefined,
      botToken: typeof botToken === 'string' ? botToken : undefined,
      notificationsEnabled:
        typeof notificationsEnabled === 'boolean' ? notificationsEnabled : undefined,
    });
    res.json(state);
  });

  router.post('/telegram/regenerate-invite', async (_req, res) => {
    const state = await telegramBotService.regenerateInviteLink();
    res.json(state);
  });

  router.patch('/telegram/users/:chatId', async (req, res) => {
    const { status, role, isAdmin } = req.body || {};
    if (status !== undefined && !['pending', 'approved', 'rejected'].includes(status)) {
      res.status(400).json({ error: 'Invalid status' });
      return;
    }
    if (role !== undefined && !['readonly', 'write'].includes(role)) {
      res.status(400).json({ error: 'Invalid role' });
      return;
    }
    const user = await telegramBotService.updateUser(req.params.chatId, {
      status,
      role,
      isAdmin: typeof isAdmin === 'boolean' ? isAdmin : undefined,
    });
    res.json({ user });
  });

  router.delete('/telegram/users/:chatId', async (req, res) => {
    await telegramBotService.deleteUser(req.params.chatId);
    res.json({ ok: true });
  });

  router.get('/telegram/audit', async (req, res) => {
    const projectId =
      typeof req.query.projectId === 'string' && req.query.projectId.trim()
        ? req.query.projectId.trim()
        : undefined;
    const limit =
      typeof req.query.limit === 'string' ? Number.parseInt(req.query.limit, 10) : 100;
    const entries = await listTelegramAudit({
      projectId,
      limit: Number.isFinite(limit) ? limit : 100,
    });
    res.json({ entries });
  });

  router.get('/projects/:id/telegram-permissions', async (req, res) => {
    const members = await telegramBotService.getProjectPermissions(req.params.id);
    res.json({ members });
  });

  router.put('/projects/:id/telegram-permissions/:chatId', async (req, res) => {
    const { role } = req.body || {};
    if (!['none', 'readonly', 'write', 'project_admin'].includes(role)) {
      res.status(400).json({ error: 'role must be none, readonly, write, or project_admin' });
      return;
    }
    const members = await telegramBotService.setProjectPermission(
      req.params.id,
      req.params.chatId,
      role,
    );
    res.json({ members });
  });

  return router;
}
