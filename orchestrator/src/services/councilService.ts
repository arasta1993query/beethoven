import crypto from 'node:crypto';
import { ClaudeCliAdapter } from '../adapters/claudeAdapter.js';
import { CodexCliAdapter } from '../adapters/codexAdapter.js';
import type { AgentExecutionResult } from '../adapters/types.js';
import { query } from '../db/pool.js';
import { saveExecutionLogFile } from './executionLogStore.js';
import { eventBus, logger } from './logger.js';
import { extractUsageMetrics } from './metricsExtractor.js';
import { processRegistry } from './processRegistry.js';
import { buildLanguageDirective } from './prompts.js';
import { getSystemSettings } from './systemSettingsService.js';

export interface CouncilRoleDef {
  key: string;
  title: string;
  shortLabel: string;
  preferredAgent: 'claude' | 'codex';
  optional: boolean;
  description: string;
  systemFocus: string;
}

export const COUNCIL_ROLES: CouncilRoleDef[] = [
  {
    key: 'mastermind',
    title: 'Mastermind & Facilitator',
    shortLabel: 'Mastermind',
    preferredAgent: 'claude',
    optional: false,
    description: 'Synthesizes all perspectives into clear Meeting Minutes, options, and final docs.',
    systemFocus:
      'You are the Mastermind & Session Facilitator. Synthesize all specialist viewpoints objectively, highlight genuine consensus, lay out unresolved trade-offs as clear Option A / Option B choices, and list concise open decisions for the human owner.',
  },
  {
    key: 'product_manager',
    title: 'Product & UX Lead',
    shortLabel: 'Product & UX',
    preferredAgent: 'codex',
    optional: false,
    description: 'User flows, MVP scope vs Phase 2, acceptance criteria, and product edge cases.',
    systemFocus:
      'You are the Product & UX Lead. Focus on end-user value, concrete user journeys, MVP boundaries vs future phases, acceptance criteria, and product/UX edge cases. Be practical and avoid fluff.',
  },
  {
    key: 'cto_architect',
    title: 'CTO / Software Architect',
    shortLabel: 'CTO / Architect',
    preferredAgent: 'claude',
    optional: false,
    description: 'Inspects the real codebase (read-only), data models, API contracts, and system architecture.',
    systemFocus:
      'You are the CTO & Principal Software Architect. Inspect the actual repository (read-only) to ground your recommendations in existing modules, data models, API contracts, dependencies, and maintainability.',
  },
  {
    key: 'qa_security',
    title: "QA / Security / Devil's Advocate",
    shortLabel: 'QA & Security',
    preferredAgent: 'codex',
    optional: false,
    description: 'Challenges assumptions, uncovers security holes, failure modes, and missing tests.',
    systemFocus:
      "You are the QA Lead, Security Reviewer, and Devil's Advocate. Your job is to challenge optimistic assumptions, expose security/privacy vulnerabilities, identify failure modes, race conditions, performance bottlenecks, and critical test scenarios.",
  },
  {
    key: 'ui_design',
    title: 'UI & Design Systems Specialist',
    shortLabel: 'UI / Design',
    preferredAgent: 'claude',
    optional: true,
    description: 'Visual hierarchy, RTL/Persian UX, design system reuse, accessibility, and responsive states.',
    systemFocus:
      'You are the UI & Design Systems Specialist. Focus on layout structure, visual hierarchy, RTL/localization ergonomics, component reuse, loading/empty/error states, and accessibility.',
  },
  {
    key: 'domain_researcher',
    title: 'Domain & Business Researcher',
    shortLabel: 'Domain / Business',
    preferredAgent: 'codex',
    optional: true,
    description: 'Market benchmarks, competitor/website analysis, domain rules, and monetization/retention.',
    systemFocus:
      'You are the Domain & Business Researcher. Analyze provided website/reference materials, domain best practices, competitive positioning, business rules, and user retention/monetization implications.',
  },
];

export const COUNCIL_ROLE_MAP = new Map(COUNCIL_ROLES.map((r) => [r.key, r]));

export interface CouncilSessionRow {
  id: string;
  project_id: string;
  title: string;
  topic: string;
  reference_urls: string[];
  reference_context: string;
  selected_roles: string[];
  status: string;
  current_round: number;
  minutes_markdown: string;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface CouncilContributionRow {
  id: string;
  council_id: string;
  round_number: number;
  phase: string;
  role_key: string;
  role_title: string;
  agent_type: string;
  model_used: string | null;
  content: string;
  execution_id: string | null;
  duration_ms: number;
  total_tokens: number;
  cost_usd: number;
  created_at: string;
}

interface ProjectMeta {
  id: string;
  name: string;
  repo_path: string;
  claude_model: string | null;
  claude_docs_model: string | null;
  codex_model: string | null;
  claude_effort: string | null;
  claude_docs_effort: string | null;
  codex_effort: string | null;
  claude_cooldown_until?: string | null;
  codex_cooldown_until?: string | null;
  response_language?: string | null;
}

function parseJsonArray(val: unknown, fallback: string[] = []): string[] {
  if (Array.isArray(val)) return val.map(String);
  if (typeof val === 'string') {
    try {
      const parsed = JSON.parse(val);
      if (Array.isArray(parsed)) return parsed.map(String);
    } catch {
      // ignore
    }
  }
  return fallback;
}

function normalizeSession(row: any): CouncilSessionRow {
  return {
    ...row,
    reference_urls: parseJsonArray(row.reference_urls, []),
    selected_roles: parseJsonArray(row.selected_roles, [
      'mastermind',
      'product_manager',
      'cto_architect',
      'qa_security',
    ]),
  };
}

function isSafePublicUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase();
    if (
      h === 'localhost' ||
      h === '::1' ||
      h.endsWith('.local') ||
      /^127\./.test(h) ||
      /^10\./.test(h) ||
      /^192\.168\./.test(h) ||
      /^169\.254\./.test(h) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(h)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function fetchUrlsContext(urls: string[]): Promise<string> {
  const cleanUrls = urls.map((u) => u.trim()).filter((u) => isSafePublicUrl(u)).slice(0, 5);
  if (cleanUrls.length === 0) return '';

  const chunks: string[] = [];
  for (const url of cleanUrls) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 12_000);
      const res = await fetch(url, {
        signal: ctrl.signal,
        headers: { 'User-Agent': 'Beethoven-Council-Researcher/1.0' },
      });
      clearTimeout(timer);
      if (!res.ok) {
        chunks.push(`### URL: ${url}\n(Failed to fetch: HTTP ${res.status})`);
        continue;
      }
      const html = await res.text();
      const text = html
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 8_000);
      chunks.push(`### Reference URL: ${url}\n${text}`);
    } catch (err) {
      chunks.push(
        `### URL: ${url}\n(Could not fetch: ${err instanceof Error ? err.message : String(err)})`,
      );
    }
  }
  return chunks.join('\n\n');
}

class CouncilService {
  private readonly claude = new ClaudeCliAdapter();
  private readonly codex = new CodexCliAdapter();
  private readonly runningCouncils = new Set<string>();

  async listSessions(projectId: string): Promise<CouncilSessionRow[]> {
    const res = await query<any>(
      `SELECT * FROM council_sessions WHERE project_id = $1 ORDER BY updated_at DESC`,
      [projectId],
    );
    return res.rows.map(normalizeSession);
  }

  async getSessionDetail(councilId: string): Promise<{
    session: CouncilSessionRow;
    contributions: CouncilContributionRow[];
  } | null> {
    const sRes = await query<any>(`SELECT * FROM council_sessions WHERE id = $1`, [councilId]);
    if (!sRes.rows[0]) return null;
    const cRes = await query<CouncilContributionRow>(
      `SELECT * FROM council_contributions WHERE council_id = $1 ORDER BY created_at ASC`,
      [councilId],
    );
    return {
      session: normalizeSession(sRes.rows[0]),
      contributions: cRes.rows,
    };
  }

  async createAndStartSession(input: {
    projectId: string;
    title?: string;
    topic: string;
    referenceUrls?: string[];
    referenceContext?: string;
    selectedRoles?: string[];
  }): Promise<CouncilSessionRow> {
    const roles = Array.from(
      new Set([
        'mastermind',
        ...(input.selectedRoles && input.selectedRoles.length > 0
          ? input.selectedRoles.filter((k) => COUNCIL_ROLE_MAP.has(k))
          : ['product_manager', 'cto_architect', 'qa_security']),
      ]),
    );
    const id = crypto.randomUUID();
    const title = (input.title || input.topic.slice(0, 72)).trim() || 'Refinement Council';
    const urls = (input.referenceUrls || []).map((u) => u.trim()).filter(Boolean);

    await query(
      `INSERT INTO council_sessions (id, project_id, title, topic, reference_urls, reference_context, selected_roles, status, current_round)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'researching', 1)`,
      [
        id,
        input.projectId,
        title,
        input.topic.trim(),
        JSON.stringify(urls),
        (input.referenceContext || '').trim(),
        JSON.stringify(roles),
      ],
    );

    const detail = await this.getSessionDetail(id);
    if (!detail) throw new Error('Failed to create council session');

    // Run asynchronously so HTTP returns immediately while live events stream to dashboard
    this.runCouncilRound(id, 1).catch((err) => {
      logger.error({ err, councilId: id }, 'Council round 1 failed');
    });

    return detail.session;
  }

  async addFeedbackAndRunRound(input: {
    councilId: string;
    feedback: string;
    extraRoles?: string[];
    extraUrls?: string[];
  }): Promise<CouncilSessionRow> {
    const detail = await this.getSessionDetail(input.councilId);
    if (!detail) throw new Error('Council session not found');
    if (this.runningCouncils.has(input.councilId)) {
      throw new Error('This council session is already running a round');
    }

    const nextRound = detail.session.current_round + 1;
    const mergedRoles = Array.from(
      new Set([
        ...detail.session.selected_roles,
        ...(input.extraRoles || []).filter((k) => COUNCIL_ROLE_MAP.has(k)),
      ]),
    );
    const mergedUrls = Array.from(
      new Set([...detail.session.reference_urls, ...(input.extraUrls || []).map((u) => u.trim()).filter(Boolean)]),
    );

    await query(
      `INSERT INTO council_contributions (id, council_id, round_number, phase, role_key, role_title, agent_type, content)
       VALUES ($1, $2, $3, 'user_feedback', 'user', 'Project Owner (You)', 'user', $4)`,
      [crypto.randomUUID(), input.councilId, nextRound, input.feedback.trim()],
    );
    await query(
      `UPDATE council_sessions
       SET selected_roles = $1, reference_urls = $2, status = 'researching', current_round = $3, last_error = NULL, updated_at = NOW()
       WHERE id = $4`,
      [JSON.stringify(mergedRoles), JSON.stringify(mergedUrls), nextRound, input.councilId],
    );

    this.runCouncilRound(input.councilId, nextRound, input.feedback.trim()).catch((err) => {
      logger.error({ err, councilId: input.councilId, round: nextRound }, 'Council follow-up round failed');
    });

    const updated = await this.getSessionDetail(input.councilId);
    return updated!.session;
  }

  async generateDocsFromMinutes(councilId: string, extraInstructions?: string): Promise<CouncilContributionRow> {
    const detail = await this.getSessionDetail(councilId);
    if (!detail) throw new Error('Council session not found');
    if (!detail.session.minutes_markdown.trim()) {
      throw new Error('No meeting minutes available yet to turn into documentation');
    }
    const project = await this.getProject(detail.session.project_id);
    if (!project) throw new Error('Project not found');

    const prompt = [
      `You are the Mastermind / Lead Architect updating project documentation based on an APPROVED Refinement Council Meeting Minutes.`,
      `Project: ${project.name}`,
      `STRICT NO-CODE RULE: You may ONLY create or update documentation files (docs/*.md, README.md, CLAUDE.md, roadmap.md, decisions.md). NEVER create or edit source code files (.cs, .ts, .tsx, .dart, .py, etc.) or run builds.`,
      '',
      `=== APPROVED MEETING MINUTES ===`,
      detail.session.minutes_markdown,
      extraInstructions ? `\n=== ADDITIONAL OWNER INSTRUCTIONS ===\n${extraInstructions}` : '',
      '',
      `Tasks:`,
      `1. Update docs/decisions.md with the agreed architectural & product decisions.`,
      `2. Update docs/roadmap.md (and create/update a dedicated spec/PRD doc under docs/ if appropriate) with clear milestones and acceptance criteria.`,
      `3. Reply in the same language as the Meeting Minutes summarizing every documentation file you created or updated.`,
    ].join('\n');

    const runRes = await this.executeRoleAgent({
      project,
      councilId,
      roundNumber: detail.session.current_round,
      phase: 'docs',
      role: COUNCIL_ROLE_MAP.get('mastermind')!,
      prompt,
      readOnly: false,
      allowedTools: ['Read', 'Glob', 'Grep', 'Edit', 'Write'],
    });

    await query(
      `UPDATE council_sessions SET status = 'docs_generated', updated_at = NOW() WHERE id = $1`,
      [councilId],
    );
    eventBus.emitEvent({
      type: 'project.updated',
      projectId: project.id,
      payload: { councilId, councilStatus: 'docs_generated' },
    });
    return runRes;
  }

  private async getProject(projectId: string): Promise<ProjectMeta | null> {
    const res = await query<ProjectMeta>(`SELECT * FROM projects WHERE id = $1`, [projectId]);
    return res.rows[0] ?? null;
  }

  private resolveAgentForRole(project: ProjectMeta, role: CouncilRoleDef): 'claude' | 'codex' {
    const claudeCooling = Boolean(
      project.claude_cooldown_until && Date.parse(project.claude_cooldown_until) > Date.now(),
    );
    const codexCooling = Boolean(
      project.codex_cooldown_until && Date.parse(project.codex_cooldown_until) > Date.now(),
    );
    if (role.preferredAgent === 'claude' && claudeCooling && !codexCooling) return 'codex';
    if (role.preferredAgent === 'codex' && codexCooling && !claudeCooling) return 'claude';
    return role.preferredAgent;
  }

  private async executeRoleAgent(params: {
    project: ProjectMeta;
    councilId: string;
    roundNumber: number;
    phase: 'research' | 'debate' | 'minutes' | 'docs';
    role: CouncilRoleDef;
    prompt: string;
    readOnly: boolean;
    allowedTools?: string[];
  }): Promise<CouncilContributionRow> {
    const { project, councilId, roundNumber, phase, role, prompt, readOnly, allowedTools } = params;
    const agentType = this.resolveAgentForRole(project, role);
    const executionId = crypto.randomUUID();
    const model =
      agentType === 'claude'
        ? phase === 'docs'
          ? project.claude_docs_model || project.claude_model || 'sonnet'
          : project.claude_model
        : project.codex_model;
    const effort =
      agentType === 'claude'
        ? phase === 'docs'
          ? project.claude_docs_effort || 'low'
          : project.claude_effort || 'medium'
        : project.codex_effort || 'medium';

    await query(
      `INSERT INTO agent_executions (id, project_id, task_id, session_id, agent_type, phase, prompt, status, model_used, effort_level)
       VALUES ($1, $2, NULL, NULL, $3, $4, $5, 'running', $6, $7)`,
      [
        executionId,
        project.id,
        agentType,
        `council_${phase}:${role.key}`,
        prompt.slice(0, 600),
        model || null,
        effort,
      ],
    );

    eventBus.emitEvent({
      type: 'agent.started',
      projectId: project.id,
      payload: {
        executionId,
        agentType,
        phase: `council ${phase} (${role.shortLabel})`,
        councilId,
      },
    });

    const onStdout = (chunk: string) => {
      eventBus.emitEvent({
        type: 'agent.output',
        projectId: project.id,
        payload: { executionId, agentType, stream: 'stdout', chunk },
      });
    };
    const onStderr = (chunk: string) => {
      eventBus.emitEvent({
        type: 'agent.output',
        projectId: project.id,
        payload: { executionId, agentType, stream: 'stderr', chunk },
      });
    };

    // Agents research & debate internally in technical English; only human-facing Meeting Minutes use the configured communication language
    const sysSettings = phase === 'minutes' ? await getSystemSettings() : null;
    const langDirective = sysSettings ? buildLanguageDirective(sysSettings.responseLanguage) : '';
    const effectivePrompt = langDirective ? `${prompt}\n\n${langDirective}` : prompt;

    let result: AgentExecutionResult;
    if (agentType === 'claude') {
      result = await this.claude.run({
        workingDir: project.repo_path,
        prompt: effectivePrompt,
        systemPrompt: langDirective ? `${role.systemFocus}\n\n${langDirective}` : role.systemFocus,
        model: model || undefined,
        effort,
        readOnly,
        allowedTools,
        onSpawn: (pid, child) => {
          processRegistry.register({
            executionId,
            projectId: project.id,
            pid,
            child,
            startedAt: Date.now(),
          });
          query(`UPDATE agent_executions SET pid = $1 WHERE id = $2`, [pid, executionId]).catch(() => {});
        },
        onStdout,
        onStderr,
      });
    } else {
      result = await this.codex.run({
        workingDir: project.repo_path,
        prompt: `${role.systemFocus}\n\n${effectivePrompt}`,
        model: model || undefined,
        effort,
        readOnly,
        onSpawn: (pid, child) => {
          processRegistry.register({
            executionId,
            projectId: project.id,
            pid,
            child,
            startedAt: Date.now(),
          });
          query(`UPDATE agent_executions SET pid = $1 WHERE id = $2`, [pid, executionId]).catch(() => {});
        },
        onStdout,
        onStderr,
      });
    }

    processRegistry.unregister(executionId);

    const metrics = extractUsageMetrics(agentType, result.rawStdout || '', model || null);
    const logFilePath = await saveExecutionLogFile({
      id: executionId,
      projectId: project.id,
      taskId: null,
      sessionId: null,
      agentType,
      phase: `council_${phase}_${role.key}`,
      status: result.status,
      exitCode: result.exitCode,
      durationMs: result.durationMs,
      prompt,
      rawStdout: result.rawStdout,
      rawStderr: result.rawStderr,
      parsedOutput: result.structuredOutput ?? null,
      errorMessage: result.errorMessage ?? null,
      savedAt: new Date().toISOString(),
    }).catch(() => null);

    await query(
      `UPDATE agent_executions
       SET exit_code = $1, status = $2, duration_ms = $3, error_message = $4, finished_at = NOW(),
           log_file_path = $5, model_used = $6, input_tokens = $7, output_tokens = $8,
           cached_tokens = $9, total_tokens = $10, cost_usd = $11
       WHERE id = $12`,
      [
        result.exitCode,
        result.status,
        result.durationMs,
        result.errorMessage ?? null,
        logFilePath,
        metrics.modelUsed,
        metrics.inputTokens,
        metrics.outputTokens,
        metrics.cachedTokens,
        metrics.totalTokens,
        metrics.costUsd,
        executionId,
      ],
    );

    eventBus.emitEvent({
      type: 'agent.finished',
      projectId: project.id,
      payload: {
        executionId,
        agentType,
        phase: `council ${phase} (${role.shortLabel})`,
        status: result.status,
        durationMs: result.durationMs,
      },
    });

    const content =
      result.status === 'succeeded'
        ? (result.textOutput || '').trim() || '(No text output returned)'
        : `[${agentType.toUpperCase()} ${result.status}]: ${result.errorMessage || 'Execution failed'}`;

    const contribId = crypto.randomUUID();
    await query(
      `INSERT INTO council_contributions (
        id, council_id, round_number, phase, role_key, role_title, agent_type,
        model_used, content, execution_id, duration_ms, total_tokens, cost_usd
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [
        contribId,
        councilId,
        roundNumber,
        phase,
        role.key,
        role.title,
        agentType,
        metrics.modelUsed,
        content,
        executionId,
        result.durationMs,
        metrics.totalTokens,
        metrics.costUsd,
      ],
    );

    const rowRes = await query<CouncilContributionRow>(
      `SELECT * FROM council_contributions WHERE id = $1`,
      [contribId],
    );
    return rowRes.rows[0];
  }

  private async runCouncilRound(
    councilId: string,
    roundNumber: number,
    ownerFeedback?: string,
  ): Promise<void> {
    if (this.runningCouncils.has(councilId)) return;
    this.runningCouncils.add(councilId);

    try {
      const detail = await this.getSessionDetail(councilId);
      if (!detail) return;
      const project = await this.getProject(detail.session.project_id);
      if (!project) throw new Error('Project not found');

      const specialistRoles = detail.session.selected_roles
        .filter((k) => k !== 'mastermind')
        .map((k) => COUNCIL_ROLE_MAP.get(k))
        .filter((r): r is CouncilRoleDef => Boolean(r));
      const mastermindRole = COUNCIL_ROLE_MAP.get('mastermind')!;

      // Fetch any reference URLs once (only on round 1 or if new URLs added)
      const fetchedUrlText = await fetchUrlsContext(detail.session.reference_urls);
      const sharedBrief = [
        `Project: ${project.name}`,
        `Topic: ${detail.session.title}`,
        '',
        `=== OWNER REQUIREMENT / BRIEF ===`,
        detail.session.topic,
        detail.session.reference_context
          ? `\n=== PASTED REFERENCE DATA / NOTES ===\n${detail.session.reference_context}`
          : '',
        fetchedUrlText ? `\n=== FETCHED WEBSITE CONTENT ===\n${fetchedUrlText}` : '',
        detail.session.minutes_markdown
          ? `\n=== PREVIOUS MEETING MINUTES ===\n${detail.session.minutes_markdown}`
          : '',
        ownerFeedback
          ? `\n=== NEW FEEDBACK & QUESTIONS FROM OWNER (ROUND ${roundNumber}) ===\n${ownerFeedback}`
          : '',
      ]
        .filter(Boolean)
        .join('\n');

      // --- PHASE 1: PARALLEL INDEPENDENT RESEARCH ---
      await query(
        `UPDATE council_sessions SET status = 'researching', updated_at = NOW() WHERE id = $1`,
        [councilId],
      );
      eventBus.emitEvent({
        type: 'project.updated',
        projectId: project.id,
        payload: { councilId, councilStatus: 'researching', roundNumber },
      });

      const researchContributions = await Promise.all(
        specialistRoles.map((role) =>
          this.executeRoleAgent({
            project,
            councilId,
            roundNumber,
            phase: 'research',
            role,
            readOnly: true,
            prompt: [
              sharedBrief,
              '',
              `INSTRUCTIONS FOR ${role.title.toUpperCase()} (Phase 1 — Independent Research):`,
              `- Strictly READ-ONLY: do NOT edit any files or write feature code.`,
              `- Respond in the same language as the Owner's brief (if Persian, respond in clear Persian).`,
              `- Keep your position paper concise and high-signal (max ~500 words) with these exact sections:`,
              `  1. Key Findings (grounded in the repo/brief)`,
              `  2. Concrete Recommendations`,
              `  3. Risks & Trade-offs`,
              `  4. Open Questions for the Owner / Other Roles`,
            ].join('\n'),
          }),
        ),
      );

      // --- PHASE 2: FOCUSED CROSS-REVIEW DEBATE (1 ROUND) ---
      if (specialistRoles.length >= 2) {
        await query(
          `UPDATE council_sessions SET status = 'debating', updated_at = NOW() WHERE id = $1`,
          [councilId],
        );
        eventBus.emitEvent({
          type: 'project.updated',
          projectId: project.id,
          payload: { councilId, councilStatus: 'debating', roundNumber },
        });

        const peerSummary = researchContributions
          .map((c) => `### ${c.role_title} (${c.agent_type.toUpperCase()})\n${c.content.slice(0, 2200)}`)
          .join('\n\n---\n\n');

        await Promise.all(
          specialistRoles.map((role) =>
            this.executeRoleAgent({
              project,
              councilId,
              roundNumber,
              phase: 'debate',
              role,
              readOnly: true,
              prompt: [
                `Project: ${project.name} — Council Debate Round ${roundNumber}`,
                `Original Topic: ${detail.session.topic.slice(0, 800)}`,
                '',
                `=== PHASE 1 POSITION PAPERS FROM ALL COUNCIL MEMBERS ===`,
                peerSummary,
                '',
                `INSTRUCTIONS FOR ${role.title.toUpperCase()} (Phase 2 — Cross-Review & Debate):`,
                `- Strictly READ-ONLY.`,
                `- Do NOT repeat what everyone already agrees on or write polite filler.`,
                `- Focus ONLY on: (a) where you disagree with another role and why, (b) blind spots or risks they missed, (c) a concrete compromise or sharper recommendation.`,
                `- Keep it under ~300 words in the same language as the Owner's brief.`,
              ].join('\n'),
            }),
          ),
        );
      }

      // --- PHASE 3: MASTERMIND MEETING MINUTES ---
      await query(
        `UPDATE council_sessions SET status = 'synthesizing', updated_at = NOW() WHERE id = $1`,
        [councilId],
      );
      eventBus.emitEvent({
        type: 'project.updated',
        projectId: project.id,
        payload: { councilId, councilStatus: 'synthesizing', roundNumber },
      });

      const roundContribsRes = await query<CouncilContributionRow>(
        `SELECT * FROM council_contributions
         WHERE council_id = $1 AND round_number = $2 AND phase IN ('research', 'debate')
         ORDER BY created_at ASC`,
        [councilId, roundNumber],
      );
      const transcript = roundContribsRes.rows
        .map(
          (c) =>
            `### [${c.phase.toUpperCase()}] ${c.role_title} (${c.agent_type.toUpperCase()})\n${c.content.slice(0, 2200)}`,
        )
        .join('\n\n---\n\n');

      const minutesContrib = await this.executeRoleAgent({
        project,
        councilId,
        roundNumber,
        phase: 'minutes',
        role: mastermindRole,
        readOnly: true,
        prompt: [
          sharedBrief,
          '',
          `=== COUNCIL RESEARCH & DEBATE TRANSCRIPT (ROUND ${roundNumber}) ===`,
          transcript,
          '',
          `INSTRUCTIONS FOR MASTERMIND (Phase 3 — Final Meeting Minutes):`,
          `- Strictly READ-ONLY (do NOT edit files yet; wait for Owner approval).`,
          `- Write a crisp, executive **Meeting Minutes (صورت‌جلسه)** in the same language as the Owner's brief with these sections:`,
          `  1. **خلاصه اجرایی و توافق‌های قطعی** (Executive Summary & Agreed Decisions)`,
          `  2. **اختلاف‌نظرها و گزینه‌های پیشنهادی** (Option A vs Option B with clear pros/cons and which role supports each)`,
          `  3. **ریسک‌ها و راهکارهای کاهش ریسک** (Key Security / QA / Architecture Risks)`,
          `  4. **پیشنهاد ساختار مایل‌استون‌ها / فازبندی** (Proposed Milestones & Scope)`,
          `  5. **سوالات باز برای تصمیم شما** (Numbered Open Decisions only the Owner can decide)`,
        ].join('\n'),
      });

      await query(
        `UPDATE council_sessions
         SET status = 'awaiting_user', minutes_markdown = $1, last_error = NULL, updated_at = NOW()
         WHERE id = $2`,
        [minutesContrib.content, councilId],
      );
      eventBus.emitEvent({
        type: 'project.updated',
        projectId: project.id,
        payload: { councilId, councilStatus: 'awaiting_user', roundNumber },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await query(
        `UPDATE council_sessions SET status = 'failed', last_error = $1, updated_at = NOW() WHERE id = $2`,
        [msg, councilId],
      ).catch(() => {});
      eventBus.emitEvent({
        type: 'project.updated',
        payload: { councilId, councilStatus: 'failed' },
      });
      logger.error({ err, councilId }, 'Council session failed');
    } finally {
      this.runningCouncils.delete(councilId);
    }
  }
}

export const councilService = new CouncilService();
