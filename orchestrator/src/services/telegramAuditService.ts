import crypto from 'node:crypto';
import { query } from '../db/pool.js';

export interface TelegramAuditEntry {
  id: string;
  project_id: string | null;
  project_name?: string | null;
  actor_chat_id: string;
  actor_name: string;
  actor_role: string;
  action_type: string;
  target_id: string | null;
  decision: string | null;
  content: string;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface CouncilNoteRow {
  id: string;
  council_id: string;
  project_id: string;
  author_chat_id: string;
  author_name: string;
  author_role: string;
  note_text: string;
  created_at: string;
}

export async function recordTelegramAudit(input: {
  projectId?: string | null;
  actorChatId: string;
  actorName: string;
  actorRole: string;
  actionType: string;
  targetId?: string | null;
  decision?: 'approved' | 'rejected' | 'requested' | 'note' | 'executed' | null;
  content?: string;
  metadata?: Record<string, unknown>;
}): Promise<string> {
  const id = crypto.randomUUID();
  await query(
    `INSERT INTO telegram_audit_log
       (id, project_id, actor_chat_id, actor_name, actor_role, action_type, target_id, decision, content, metadata)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      id,
      input.projectId ?? null,
      input.actorChatId,
      input.actorName,
      input.actorRole,
      input.actionType,
      input.targetId ?? null,
      input.decision ?? null,
      input.content ?? '',
      JSON.stringify(input.metadata ?? {}),
    ],
  );
  return id;
}

export async function listTelegramAudit(options?: {
  projectId?: string;
  limit?: number;
}): Promise<TelegramAuditEntry[]> {
  const limit = Math.max(1, Math.min(200, options?.limit ?? 100));
  const res = options?.projectId
    ? await query<any>(
        `SELECT l.*, p.name AS project_name
         FROM telegram_audit_log l
         LEFT JOIN projects p ON p.id = l.project_id
         WHERE l.project_id = $1
         ORDER BY l.created_at DESC
         LIMIT $2`,
        [options.projectId, limit],
      )
    : await query<any>(
        `SELECT l.*, p.name AS project_name
         FROM telegram_audit_log l
         LEFT JOIN projects p ON p.id = l.project_id
         ORDER BY l.created_at DESC
         LIMIT $1`,
        [limit],
      );

  return res.rows.map((r) => ({
    ...r,
    metadata:
      typeof r.metadata === 'string'
        ? (() => {
            try {
              return JSON.parse(r.metadata);
            } catch {
              return {};
            }
          })()
        : (r.metadata ?? {}),
  }));
}

export async function addCouncilNote(input: {
  councilId: string;
  projectId: string;
  authorChatId: string;
  authorName: string;
  authorRole: string;
  noteText: string;
}): Promise<CouncilNoteRow> {
  const id = crypto.randomUUID();
  await query(
    `INSERT INTO council_notes (id, council_id, project_id, author_chat_id, author_name, author_role, note_text)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      id,
      input.councilId,
      input.projectId,
      input.authorChatId,
      input.authorName,
      input.authorRole,
      input.noteText,
    ],
  );
  await recordTelegramAudit({
    projectId: input.projectId,
    actorChatId: input.authorChatId,
    actorName: input.authorName,
    actorRole: input.authorRole,
    actionType: 'council_note',
    targetId: input.councilId,
    decision: 'note',
    content: input.noteText,
  });
  const res = await query<CouncilNoteRow>(`SELECT * FROM council_notes WHERE id = $1`, [id]);
  return res.rows[0];
}

export async function listCouncilNotes(councilId: string): Promise<CouncilNoteRow[]> {
  const res = await query<CouncilNoteRow>(
    `SELECT * FROM council_notes WHERE council_id = $1 ORDER BY created_at ASC`,
    [councilId],
  );
  return res.rows;
}
