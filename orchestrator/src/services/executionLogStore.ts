import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXECUTIONS_ROOT = path.resolve(__dirname, '../../../data/executions');

export interface ExecutionLogPayload {
  id: string;
  projectId: string;
  taskId: string | null;
  sessionId: string | null;
  agentType: 'claude' | 'codex';
  phase: string;
  status: string;
  exitCode: number | null;
  durationMs: number;
  prompt: string;
  parsedOutput?: unknown;
  rawStdout: string;
  rawStderr: string;
  errorMessage?: string | null;
  savedAt: string;
}

export async function saveExecutionLogFile(payload: ExecutionLogPayload): Promise<string> {
  const projectDir = path.join(EXECUTIONS_ROOT, payload.projectId);
  await fs.mkdir(projectDir, { recursive: true });
  const filePath = path.join(projectDir, `${payload.id}.json`);
  await fs.writeFile(filePath, JSON.stringify(payload, null, 2), 'utf8');
  return filePath;
}

export async function readExecutionLogFile(filePath: string): Promise<ExecutionLogPayload | null> {
  try {
    const resolved = path.resolve(filePath);
    if (!resolved.startsWith(EXECUTIONS_ROOT + path.sep)) {
      return null;
    }
    const raw = await fs.readFile(resolved, 'utf8');
    return JSON.parse(raw) as ExecutionLogPayload;
  } catch {
    return null;
  }
}
