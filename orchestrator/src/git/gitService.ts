import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { GitPolicy } from '../schemas/contracts.js';
import { assertAllowedRepoPath } from '../services/security.js';

const execFileAsync = promisify(execFile);

export interface GitCommandResult {
  stdout: string;
  stderr: string;
}

export interface DiffSnapshot {
  diff: string;
  changedFiles: string[];
  statusPorcelain: string;
}

export interface MergeResult {
  merged: boolean;
  conflict: boolean;
  conflictFiles: string[];
  commitHash?: string;
  alteredReviewedCode: boolean;
  error?: string;
}

class AsyncMutex {
  private chain: Promise<void> = Promise.resolve();

  async run<T>(fn: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const prev = this.chain;
    this.chain = prev.then(() => next);
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }
}

export class GitService {
  private readonly repoLocks = new Map<string, AsyncMutex>();

  private getLock(repoPath: string): AsyncMutex {
    const key = path.resolve(repoPath);
    let lock = this.repoLocks.get(key);
    if (!lock) {
      lock = new AsyncMutex();
      this.repoLocks.set(key, lock);
    }
    return lock;
  }

  async withRepoLock<T>(repoPath: string, fn: () => Promise<T>): Promise<T> {
    return this.getLock(repoPath).run(fn);
  }

  async git(cwd: string, args: string[], timeoutMs = 60_000): Promise<GitCommandResult> {
    const { stdout, stderr } = await execFileAsync('git', args, {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 15 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
    return { stdout: stdout.trimEnd(), stderr: stderr.trimEnd() };
  }

  async isGitRepo(repoPath: string): Promise<boolean> {
    try {
      await this.git(repoPath, ['rev-parse', '--is-inside-work-tree']);
      return true;
    } catch {
      return false;
    }
  }

  async initializeRepo(repoPath: string, defaultBranch = 'main'): Promise<void> {
    const safePath = assertAllowedRepoPath(repoPath);
    await fs.mkdir(safePath, { recursive: true });
    if (!(await this.isGitRepo(safePath))) {
      await this.git(safePath, ['init', '-b', defaultBranch]);
      const readmePath = path.join(safePath, 'README.md');
      try {
        await fs.access(readmePath);
      } catch {
        await fs.writeFile(readmePath, `# ${path.basename(safePath)}\n`, 'utf8');
      }
      await this.git(safePath, ['add', '.']);
      await this.git(safePath, ['commit', '-m', 'chore: initial repository commit']);
    }
  }

  async isWorkingTreeDirty(repoPath: string): Promise<boolean> {
    const { stdout } = await this.git(repoPath, ['status', '--porcelain']);
    return stdout.trim().length > 0;
  }

  async getCurrentBranch(repoPath: string): Promise<string> {
    const { stdout } = await this.git(repoPath, ['rev-parse', '--abbrev-ref', 'HEAD']);
    return stdout.trim();
  }

  async getHeadCommit(repoPath: string): Promise<string> {
    const { stdout } = await this.git(repoPath, ['rev-parse', 'HEAD']);
    return stdout.trim();
  }

  async ensureDevBranch(repoPath: string, devBranch: string): Promise<void> {
    const safePath = assertAllowedRepoPath(repoPath);
    await this.withRepoLock(safePath, async () => {
      if (await this.isWorkingTreeDirty(safePath)) {
        throw new Error(
          `Repository "${safePath}" has uncommitted user changes. Commit or stash them before running Beethoven.`,
        );
      }
      try {
        await this.git(safePath, ['rev-parse', '--verify', `refs/heads/${devBranch}`]);
      } catch {
        await this.git(safePath, ['branch', devBranch]);
      }
    });
  }

  async createTaskWorktree(params: {
    repoPath: string;
    worktreeRoot: string;
    taskKey: string;
    devBranch: string;
    branchPrefix: string;
  }): Promise<{ worktreePath: string; branchName: string }> {
    const safeRepo = assertAllowedRepoPath(params.repoPath);
    const safeTaskSlug = params.taskKey.toLowerCase().replace(/[^a-z0-9_-]/g, '-');
    const branchName = `${params.branchPrefix}${safeTaskSlug}`;
    const worktreePath = path.resolve(params.worktreeRoot, safeTaskSlug);

    return this.withRepoLock(safeRepo, async () => {
      await fs.mkdir(params.worktreeRoot, { recursive: true });
      await this.git(safeRepo, ['worktree', 'prune']);

      // If worktree already exists (e.g., resuming after restart), reuse it safely
      try {
        await fs.access(path.join(worktreePath, '.git'));
        return { worktreePath, branchName };
      } catch {
        // does not exist yet
      }

      // Check if branch already exists
      let branchExists = false;
      try {
        await this.git(safeRepo, ['rev-parse', '--verify', `refs/heads/${branchName}`]);
        branchExists = true;
      } catch {
        branchExists = false;
      }

      if (branchExists) {
        await this.git(safeRepo, ['worktree', 'add', worktreePath, branchName]);
      } else {
        await this.git(safeRepo, [
          'worktree',
          'add',
          '-b',
          branchName,
          worktreePath,
          params.devBranch,
        ]);
      }
      return { worktreePath, branchName };
    });
  }

  async removeTaskWorktree(repoPath: string, worktreePath: string): Promise<void> {
    const safeRepo = assertAllowedRepoPath(repoPath);
    await this.withRepoLock(safeRepo, async () => {
      try {
        await this.git(safeRepo, ['worktree', 'remove', '--force', worktreePath]);
      } catch {
        await fs.rm(worktreePath, { recursive: true, force: true }).catch(() => {});
        await this.git(safeRepo, ['worktree', 'prune']).catch(() => {});
      }
    });
  }

  async deleteLocalBranch(repoPath: string, branchName: string): Promise<void> {
    const safeRepo = assertAllowedRepoPath(repoPath);
    await this.withRepoLock(safeRepo, async () => {
      // Safe delete (-d): only removes branches already merged into HEAD/dev_branch
      await this.git(safeRepo, ['branch', '-d', branchName]).catch(() => {});
    });
  }

  /**
   * Starts merging `devBranch` into a task worktree so Codex can resolve code merge conflicts
   * in-place without touching the main repository's `devBranch`.
   */
  async startMergeDevIntoWorktree(
    worktreePath: string,
    devBranch: string,
  ): Promise<{ conflicted: boolean; conflictFiles: string[]; error?: string }> {
    try {
      await this.git(worktreePath, ['merge', '--no-edit', devBranch]);
      return { conflicted: false, conflictFiles: [] };
    } catch (err) {
      const { stdout } = await this.git(worktreePath, ['diff', '--name-only', '--diff-filter=U']).catch(
        () => ({ stdout: '' }),
      );
      const conflictFiles = stdout
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);
      if (conflictFiles.length > 0) {
        return { conflicted: true, conflictFiles };
      }
      return {
        conflicted: false,
        conflictFiles: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async abortMergeIfInProgress(worktreePath: string): Promise<void> {
    await this.git(worktreePath, ['merge', '--abort']).catch(() => {});
  }

  async listWorktrees(repoPath: string): Promise<Array<{ path: string; branch?: string; head?: string }>> {
    const safeRepo = assertAllowedRepoPath(repoPath);
    const { stdout } = await this.git(safeRepo, ['worktree', 'list', '--porcelain']);
    const entries: Array<{ path: string; branch?: string; head?: string }> = [];
    let current: { path: string; branch?: string; head?: string } | null = null;
    for (const line of stdout.split('\n')) {
      if (line.startsWith('worktree ')) {
        if (current) entries.push(current);
        current = { path: line.slice('worktree '.length).trim() };
      } else if (line.startsWith('HEAD ') && current) {
        current.head = line.slice('HEAD '.length).trim();
      } else if (line.startsWith('branch ') && current) {
        current.branch = line.slice('branch '.length).replace('refs/heads/', '').trim();
      }
    }
    if (current) entries.push(current);
    return entries;
  }

  async collectDiffSnapshot(worktreePath: string, baseBranch: string): Promise<DiffSnapshot> {
    const { stdout: statusPorcelain } = await this.git(worktreePath, ['status', '--porcelain']);

    // Stage intent-to-add for untracked files? Better: compute tracked diff + include untracked file contents without mutating index.
    let diff = '';
    try {
      const res = await this.git(worktreePath, ['diff', baseBranch]);
      diff = res.stdout;
    } catch {
      const res = await this.git(worktreePath, ['diff', 'HEAD']);
      diff = res.stdout;
    }

    const changedSet = new Set<string>();
    try {
      const namesRes = await this.git(worktreePath, ['diff', '--name-only', baseBranch]);
      for (const f of namesRes.stdout.split('\n').filter(Boolean)) {
        changedSet.add(f.trim());
      }
    } catch {
      // ignore
    }

    // Collect untracked files
    const { stdout: untrackedOut } = await this.git(worktreePath, [
      'ls-files',
      '--others',
      '--exclude-standard',
    ]);
    const untrackedFiles = untrackedOut.split('\n').filter(Boolean);
    for (const relFile of untrackedFiles) {
      changedSet.add(relFile);
      try {
        const content = await fs.readFile(path.join(worktreePath, relFile), 'utf8');
        const preview = content.slice(0, 8_000);
        diff += `\n--- /dev/null\n+++ b/${relFile}\n@@ -0,0 +1,${preview.split('\n').length} @@\n${preview
          .split('\n')
          .map((l) => `+${l}`)
          .join('\n')}\n`;
      } catch {
        diff += `\n--- /dev/null\n+++ b/${relFile}\n(binary or unreadable file)\n`;
      }
    }

    return {
      diff: diff.slice(0, 120_000),
      changedFiles: Array.from(changedSet).sort(),
      statusPorcelain,
    };
  }

  async commitWorktreeChanges(worktreePath: string, message: string): Promise<string | null> {
    const dirty = await this.isWorkingTreeDirty(worktreePath);
    if (!dirty) {
      return this.getHeadCommit(worktreePath);
    }
    await this.git(worktreePath, ['add', '-A']);
    await this.git(worktreePath, ['commit', '-m', message]);
    return this.getHeadCommit(worktreePath);
  }

  async integrateTaskBranch(params: {
    repoPath: string;
    devBranch: string;
    taskBranch: string;
    mergeStrategy: GitPolicy['mergeStrategy'];
    commitMessage: string;
  }): Promise<MergeResult> {
    const safeRepo = assertAllowedRepoPath(params.repoPath);
    return this.withRepoLock(safeRepo, async () => {
      if (await this.isWorkingTreeDirty(safeRepo)) {
        return {
          merged: false,
          conflict: false,
          conflictFiles: [],
          alteredReviewedCode: false,
          error: `Main repository working tree at "${safeRepo}" is dirty. Refusing to discard uncommitted user changes.`,
        };
      }

      const prevBranch = await this.getCurrentBranch(safeRepo);
      const devHeadBefore = (
        await this.git(safeRepo, ['rev-parse', `refs/heads/${params.devBranch}`])
      ).stdout.trim();
      const taskBase = (
        await this.git(safeRepo, ['merge-base', params.devBranch, params.taskBranch])
      ).stdout.trim();

      const devMovedSinceBranch = devHeadBefore !== taskBase;

      await this.git(safeRepo, ['checkout', params.devBranch]);
      try {
        if (params.mergeStrategy === 'ff-only') {
          await this.git(safeRepo, ['merge', '--ff-only', params.taskBranch]);
        } else if (params.mergeStrategy === 'squash') {
          await this.git(safeRepo, ['merge', '--squash', params.taskBranch]);
          await this.git(safeRepo, ['commit', '-m', params.commitMessage]);
        } else {
          await this.git(safeRepo, ['merge', '--no-ff', '-m', params.commitMessage, params.taskBranch]);
        }
        const commitHash = await this.getHeadCommit(safeRepo);
        return {
          merged: true,
          conflict: false,
          conflictFiles: [],
          commitHash,
          alteredReviewedCode: devMovedSinceBranch,
        };
      } catch (err) {
        // Detect conflicts
        let conflictFiles: string[] = [];
        try {
          const { stdout } = await this.git(safeRepo, ['diff', '--name-only', '--diff-filter=U']);
          conflictFiles = stdout.split('\n').filter(Boolean);
        } catch {
          // ignore
        }
        await this.git(safeRepo, ['merge', '--abort']).catch(() => {});

        // If conflicts are strictly in documentation/markdown files (common with parallel worktrees),
        // auto-resolve using `-X ours` so code merges cleanly and post-merge docs update reconciles them.
        const isDocsOnlyConflict =
          conflictFiles.length > 0 &&
          conflictFiles.every((f) => f.startsWith('docs/') || f.toLowerCase().endsWith('.md'));

        if (isDocsOnlyConflict) {
          try {
            if (params.mergeStrategy === 'squash') {
              await this.git(safeRepo, ['merge', '--squash', '-X', 'ours', params.taskBranch]);
              await this.git(safeRepo, ['commit', '-m', params.commitMessage]);
            } else {
              await this.git(safeRepo, [
                'merge',
                '--no-ff',
                '-X',
                'ours',
                '-m',
                params.commitMessage,
                params.taskBranch,
              ]);
            }
            const commitHash = await this.getHeadCommit(safeRepo);
            return {
              merged: true,
              conflict: false,
              conflictFiles: [],
              commitHash,
              alteredReviewedCode: devMovedSinceBranch,
            };
          } catch (retryErr) {
            await this.git(safeRepo, ['merge', '--abort']).catch(() => {});
            if (prevBranch && prevBranch !== params.devBranch) {
              await this.git(safeRepo, ['checkout', prevBranch]).catch(() => {});
            }
            return {
              merged: false,
              conflict: true,
              conflictFiles,
              alteredReviewedCode: false,
              error: retryErr instanceof Error ? retryErr.message : String(retryErr),
            };
          }
        }

        if (prevBranch && prevBranch !== params.devBranch) {
          await this.git(safeRepo, ['checkout', prevBranch]).catch(() => {});
        }
        return {
          merged: false,
          conflict: conflictFiles.length > 0,
          conflictFiles,
          alteredReviewedCode: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    });
  }

  async pushBranch(params: {
    repoPath: string;
    branch: string;
    gitPolicy: GitPolicy;
    remote?: string;
  }): Promise<{ pushed: boolean; skipped?: boolean; reason?: string }> {
    const safeRepo = assertAllowedRepoPath(params.repoPath);
    const remote = params.remote || 'origin';

    if (
      (params.branch === 'main' || params.branch === 'master') &&
      !params.gitPolicy.allowMainPush
    ) {
      throw new Error(
        `Safety policy blocks pushing directly to "${params.branch}" without explicit allowMainPush authorization.`,
      );
    }

    return this.withRepoLock(safeRepo, async () => {
      // Check if remote exists
      const { stdout: remotes } = await this.git(safeRepo, ['remote']);
      if (!remotes.split('\n').map((r) => r.trim()).includes(remote)) {
        return {
          pushed: false,
          skipped: true,
          reason: `Git remote "${remote}" is not configured; push skipped.`,
        };
      }

      // Verify remote branch state before pushing (never force-push)
      await this.git(safeRepo, ['fetch', remote, params.branch]).catch(() => {});
      await this.git(safeRepo, ['push', '-u', remote, params.branch]);
      return { pushed: true };
    });
  }
}

export const gitService = new GitService();
