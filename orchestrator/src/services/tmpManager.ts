import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const BEETHOVEN_TMP_DIR = path.resolve(__dirname, '../../../data/tmp');

export function ensureBeethovenTmpDirSync(): string {
  try {
    fs.mkdirSync(BEETHOVEN_TMP_DIR, { recursive: true });
  } catch {
    // ignore
  }
  return BEETHOVEN_TMP_DIR;
}

function sanitizeKey(taskKey: string): string {
  return taskKey.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').slice(0, 64) || 'task';
}

/**
 * Returns (and creates) an isolated NVMe temp directory dedicated to a single task.
 */
export function getTaskTmpDirSync(taskKey: string): string {
  const dir = path.join(ensureBeethovenTmpDirSync(), sanitizeKey(taskKey));
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    // ignore
  }
  return dir;
}

/**
 * Immediately removes a task's dedicated temp directory when the task finishes.
 */
export async function cleanupTaskTmpDir(taskKey: string): Promise<void> {
  const dir = path.join(BEETHOVEN_TMP_DIR, sanitizeKey(taskKey));
  await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
}

/**
 * Terminates any orphaned child processes (e.g. dartvm, flutter_tester, frontend_server_aot,
 * gradle, dotnet) that still reference the finished task's isolated worktree path.
 */
export async function cleanupOrphanWorktreeProcesses(worktreePath: string | null | undefined): Promise<number> {
  if (!worktreePath || process.platform !== 'linux') return 0;
  const normWorktree = path.resolve(worktreePath);
  if (!normWorktree.includes(`${path.sep}worktrees${path.sep}`)) return 0;

  let entries: string[];
  try {
    entries = await fsp.readdir('/proc');
  } catch {
    return 0;
  }

  const selfPid = process.pid;
  const parentPid = process.ppid;
  const killedPids: number[] = [];

  for (const name of entries) {
    if (!/^\d+$/.test(name)) continue;
    const pid = Number(name);
    if (pid === selfPid || pid === parentPid || pid <= 1) continue;

    try {
      let matches = false;
      const cmdline = await fsp.readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '');
      if (cmdline && cmdline.includes(normWorktree)) {
        matches = true;
      } else {
        const cwd = await fsp.readlink(`/proc/${pid}/cwd`).catch(() => '');
        if (cwd && (cwd === normWorktree || cwd.startsWith(normWorktree + path.sep))) {
          matches = true;
        }
      }
      if (!matches) continue;

      process.kill(pid, 'SIGTERM');
      killedPids.push(pid);
    } catch {
      // Process exited or owned by another user — ignore
    }
  }

  if (killedPids.length > 0) {
    setTimeout(() => {
      for (const pid of killedPids) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          // already exited
        }
      }
    }, 2_000).unref();
  }

  return killedPids.length;
}

/**
 * Cleans up stale temporary build/compiler directories older than `maxAgeMs`
 * from both Beethoven's NVMe `data/tmp` and `/tmp` (`flutter_tools.*`, `beethoven-codex-*`)
 * so `/tmp` tmpfs never fills up with `Disk quota exceeded` (errno 122).
 */
export async function cleanupStaleTempDirs(maxAgeMs = 20 * 60_000): Promise<void> {
  const cutoff = Date.now() - maxAgeMs;

  const pruneDir = async (root: string, predicate: (name: string) => boolean) => {
    let entries: string[];
    try {
      entries = await fsp.readdir(root);
    } catch {
      return;
    }
    for (const name of entries) {
      if (!predicate(name)) continue;
      const full = path.join(root, name);
      try {
        const st = await fsp.stat(full);
        if (st.mtimeMs < cutoff) {
          await fsp.rm(full, { recursive: true, force: true });
        }
      } catch {
        // ignore races
      }
    }
  };

  await pruneDir(BEETHOVEN_TMP_DIR, () => true);
  await pruneDir('/tmp', (name) =>
    name.startsWith('flutter_tools.') || name.startsWith('beethoven-codex-'),
  );
}
