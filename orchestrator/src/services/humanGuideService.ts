import crypto from 'node:crypto';
import { query } from '../db/pool.js';
import { ClaudeCliAdapter } from '../adapters/claudeAdapter.js';
import { buildLanguageDirective } from './prompts.js';
import { getSystemSettings } from './systemSettingsService.js';

export interface GuideMessage {
  role: 'assistant' | 'user';
  content: string;
  action?: 'start' | 'next_step' | 'question' | 'summarize' | 'execute_step';
  createdAt: string;
}

export interface HumanGuideSessionRow {
  id: string;
  approval_id: string;
  project_id: string;
  task_id: string | null;
  claude_session_id: string | null;
  messages: GuideMessage[];
  final_summary: string | null;
  status: 'active' | 'completed';
  created_at: string;
  updated_at: string;
}

const claudeAdapter = new ClaudeCliAdapter();

export async function getHumanGuideSession(
  approvalId: string,
): Promise<HumanGuideSessionRow | null> {
  const res = await query<HumanGuideSessionRow>(
    `SELECT * FROM human_guide_sessions WHERE approval_id = $1`,
    [approvalId],
  );
  return res.rows[0] ?? null;
}

export async function startHumanGuideSession(
  approvalId: string,
): Promise<HumanGuideSessionRow> {
  const existing = await getHumanGuideSession(approvalId);
  if (existing && existing.messages.length > 0) {
    return existing;
  }

  const aprRes = await query<{
    id: string;
    project_id: string;
    task_id: string | null;
    title: string;
    description: string;
    payload: Record<string, unknown> | null;
    repo_path: string;
    project_name: string;
    claude_docs_model: string | null;
    task_key: string | null;
    task_title: string | null;
    human_checklist: string[] | null;
  }>(
    `SELECT a.id, a.project_id, a.task_id, a.title, a.description, a.payload,
            p.repo_path, p.name AS project_name, p.claude_docs_model,
            t.task_key, t.title AS task_title, t.human_checklist
     FROM human_approvals a
     JOIN projects p ON p.id = a.project_id
     LEFT JOIN tasks t ON t.id = a.task_id
     WHERE a.id = $1`,
    [approvalId],
  );
  const ctx = aprRes.rows[0];
  if (!ctx) throw new Error('Approval not found');

  const sysSettings = await getSystemSettings();
  const langRule = buildLanguageDirective(sysSettings.responseLanguage);

  const checklist =
    Array.isArray(ctx.human_checklist) && ctx.human_checklist.length > 0
      ? ctx.human_checklist
      : Array.isArray(ctx.payload?.checklist)
        ? (ctx.payload.checklist as string[])
        : [];

  const sessionId = crypto.randomUUID();
  const prompt = [
    `You are a focused, practical Step-by-Step AI Guide helping a human complete a single Human Action Task for project "${ctx.project_name}".`,
    langRule,
    '',
    `TASK: ${ctx.task_key ? `[${ctx.task_key}] ` : ''}${ctx.task_title || ctx.title}`,
    `DESCRIPTION:\n${ctx.description}`,
    ...(checklist.length > 0
      ? ['', 'CHECKLIST:', ...checklist.map((c, i) => `${i + 1}. ${c}`)]
      : []),
    '',
    'RULES FOR THIS INTERACTIVE GUIDE:',
    '- You have read-only access to the repository if you need to check exact config files, scripts, or docs.',
    '- Guide the user STRICTLY ONE STEP AT A TIME. Do NOT dump the entire procedure at once.',
    '- Right now, give a brief 1-sentence overview of how many steps this will take, and then present ONLY **Step 1** with concrete, actionable instructions (exact commands, clicks, or values).',
    '- Never ask the user to paste raw private keys or sensitive passwords into chat — if a secret is needed, tell them to store it in Beethoven Project Settings (Vault).',
    '- End by inviting the user to either click "Done / Next Step" (with any output) or ask a question about Step 1.',
  ]
    .filter(Boolean)
    .join('\n');

  const result = await claudeAdapter.run({
    workingDir: ctx.repo_path,
    prompt,
    sessionId,
    model: ctx.claude_docs_model || 'sonnet',
    effort: 'low',
    readOnly: true,
    timeoutMs: 180_000,
  });

  if (result.status !== 'succeeded') {
    throw new Error(result.errorMessage || `AI Guide failed (${result.status})`);
  }

  const messages: GuideMessage[] = [
    {
      role: 'assistant',
      content: result.textOutput.trim(),
      action: 'start',
      createdAt: new Date().toISOString(),
    },
  ];

  const saved = await query<HumanGuideSessionRow>(
    `INSERT INTO human_guide_sessions (approval_id, project_id, task_id, claude_session_id, messages, status)
     VALUES ($1, $2, $3, $4, $5::jsonb, 'active')
     ON CONFLICT (approval_id) DO UPDATE SET
       claude_session_id = excluded.claude_session_id,
       messages = excluded.messages,
       status = 'active',
       updated_at = NOW()
     RETURNING *`,
    [
      approvalId,
      ctx.project_id,
      ctx.task_id,
      result.sessionId || sessionId,
      JSON.stringify(messages),
    ],
  );

  return saved.rows[0];
}

export async function replyHumanGuideSession(
  approvalId: string,
  params: {
    action: 'next_step' | 'question' | 'summarize';
    message?: string;
  },
): Promise<HumanGuideSessionRow> {
  const session = await getHumanGuideSession(approvalId);
  if (!session) {
    throw new Error('AI Guide session has not been started yet');
  }

  const projRes = await query<{ repo_path: string; claude_docs_model: string | null }>(
    `SELECT repo_path, claude_docs_model FROM projects WHERE id = $1`,
    [session.project_id],
  );
  const project = projRes.rows[0];
  if (!project) throw new Error('Project not found');

  const sysSettings = await getSystemSettings();
  const langRule = buildLanguageDirective(sysSettings.responseLanguage);
  const userText = (params.message || '').trim();

  let prompt = '';
  let userDisplay = userText;

  if (params.action === 'next_step') {
    userDisplay = userText
      ? `✅ مرحله انجام شد — ${userText}`
      : '✅ این مرحله انجام شد، بریم مرحله بعدی';
    prompt = [
      langRule,
      userText
        ? `The user confirmed the current step is DONE and reported: "${userText}".`
        : 'The user confirmed the current step is DONE.',
      'Briefly acknowledge and present ONLY the NEXT single step clearly and concisely.',
      'If ALL steps of this Human Action Task are now finished, clearly state that all steps are complete and provide a concise Completion Summary the user can save to unblock downstream tasks.',
    ]
      .filter(Boolean)
      .join('\n');
  } else if (params.action === 'summarize') {
    userDisplay = '📋 خلاصه‌سازی خروجی برای ثبت در تسک';
    prompt = [
      langRule,
      'Produce a concise 3-8 line Completion Output summarizing everything completed and any non-secret outputs/confirmations (domains, IPs, URLs, decisions, verified statuses) that downstream AI agents need to know.',
      'Never include raw passwords or private keys. Output ONLY the clean summary text.',
    ]
      .filter(Boolean)
      .join('\n');
  } else {
    if (!userText) throw new Error('Question text is required');
    prompt = [
      langRule,
      `The user has a question or needs more detail about the CURRENT step:\n"${userText}"`,
      'Answer clearly and concisely, staying on the current step until the user confirms it is done.',
    ]
      .filter(Boolean)
      .join('\n');
  }

  const result = await claudeAdapter.run({
    workingDir: project.repo_path,
    prompt,
    resumeSessionId: session.claude_session_id || undefined,
    model: project.claude_docs_model || 'sonnet',
    effort: 'low',
    readOnly: true,
    timeoutMs: 180_000,
  });

  if (result.status !== 'succeeded') {
    throw new Error(result.errorMessage || `AI Guide reply failed (${result.status})`);
  }

  const replyText = result.textOutput.trim();
  const now = new Date().toISOString();
  const nextMessages: GuideMessage[] = [
    ...(Array.isArray(session.messages) ? session.messages : []),
    {
      role: 'user',
      content: userDisplay,
      action: params.action,
      createdAt: now,
    },
    {
      role: 'assistant',
      content: replyText,
      action: params.action,
      createdAt: new Date().toISOString(),
    },
  ];

  const finalSummary = params.action === 'summarize' ? replyText : session.final_summary;

  const updated = await query<HumanGuideSessionRow>(
    `UPDATE human_guide_sessions
     SET claude_session_id = COALESCE($1, claude_session_id),
         messages = $2::jsonb,
         final_summary = $3,
         updated_at = NOW()
     WHERE approval_id = $4
     RETURNING *`,
    [
      result.sessionId || session.claude_session_id,
      JSON.stringify(nextMessages),
      finalSummary,
      approvalId,
    ],
  );

  return updated.rows[0];
}

export async function executeCurrentGuideStep(
  approvalId: string,
  extraInstruction?: string,
): Promise<{ session: HumanGuideSessionRow; executionSummary: string }> {
  const session = await getHumanGuideSession(approvalId);
  if (!session || !Array.isArray(session.messages) || session.messages.length === 0) {
    throw new Error('AI Guide session has not been started yet');
  }

  const lastAssistantMsg = [...session.messages]
    .reverse()
    .find((m) => m.role === 'assistant');
  if (!lastAssistantMsg) {
    throw new Error('No current AI Guide step found to execute');
  }

  const projRes = await query<{ repo_path: string; name: string; claude_docs_model: string | null }>(
    `SELECT repo_path, name, claude_docs_model FROM projects WHERE id = $1`,
    [session.project_id],
  );
  const project = projRes.rows[0];
  if (!project) throw new Error('Project not found');

  const sysSettings = await getSystemSettings();
  const langRule = buildLanguageDirective(sysSettings.responseLanguage);

  const execPrompt = [
    `You are a focused one-shot executor with WRITE access to repository "${project.name}".`,
    langRule,
    '',
    'The user explicitly approved executing ONLY the following step from the Step-by-Step Human Action Guide:',
    '=== STEP TO EXECUTE ===',
    lastAssistantMsg.content,
    ...(extraInstruction?.trim()
      ? ['', '=== ADDITIONAL USER INSTRUCTION ===', extraInstruction.trim()]
      : []),
    '',
    'STRICT SAFETY RULES:',
    '- Execute ONLY the exact file edits / git commands requested in the step above (e.g. updating docs/decisions.md and committing).',
    '- Do NOT modify unrelated source code, do NOT run destructive git commands (no force push, no reset --hard), and do NOT touch files the step explicitly forbids.',
    '- At the end, report concisely: which file(s) were changed, the commit hash (if committed), and any verification output.',
  ]
    .filter(Boolean)
    .join('\n');

  const execResult = await claudeAdapter.run({
    workingDir: project.repo_path,
    prompt: execPrompt,
    model: project.claude_docs_model || 'sonnet',
    effort: 'medium',
    readOnly: false,
    allowedTools: ['Read', 'Glob', 'Grep', 'Edit', 'Write', 'Bash'],
    timeoutMs: 240_000,
  });

  if (execResult.status !== 'succeeded') {
    throw new Error(execResult.errorMessage || `Step execution failed (${execResult.status})`);
  }

  const executionSummary = execResult.textOutput.trim();

  // Feed the execution result right back into the read-only AI Guide session as a completed step!
  const updatedSession = await replyHumanGuideSession(approvalId, {
    action: 'next_step',
    message: `⚡ [Executed automatically in a write-enabled session]\n${executionSummary}`,
  });

  return { session: updatedSession, executionSummary };
}
