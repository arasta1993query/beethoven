import type { ChildProcess } from 'node:child_process';

interface ActiveProcess {
  executionId: string;
  taskId?: string;
  projectId: string;
  pid: number;
  child: ChildProcess;
  startedAt: number;
}

class ProcessRegistry {
  private readonly byExecution = new Map<string, ActiveProcess>();

  register(entry: ActiveProcess): void {
    this.byExecution.set(entry.executionId, entry);
  }

  unregister(executionId: string): void {
    this.byExecution.delete(executionId);
  }

  cancelByExecution(executionId: string): boolean {
    const proc = this.byExecution.get(executionId);
    if (!proc) return false;
    proc.child.kill('SIGTERM');
    setTimeout(() => {
      try {
        proc.child.kill('SIGKILL');
      } catch {
        // already exited
      }
    }, 5_000).unref();
    return true;
  }

  cancelByTask(taskId: string): number {
    let cancelled = 0;
    for (const proc of this.byExecution.values()) {
      if (proc.taskId === taskId) {
        if (this.cancelByExecution(proc.executionId)) cancelled++;
      }
    }
    return cancelled;
  }

  cancelAllForProject(projectId: string): number {
    let cancelled = 0;
    for (const proc of this.byExecution.values()) {
      if (proc.projectId === projectId) {
        if (this.cancelByExecution(proc.executionId)) cancelled++;
      }
    }
    return cancelled;
  }

  listActive(): Array<{ executionId: string; taskId?: string; projectId: string; pid: number; startedAt: number }> {
    return Array.from(this.byExecution.values()).map(({ executionId, taskId, projectId, pid, startedAt }) => ({
      executionId,
      taskId,
      projectId,
      pid,
      startedAt,
    }));
  }
}

export const processRegistry = new ProcessRegistry();
