import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config/env.js';
import { query } from '../db/pool.js';
import { ClaudeCliAdapter } from '../adapters/claudeAdapter.js';
import { buildLanguageDirective } from './prompts.js';
import { getProjectDynamicSettings } from './projectSettingsService.js';
import { getSystemSettings } from './systemSettingsService.js';

export interface GuideAttachment {
  name: string;
  filename: string;
  mimeType: string;
  size: number;
  isImage: boolean;
}

export interface GuideMessage {
  role: 'assistant' | 'user';
  content: string;
  action?: 'start' | 'next_step' | 'question' | 'summarize' | 'execute_step' | 'chat';
  attachments?: GuideAttachment[];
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

export interface IncomingAttachmentInput {
  name: string;
  mimeType: string;
  dataBase64: string;
}

const claudeAdapter = new ClaudeCliAdapter();
const WRITE_ALLOWED_TOOLS = ['Read', 'Glob', 'Grep', 'Edit', 'Write', 'Bash'];
const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024; // 15 MB per file

function getUploadsDir(approvalId: string): string {
  const safeApproval = approvalId.replace(/[^a-zA-Z0-9_-]/g, '');
  const baseDir = path.resolve(path.dirname(config.sqlitePath), 'guide-uploads', safeApproval);
  if (!fs.existsSync(baseDir)) {
    fs.mkdirSync(baseDir, { recursive: true, mode: 0o700 });
  }
  return baseDir;
}

export function resolveGuideAttachmentPath(approvalId: string, filename: string): string | null {
  const safeName = path.basename(filename);
  if (!safeName || safeName !== filename || safeName.includes('..')) return null;
  const full = path.join(getUploadsDir(approvalId), safeName);
  return fs.existsSync(full) ? full : null;
}

function saveIncomingAttachments(
  approvalId: string,
  incoming?: IncomingAttachmentInput[],
): Array<GuideAttachment & { diskPath: string }> {
  if (!Array.isArray(incoming) || incoming.length === 0) return [];
  const dir = getUploadsDir(approvalId);
  const saved: Array<GuideAttachment & { diskPath: string }> = [];

  for (const item of incoming.slice(0, 6)) {
    if (!item || typeof item.dataBase64 !== 'string' || !item.dataBase64.trim()) continue;
    const rawB64 = item.dataBase64.includes(',')
      ? item.dataBase64.slice(item.dataBase64.indexOf(',') + 1)
      : item.dataBase64;
    const buf = Buffer.from(rawB64, 'base64');
    if (buf.length === 0 || buf.length > MAX_ATTACHMENT_BYTES) {
      throw new Error(`Attachment "${item.name}" exceeds 15 MB limit or is empty.`);
    }
    const origName = path.basename(item.name || 'file').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
    const filename = `${crypto.randomUUID().slice(0, 8)}-${origName || 'upload'}`;
    const diskPath = path.join(dir, filename);
    fs.writeFileSync(diskPath, buf, { mode: 0o600 });
    const mimeType = String(item.mimeType || 'application/octet-stream');
    saved.push({
      name: item.name || origName,
      filename,
      mimeType,
      size: buf.length,
      isImage: mimeType.startsWith('image/'),
      diskPath,
    });
  }
  return saved;
}

export async function getHumanGuideSession(
  approvalId: string,
): Promise<HumanGuideSessionRow | null> {
  const res = await query<HumanGuideSessionRow>(
    `SELECT * FROM human_guide_sessions WHERE approval_id = $1`,
    [approvalId],
  );
  return res.rows[0] ?? null;
}

export async function getApprovalContextForGuide(approvalId: string) {
  const aprRes = await query<{
    id: string;
    project_id: string;
    task_id: string | null;
    title: string;
    description: string;
    status: string;
    gate_type: string;
    human_response: string | null;
    payload: Record<string, unknown> | null;
    repo_path: string;
    project_name: string;
    claude_docs_model: string | null;
    task_key: string | null;
    task_title: string | null;
    human_checklist: string[] | null;
  }>(
    `SELECT a.id, a.project_id, a.task_id, a.title, a.description, a.status, a.gate_type,
            a.human_response, a.payload,
            p.repo_path, p.name AS project_name, p.claude_docs_model,
            t.task_key, t.title AS task_title, t.human_checklist
     FROM human_approvals a
     JOIN projects p ON p.id = a.project_id
     LEFT JOIN tasks t ON t.id = a.task_id
     WHERE a.id = $1`,
    [approvalId],
  );
  const ctx = aprRes.rows[0];
  if (!ctx) return null;
  const checklist =
    Array.isArray(ctx.human_checklist) && ctx.human_checklist.length > 0
      ? ctx.human_checklist
      : Array.isArray(ctx.payload?.checklist)
        ? (ctx.payload.checklist as string[])
        : [];
  return { ...ctx, checklist };
}

async function buildDynamicSettingsStatusBlock(projectId: string): Promise<string> {
  try {
    const dyn = await getProjectDynamicSettings(projectId);
    if (dyn.schema.length === 0) return '';
    const lines: string[] = [
      '',
      '=== LIVE BEETHOVEN PROJECT SETTINGS & VAULT FIELDS (STATUS ONLY — RAW SECRETS ARE NEVER EXPOSED) ===',
      'Current state of the user\'s Dynamic Project Settings form in Beethoven → Project Settings:',
    ];
    let currentGroup = '';
    for (const f of dyn.schema) {
      if (f.group !== currentGroup) {
        currentGroup = f.group;
        lines.push(`[${currentGroup}]`);
      }
      const v = dyn.values[f.key];
      const statusStr = v?.configured
        ? v.isSecret
          ? '✅ Configured (Vault)'
          : `✅ Configured (${v.value})`
        : '⬜ Empty';
      lines.push(
        `- ${f.label} (key: \`${f.key}\`, type: ${f.type}${f.required ? ', required' : ''}) — ${statusStr}${f.description ? ` | ${f.description}` : ''}`,
      );
    }
    return lines.join('\n');
  } catch {
    return '';
  }
}

async function buildInitialTaskContextBlock(
  ctx: NonNullable<Awaited<ReturnType<typeof getApprovalContextForGuide>>>,
  langRule: string,
): Promise<string> {
  const dynamicSettingsBlock = await buildDynamicSettingsStatusBlock(ctx.project_id);

  return [
    `You are an interactive AI Assistant (like Claude Desktop) helping the user complete a Human Action Task for project "${ctx.project_name}".`,
    langRule,
    '',
    `TASK: ${ctx.task_key ? `[${ctx.task_key}] ` : ''}${ctx.task_title || ctx.title}`,
    `DESCRIPTION:\n${ctx.description}`,
    ...(ctx.checklist.length > 0
      ? ['', 'CHECKLIST:', ...ctx.checklist.map((c, i) => `${i + 1}. ${c}`)]
      : []),
    dynamicSettingsBlock,
    '',
    'ASSISTANT RULES:',
    '- You have FULL read/write/shell access to the project repository (Read, Edit, Write, Bash). Whenever the user asks you to edit docs, update configs, run checks, or commit changes, DO IT directly — never say you are read-only.',
    '- When the user attaches images/screenshots or files, inspect them directly using your Read tool on the provided file paths.',
    '- When guiding the user to fill Project Settings / Vault fields, refer directly to the exact group & field names listed above (and remind them to use the "Generate SSH Keypair" button for ssh_key fields rather than pasting private keys into chat).',
    '- Be concise, practical, and conversational. Help the user work through the checklist smoothly at their own pace.',
    '- Never commit raw secrets, passwords, or private keys to git.',
  ]
    .filter(Boolean)
    .join('\n');
}

export async function startHumanGuideSession(
  approvalId: string,
): Promise<HumanGuideSessionRow> {
  const existing = await getHumanGuideSession(approvalId);
  if (existing && existing.messages.length > 0) {
    return existing;
  }

  const ctx = await getApprovalContextForGuide(approvalId);
  if (!ctx) throw new Error('Approval not found');

  const sysSettings = await getSystemSettings();
  const langRule = buildLanguageDirective(sysSettings.responseLanguage);

  const sessionId = crypto.randomUUID();
  const prompt = [
    await buildInitialTaskContextBlock(ctx, langRule),
    '',
    'Greet the user briefly, summarize what we need to accomplish, and suggest the first concrete step so we can start right away.',
  ].join('\n');

  const result = await claudeAdapter.run({
    workingDir: ctx.repo_path,
    prompt,
    sessionId,
    model: ctx.claude_docs_model || 'sonnet',
    effort: 'low',
    readOnly: false,
    allowedTools: WRITE_ALLOWED_TOOLS,
    timeoutMs: 240_000,
  });

  if (result.status !== 'succeeded') {
    throw new Error(result.errorMessage || `AI Assistant failed (${result.status})`);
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

export async function sendHumanGuideChatMessage(
  approvalId: string,
  params: {
    message?: string;
    attachments?: IncomingAttachmentInput[];
  },
): Promise<HumanGuideSessionRow> {
  const ctx = await getApprovalContextForGuide(approvalId);
  if (!ctx) throw new Error('Approval not found');

  const userText = (params.message || '').trim();
  const savedAttachments = saveIncomingAttachments(approvalId, params.attachments);
  if (!userText && savedAttachments.length === 0) {
    throw new Error('Message or attachment is required');
  }

  const existing = await getHumanGuideSession(approvalId);
  const sysSettings = await getSystemSettings();
  const langRule = buildLanguageDirective(sysSettings.responseLanguage);

  const attachmentPromptLines =
    savedAttachments.length > 0
      ? [
          '',
          'ATTACHED FILES / IMAGES FROM USER (use your Read tool on these exact paths to view images/screenshots or read file contents):',
          ...savedAttachments.map(
            (a) => `- ${a.name} (${a.mimeType}): ${a.diskPath}`,
          ),
        ]
      : [];

  const isFirstTurn = !existing || !existing.claude_session_id;
  const newSessionId = isFirstTurn ? crypto.randomUUID() : undefined;

  const prompt = isFirstTurn
    ? [
        await buildInitialTaskContextBlock(ctx, langRule),
        '',
        'USER MESSAGE:',
        userText || '(See attached files/images)',
        ...attachmentPromptLines,
      ].join('\n')
    : [
        langRule,
        await buildDynamicSettingsStatusBlock(ctx.project_id),
        '',
        userText || '(See attached files/images)',
        ...attachmentPromptLines,
      ]
        .filter(Boolean)
        .join('\n');

  const result = await claudeAdapter.run({
    workingDir: ctx.repo_path,
    prompt,
    sessionId: newSessionId,
    resumeSessionId: isFirstTurn ? undefined : existing!.claude_session_id || undefined,
    model: ctx.claude_docs_model || 'sonnet',
    effort: 'medium',
    readOnly: false,
    allowedTools: WRITE_ALLOWED_TOOLS,
    timeoutMs: 300_000,
  });

  if (result.status !== 'succeeded') {
    throw new Error(result.errorMessage || `AI Assistant failed (${result.status})`);
  }

  const replyText = result.textOutput.trim();
  const publicAttachments: GuideAttachment[] = savedAttachments.map(
    ({ diskPath: _omit, ...pub }) => pub,
  );

  const prevMessages = Array.isArray(existing?.messages) ? existing!.messages : [];
  const nextMessages: GuideMessage[] = [
    ...prevMessages,
    {
      role: 'user',
      content: userText,
      action: 'chat',
      attachments: publicAttachments.length > 0 ? publicAttachments : undefined,
      createdAt: new Date().toISOString(),
    },
    {
      role: 'assistant',
      content: replyText,
      action: 'chat',
      createdAt: new Date().toISOString(),
    },
  ];

  const resolvedSessionId = result.sessionId || existing?.claude_session_id || newSessionId || null;

  const saved = await query<HumanGuideSessionRow>(
    `INSERT INTO human_guide_sessions (approval_id, project_id, task_id, claude_session_id, messages, status)
     VALUES ($1, $2, $3, $4, $5::jsonb, 'active')
     ON CONFLICT (approval_id) DO UPDATE SET
       claude_session_id = COALESCE(excluded.claude_session_id, human_guide_sessions.claude_session_id),
       messages = excluded.messages,
       updated_at = NOW()
     RETURNING *`,
    [
      approvalId,
      ctx.project_id,
      ctx.task_id,
      resolvedSessionId,
      JSON.stringify(nextMessages),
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
  if (params.action === 'summarize') {
    const session = await sendHumanGuideChatMessage(approvalId, {
      message:
        'Produce a concise 3-8 line Completion Output summarizing everything completed and any non-secret outputs/confirmations (domains, IPs, URLs, decisions, verified statuses) that downstream AI agents need to know. Never include raw passwords or private keys. Output ONLY the clean summary text.',
    });
    const lastAssistant = [...session.messages].reverse().find((m) => m.role === 'assistant');
    if (lastAssistant) {
      await query(
        `UPDATE human_guide_sessions SET final_summary = $1, updated_at = NOW() WHERE approval_id = $2`,
        [lastAssistant.content, approvalId],
      );
      return { ...session, final_summary: lastAssistant.content };
    }
    return session;
  }
  return sendHumanGuideChatMessage(approvalId, {
    message: params.message || 'Done with this step — let us continue to the next step.',
  });
}

export async function executeCurrentGuideStep(
  approvalId: string,
  extraInstruction?: string,
): Promise<{ session: HumanGuideSessionRow; executionSummary: string }> {
  const session = await sendHumanGuideChatMessage(approvalId, {
    message:
      extraInstruction?.trim() ||
      'Please execute the latest step directly in the repository now and report what you changed.',
  });
  const lastAssistant = [...session.messages].reverse().find((m) => m.role === 'assistant');
  return { session, executionSummary: lastAssistant?.content || '' };
}
