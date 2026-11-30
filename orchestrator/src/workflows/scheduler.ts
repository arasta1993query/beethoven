export interface SchedulableTask {
  id: string;
  taskKey: string;
  status: string;
  dependencies: string[];
  parallelizable: boolean;
  priority: number;
  allowedFiles: string[];
  createdAt: string;
}

const ACTIVE_STATUSES = new Set([
  'IMPLEMENTING',
  'VERIFYING',
  'REVIEWING',
  'FIXING',
  'UPDATING_DOCUMENTATION',
  'COMMITTING',
  'PUSHING',
]);

const DONE_STATUSES = new Set(['COMPLETED', 'SKIPPED']);

export function normalizePathRule(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\*+$/, '').replace(/\/+$/, '');
}

export function fileScopesOverlap(a: string[], b: string[]): boolean {
  if (a.length === 0 || b.length === 0) {
    return false;
  }
  for (const rawA of a) {
    const normA = normalizePathRule(rawA);
    if (!normA) continue;
    for (const rawB of b) {
      const normB = normalizePathRule(rawB);
      if (!normB) continue;
      if (
        normA === normB ||
        normA.startsWith(normB + '/') ||
        normB.startsWith(normA + '/')
      ) {
        return true;
      }
    }
  }
  return false;
}

export function selectEligibleTasks(
  allTasks: SchedulableTask[],
  maxConcurrentWorkers: number,
): SchedulableTask[] {
  const byKey = new Map(allTasks.map((t) => [t.taskKey, t]));
  const activeTasks = allTasks.filter((t) => ACTIVE_STATUSES.has(t.status));

  const availableSlots = Math.max(0, maxConcurrentWorkers - activeTasks.length);
  if (availableSlots === 0) return [];

  // If any active task is non-parallelizable, wait for it to finish
  if (activeTasks.some((t) => !t.parallelizable)) {
    return [];
  }

  const readyTasks = allTasks
    .filter((t) => t.status === 'TASK_READY')
    .filter((t) =>
      t.dependencies.every((depKey) => {
        const dep = byKey.get(depKey);
        return dep !== undefined && DONE_STATUSES.has(dep.status);
      }),
    )
    .sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      return a.createdAt.localeCompare(b.createdAt);
    });

  const selected: SchedulableTask[] = [];
  const runningScopes = [...activeTasks];

  for (const candidate of readyTasks) {
    if (selected.length >= availableSlots) break;

    if (!candidate.parallelizable && runningScopes.length > 0) {
      continue;
    }

    const conflictsWithRunning = runningScopes.some((other) =>
      fileScopesOverlap(candidate.allowedFiles, other.allowedFiles),
    );
    if (conflictsWithRunning) {
      continue;
    }

    selected.push(candidate);
    runningScopes.push(candidate);

    if (!candidate.parallelizable) {
      break;
    }
  }

  return selected;
}

export function detectDependencyCycle(
  tasks: Array<{ taskId: string; dependencies: string[] }>,
): string[] | null {
  const adj = new Map<string, string[]>();
  for (const t of tasks) {
    adj.set(t.taskId, t.dependencies);
  }
  const visited = new Set<string>();
  const stack = new Set<string>();

  function dfs(node: string, trail: string[]): string[] | null {
    visited.add(node);
    stack.add(node);
    for (const dep of adj.get(node) ?? []) {
      if (!adj.has(dep)) continue;
      if (stack.has(dep)) {
        return [...trail, dep];
      }
      if (!visited.has(dep)) {
        const cyc = dfs(dep, [...trail, dep]);
        if (cyc) return cyc;
      }
    }
    stack.delete(node);
    return null;
  }

  for (const t of tasks) {
    if (!visited.has(t.taskId)) {
      const cyc = dfs(t.taskId, [t.taskId]);
      if (cyc) return cyc;
    }
  }
  return null;
}
