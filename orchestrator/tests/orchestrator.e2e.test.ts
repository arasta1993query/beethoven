import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Always isolate E2E tests into a throwaway SQLite DB so `npm test` NEVER touches live data/beethoven.db!
const testDbPath = path.join(os.tmpdir(), `beethoven-e2e-${process.pid}-${Date.now()}.db`);
process.env.SQLITE_DB_PATH = testDbPath;

import type { AgentExecutionResult, AgentRunOptions, IClaudeAdapter, ICodexAdapter } from '../src/adapters/types.js';
import { createApp } from '../src/app.js';
import { config } from '../src/config/env.js';
import { runMigrations } from '../src/db/migrate.js';
import { pool, query } from '../src/db/pool.js';
import { OrchestratorEngine } from '../src/workflows/orchestratorEngine.js';

const execFileAsync = promisify(execFile);

/**
 * Deterministic test harness for Claude and Codex adapters that operates on REAL
 * Git repositories, REAL Git worktrees, REAL verification commands (`node --test`),
 * REAL bare Git remotes, and REAL PostgreSQL persistence.
 */
class ScriptedClaudeAdapter implements IClaudeAdapter {
  public rateLimitNext = false;

  async checkAuthStatus() {
    return {
      available: true,
      authenticated: true,
      method: 'test',
      version: '2.1.330',
      binaryPath: 'claude',
    };
  }

  async run(options: AgentRunOptions): Promise<AgentExecutionResult> {
    if (this.rateLimitNext) {
      this.rateLimitNext = false;
      return {
        status: 'rate_limited',
        exitCode: 1,
        textOutput: '',
        rawStdout: '',
        rawStderr: '429 usage limit reached',
        durationMs: 10,
        errorMessage: 'Agent usage or rate limit reached',
      };
    }

    // Refinement message
    if (!options.jsonSchema) {
      return {
        status: 'succeeded',
        exitCode: 0,
        sessionId: options.resumeSessionId || options.sessionId || 'claude-refine-1',
        textOutput: 'Requirements refined: build math, string, and combined utility modules.',
        rawStdout: '{}',
        rawStderr: '',
        durationMs: 15,
      };
    }

    // Planning schema
    if ('tasks' in (options.jsonSchema.properties as Record<string, unknown>)) {
      return {
        status: 'succeeded',
        exitCode: 0,
        sessionId: options.sessionId || 'claude-plan-1',
        textOutput: 'plan generated',
        structuredOutput: {
          milestone: 'Milestone 1 — Core Utilities',
          summary: 'Implement math and string helpers in parallel, then integrate them.',
          tasks: [
            {
              taskId: 'TASK-001',
              title: 'Implement add utility',
              description: 'Create src/math.mjs exporting add(a, b) with unit tests.',
              implementationPrompt: 'Create src/math.mjs exporting add(a,b) and test/math.test.mjs',
              dependencies: [],
              parallelizable: true,
              priority: 1,
              estimatedComplexity: 'low',
              allowedFiles: ['src/math.mjs', 'test/math.test.mjs', 'docs/task-001.md'],
              acceptanceCriteria: ['add(2, 3) returns 5', 'node --test passes'],
              verificationCommands: ['node --test'],
              requiresHumanApproval: false,
            },
            {
              taskId: 'TASK-002',
              title: 'Implement shout utility',
              description: 'Create src/strings.mjs exporting shout(s) with unit tests.',
              implementationPrompt: 'Create src/strings.mjs exporting shout(s) and test/strings.test.mjs',
              dependencies: [],
              parallelizable: true,
              priority: 2,
              estimatedComplexity: 'low',
              allowedFiles: ['src/strings.mjs', 'test/strings.test.mjs', 'docs/task-002.md'],
              acceptanceCriteria: ['shout("hi") returns "HI!"', 'node --test passes'],
              verificationCommands: ['node --test'],
              requiresHumanApproval: false,
            },
            {
              taskId: 'TASK-003',
              title: 'Implement combined report utility',
              description: 'Create src/report.mjs combining add and shout.',
              implementationPrompt: 'Create src/report.mjs using math.mjs and strings.mjs',
              dependencies: ['TASK-001', 'TASK-002'],
              parallelizable: true,
              priority: 3,
              estimatedComplexity: 'low',
              allowedFiles: ['src/report.mjs', 'test/report.test.mjs', 'docs/'],
              acceptanceCriteria: ['formatSum(2, 3) returns "SUM: 5!"', 'node --test passes'],
              verificationCommands: ['node --test'],
              requiresHumanApproval: false,
            },
          ],
        },
        rawStdout: '{}',
        rawStderr: '',
        durationMs: 20,
      };
    }

    // Documentation update schema
    if ('updatedFiles' in (options.jsonSchema.properties as Record<string, unknown>)) {
      const docsDir = path.join(options.workingDir, 'docs');
      await fs.mkdir(docsDir, { recursive: true });
      const taskMatch = options.prompt.match(/TASK-\d+/);
      const taskKey = taskMatch ? taskMatch[0] : 'TASK';
      await fs.writeFile(
        path.join(docsDir, `${taskKey.toLowerCase()}.md`),
        `# ${taskKey} Documentation\n\nVerified and documented.\n`,
        'utf8',
      );
      return {
        status: 'succeeded',
        exitCode: 0,
        sessionId: options.sessionId || 'claude-docs-1',
        textOutput: 'docs updated',
        structuredOutput: {
          updatedFiles: [`docs/${taskKey.toLowerCase()}.md`],
          summary: `Updated documentation for ${taskKey}`,
          matchesImplementation: true,
        },
        rawStdout: '{}',
        rawStderr: '',
        durationMs: 15,
      };
    }

    // Code Review schema — inspects REAL git diff & verification results!
    const taskMatch = options.prompt.match(/for task (TASK-\d+)/);
    const taskKey = taskMatch ? taskMatch[1] : 'TASK-001';
    const passed = options.prompt.includes('allPassed=true');
    const hasBug = options.prompt.includes('return a - b');

    if (!passed || hasBug) {
      return {
        status: 'succeeded',
        exitCode: 0,
        sessionId: options.resumeSessionId || options.sessionId || 'claude-review-1',
        textOutput: 'rejected',
        structuredOutput: {
          taskId: taskKey,
          status: 'rejected',
          summary: 'add(a, b) subtracts instead of adding and unit tests fail.',
          issues: [
            {
              severity: 'high',
              file: 'src/math.mjs',
              description: 'Function returns a - b instead of a + b',
            },
          ],
          fixPrompt: 'Fix src/math.mjs so add(a, b) returns a + b and ensure node --test passes.',
          requiresHumanIntervention: false,
        },
        rawStdout: '{}',
        rawStderr: '',
        durationMs: 15,
      };
    }

    return {
      status: 'succeeded',
      exitCode: 0,
      sessionId: options.resumeSessionId || options.sessionId || 'claude-review-1',
      textOutput: 'approved',
      structuredOutput: {
        taskId: taskKey,
        status: 'approved',
        summary: `${taskKey} matches acceptance criteria and all tests pass.`,
        issues: [],
        fixPrompt: '',
        requiresHumanIntervention: false,
      },
      rawStdout: '{}',
      rawStderr: '',
      durationMs: 15,
    };
  }
}

class ScriptedCodexAdapter implements ICodexAdapter {
  public activeCount = 0;
  public maxObservedConcurrency = 0;
  public resumedSessions: string[] = [];
  private seq = 0;

  async checkAuthStatus() {
    return {
      available: true,
      authenticated: true,
      method: 'test',
      version: '0.171.0',
      binaryPath: 'codex',
    };
  }

  async run(options: AgentRunOptions): Promise<AgentExecutionResult> {
    this.activeCount++;
    if (this.activeCount > this.maxObservedConcurrency) {
      this.maxObservedConcurrency = this.activeCount;
    }

    try {
      // Small delay so parallel tasks genuinely overlap in isolated worktrees
      await new Promise((r) => setTimeout(r, 150));

      const sessionId = options.resumeSessionId || `codex-thread-${++this.seq}`;
      if (options.resumeSessionId) {
        this.resumedSessions.push(options.resumeSessionId);
      }

      await fs.mkdir(path.join(options.workingDir, 'src'), { recursive: true });
      await fs.mkdir(path.join(options.workingDir, 'test'), { recursive: true });

      if (options.prompt.includes('TASK-001')) {
        if (!options.resumeSessionId) {
          // Intentionally introduce a bug on first attempt so Claude rejects & Codex fixes in SAME session!
          await fs.writeFile(
            path.join(options.workingDir, 'src/math.mjs'),
            'export function add(a, b) { return a - b; }\n',
            'utf8',
          );
          await fs.writeFile(
            path.join(options.workingDir, 'test/math.test.mjs'),
            `import assert from 'node:assert/strict';\nimport test from 'node:test';\nimport { add } from '../src/math.mjs';\ntest('add', () => assert.equal(add(2, 3), 5));\n`,
            'utf8',
          );
        } else {
          // Fix bug in resumed session
          await fs.writeFile(
            path.join(options.workingDir, 'src/math.mjs'),
            'export function add(a, b) { return a + b; }\n',
            'utf8',
          );
        }
      } else if (options.prompt.includes('TASK-002')) {
        await fs.writeFile(
          path.join(options.workingDir, 'src/strings.mjs'),
          'export function shout(s) { return `${s.toUpperCase()}!`; }\n',
          'utf8',
        );
        await fs.writeFile(
          path.join(options.workingDir, 'test/strings.test.mjs'),
          `import assert from 'node:assert/strict';\nimport test from 'node:test';\nimport { shout } from '../src/strings.mjs';\ntest('shout', () => assert.equal(shout('hi'), 'HI!'));\n`,
          'utf8',
        );
      } else if (options.prompt.includes('TASK-003')) {
        await fs.writeFile(
          path.join(options.workingDir, 'src/report.mjs'),
          `import { add } from './math.mjs';\nimport { shout } from './strings.mjs';\nexport function formatSum(a, b) { return shout(\`sum: \${add(a, b)}\`); }\n`,
          'utf8',
        );
        await fs.writeFile(
          path.join(options.workingDir, 'test/report.test.mjs'),
          `import assert from 'node:assert/strict';\nimport test from 'node:test';\nimport { formatSum } from '../src/report.mjs';\ntest('formatSum', () => assert.equal(formatSum(2, 3), 'SUM: 5!'));\n`,
          'utf8',
        );
      }

      return {
        status: 'succeeded',
        exitCode: 0,
        sessionId,
        textOutput: 'Implementation updated',
        rawStdout: JSON.stringify({ type: 'thread.started', thread_id: sessionId }),
        rawStderr: '',
        durationMs: 160,
      };
    } finally {
      this.activeCount--;
    }
  }
}

async function waitFor(fn: () => Promise<boolean>, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

describe('Beethoven End-to-End Acceptance Suite', () => {
  const testRoot = path.join('/tmp/beethoven-tests', `e2e-${Date.now()}`);
  const repoDir = path.join(testRoot, 'repo');
  const remoteDir = path.join(testRoot, 'remote.git');
  let claude: ScriptedClaudeAdapter;
  let codex: ScriptedCodexAdapter;
  let engine: OrchestratorEngine;
  let app: ReturnType<typeof createApp>['app'];
  let projectId = '';

  beforeAll(async () => {
    await runMigrations();
    await fs.mkdir(repoDir, { recursive: true });
    await fs.mkdir(remoteDir, { recursive: true });
    await execFileAsync('git', ['init', '--bare', remoteDir]);
    await execFileAsync('git', ['init', '-b', 'main'], { cwd: repoDir });
    await execFileAsync('git', ['config', 'user.email', 'test@beethoven.local'], { cwd: repoDir });
    await execFileAsync('git', ['config', 'user.name', 'Beethoven Test'], { cwd: repoDir });
    await fs.writeFile(path.join(repoDir, 'README.md'), '# Disposable E2E Repo\n', 'utf8');
    await execFileAsync('git', ['add', '.'], { cwd: repoDir });
    await execFileAsync('git', ['commit', '-m', 'chore: init'], { cwd: repoDir });
    await execFileAsync('git', ['remote', 'add', 'origin', remoteDir], { cwd: repoDir });
    await execFileAsync('git', ['push', '-u', 'origin', 'main'], { cwd: repoDir });

    claude = new ScriptedClaudeAdapter();
    codex = new ScriptedCodexAdapter();
    engine = new OrchestratorEngine({ claude, codex });
    app = createApp(engine).app;
    await engine.start();
  });

  afterAll(async () => {
    engine.stop();
    if (projectId) {
      await query('DELETE FROM projects WHERE id = $1', [projectId]).catch(() => {});
    }
    await fs.rm(testRoot, { recursive: true, force: true }).catch(() => {});
    await pool.end();
    await fs.rm(testDbPath, { force: true }).catch(() => {});
    await fs.rm(`${testDbPath}-wal`, { force: true }).catch(() => {});
    await fs.rm(`${testDbPath}-shm`, { force: true }).catch(() => {});
  });

  it('executes full refinement -> plan -> parallel worktrees -> reject & same-session fix -> docs -> commit & push -> dependent task -> recovery & rate-limit pause', async () => {
    const auth = { Authorization: `Bearer ${config.apiToken}` };

    // 1. Register project
    const createRes = await request(app)
      .post('/api/projects')
      .set(auth)
      .send({
        name: 'E2E Test Project',
        repoPath: repoDir,
        devBranch: 'develop',
        maxConcurrentWorkers: 2,
        maxReviewAttempts: 5,
        verificationCommands: ['node --test'],
      });
    expect(createRes.status).toBe(201);
    projectId = createRes.body.project.id;

    // 2. Interactive refinement
    const refRes = await request(app)
      .post(`/api/projects/${projectId}/refinement/message`)
      .set(auth)
      .send({ message: 'Build math, string, and combined report utilities.' });
    expect(refRes.status).toBe(200);
    expect(refRes.body.reply).toContain('Requirements refined');

    // Generate structured plan
    const planRes = await request(app)
      .post(`/api/projects/${projectId}/plan/generate`)
      .set(auth)
      .send({});
    expect(planRes.status).toBe(200);
    expect(planRes.body.tasks).toHaveLength(3);

    // 3. Approve plan & start autonomous development
    const approveRes = await request(app)
      .post(`/api/projects/${projectId}/plan/approve`)
      .set(auth)
      .send({ startImmediately: true });
    expect(approveRes.status).toBe(200);

    // 4-14. Wait for all 3 tasks (TASK-001 & TASK-002 in parallel, TASK-003 after both) to complete!
    await waitFor(async () => {
      const p = await request(app).get(`/api/projects/${projectId}`).set(auth);
      return p.body.project.status === 'COMPLETED';
    }, 20_000);

    const detailRes = await request(app).get(`/api/projects/${projectId}`).set(auth);
    expect(detailRes.body.project.status).toBe('COMPLETED');
    expect(detailRes.body.tasks.every((t: any) => t.status === 'COMPLETED')).toBe(true);

    // Verify parallel execution genuinely ran 2 concurrent Codex workers
    expect(codex.maxObservedConcurrency).toBeGreaterThanOrEqual(2);

    // Verify TASK-001 was rejected once, fixed in the SAME Codex session, then approved
    const task1 = detailRes.body.tasks.find((t: any) => t.task_key === 'TASK-001');
    const task1Detail = await request(app).get(`/api/tasks/${task1.id}`).set(auth);
    expect(task1Detail.body.reviews).toHaveLength(2);
    expect(task1Detail.body.reviews[1].decision).toBe('rejected');
    expect(task1Detail.body.reviews[0].decision).toBe('approved');
    expect(codex.resumedSessions.length).toBeGreaterThanOrEqual(1);

    // Verify docs were updated and pushed to bare remote on `develop` branch
    const { stdout: remoteBranches } = await execFileAsync('git', ['branch', '--list'], {
      cwd: remoteDir,
    });
    expect(remoteBranches).toContain('develop');
    const { stdout: finalTests } = await execFileAsync('node', ['--test'], { cwd: repoDir });
    expect(finalTests).toContain('pass 3');
    const docContent = await fs.readFile(path.join(repoDir, 'docs/task-001.md'), 'utf8');
    expect(docContent).toContain('TASK-001 Documentation');

    // 15. Verify crash/restart recovery
    const fakeTaskRes = await request(app)
      .post(`/api/projects/${projectId}/tasks`)
      .set(auth)
      .send({
        taskId: 'TASK-004',
        title: 'Recovery test task',
        description: 'Simulates an interrupted task',
        implementationPrompt: 'Do nothing',
        dependencies: [],
        parallelizable: true,
        priority: 10,
        estimatedComplexity: 'low',
        allowedFiles: [],
        acceptanceCriteria: ['Recovers cleanly'],
        verificationCommands: [],
        requiresHumanApproval: false,
      });
    const task4Id = fakeTaskRes.body.task.id;
    const expiredAt = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    await query(
      `UPDATE tasks SET status = 'IMPLEMENTING', lease_owner = 'dead-worker', lease_expires_at = $1 WHERE id = $2`,
      [expiredAt, task4Id],
    );
    const recRes = await request(app).post('/api/system/recover').set(auth);
    expect(recRes.status).toBe(200);
    expect(recRes.body.recoveredTasks).toBeGreaterThanOrEqual(1);
    const recoveredTask = await request(app).get(`/api/tasks/${task4Id}`).set(auth);
    expect(recoveredTask.body.task.status).toBe('TASK_READY');

    // 16. Verify rate-limit pauses project and creates approval/notification
    claude.rateLimitNext = true;
    const rlRes = await request(app)
      .post(`/api/projects/${projectId}/refinement/message`)
      .set(auth)
      .send({ message: 'Trigger rate limit' });
    expect(rlRes.status).toBe(500);
    const pausedProj = await request(app).get(`/api/projects/${projectId}`).set(auth);
    expect(pausedProj.body.project.status).toBe('PAUSED');
    expect(
      pausedProj.body.approvals.some((a: any) => a.gate_type === 'rate_limit' && a.status === 'pending'),
    ).toBe(true);
  });
});
