import fs from 'node:fs/promises';
import path from 'node:path';

export interface DetectedVerificationStack {
  stacks: string[];
  commands: string[];
}

const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'out',
  'target',
  'bin',
  'obj',
  '.dart_tool',
  '.next',
  '.nuxt',
  '.venv',
  'venv',
  '__pycache__',
  'coverage',
  'vendor',
  'docs',
  'scripts',
  'data',
  'logs',
]);

async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function readTextSafe(p: string): Promise<string> {
  try {
    return await fs.readFile(p, 'utf8');
  } catch {
    return '';
  }
}

async function detectInDir(
  dir: string,
  relPrefix: string,
): Promise<{ stacks: string[]; commands: string[] }> {
  const stacks: string[] = [];
  const commands: string[] = [];
  const wrap = (cmd: string) => (relPrefix ? `cd ${relPrefix} && ${cmd}` : cmd);

  let entries: string[] = [];
  try {
    entries = await fs.readdir(dir);
  } catch {
    return { stacks, commands };
  }

  // 1. .NET (.sln / .slnx / .csproj)
  const hasDotnet = entries.some(
    (e) => e.endsWith('.sln') || e.endsWith('.slnx') || e.endsWith('.csproj'),
  );
  if (hasDotnet) {
    stacks.push(relPrefix ? `.NET (${relPrefix})` : '.NET');
    commands.push(wrap('dotnet test --verbosity minimal -- RunConfiguration.MaxCpuCount=0'));
  }

  // 2. Flutter / Dart (pubspec.yaml)
  if (entries.includes('pubspec.yaml')) {
    const pubspec = await readTextSafe(path.join(dir, 'pubspec.yaml'));
    if (/\bflutter\s*:/m.test(pubspec)) {
      stacks.push(relPrefix ? `Flutter (${relPrefix})` : 'Flutter');
      commands.push(wrap('flutter analyze && flutter test --reporter compact --concurrency=4'));
    } else {
      stacks.push(relPrefix ? `Dart (${relPrefix})` : 'Dart');
      commands.push(wrap('dart analyze && dart test'));
    }
  }

  // 3. Node.js / TypeScript (package.json)
  if (entries.includes('package.json')) {
    const raw = await readTextSafe(path.join(dir, 'package.json'));
    try {
      const pkg = JSON.parse(raw) as { scripts?: Record<string, string> };
      const scripts = pkg.scripts || {};
      const runner = entries.includes('pnpm-lock.yaml')
        ? 'pnpm'
        : entries.includes('yarn.lock')
          ? 'yarn'
          : 'npm';

      const hasCheck = typeof scripts.check === 'string' && scripts.check.trim().length > 0;
      const checkRunsTests = hasCheck && /\b(test|vitest|jest|playwright)\b/i.test(scripts.check);
      const hasRealTest =
        typeof scripts.test === 'string' &&
        scripts.test.trim().length > 0 &&
        !/no test specified/i.test(scripts.test);
      const hasUnitTest =
        typeof scripts['test:unit'] === 'string' && scripts['test:unit'].trim().length > 0;
      const typecheckScript =
        typeof scripts.typecheck === 'string' && scripts.typecheck.trim().length > 0
          ? 'typecheck'
          : typeof scripts['type-check'] === 'string' && scripts['type-check'].trim().length > 0
            ? 'type-check'
            : null;
      const hasBuild = typeof scripts.build === 'string' && scripts.build.trim().length > 0;
      const runScript = (name: string) =>
        runner === 'npm' ? (name === 'test' ? 'npm test' : `npm run ${name}`) : `${runner} ${name}`;

      const nodeSteps: string[] = [];
      if (hasCheck) {
        nodeSteps.push(runScript('check'));
        if (!checkRunsTests) {
          if (hasRealTest) {
            nodeSteps.push(runScript('test'));
          } else if (hasUnitTest) {
            const unitCmd = scripts['test:unit'];
            const needsRunFlag = /\bvitest\b/i.test(unitCmd) && !/\brun\b/i.test(unitCmd);
            nodeSteps.push(
              needsRunFlag ? `${runScript('test:unit')} --run` : runScript('test:unit'),
            );
          }
        }
      } else {
        if (typecheckScript) {
          nodeSteps.push(runScript(typecheckScript));
        }
        if (hasRealTest) {
          nodeSteps.push(runScript('test'));
        } else if (hasUnitTest) {
          const unitCmd = scripts['test:unit'];
          const needsRunFlag = /\bvitest\b/i.test(unitCmd) && !/\brun\b/i.test(unitCmd);
          nodeSteps.push(
            needsRunFlag ? `${runScript('test:unit')} --run` : runScript('test:unit'),
          );
        } else if (hasBuild) {
          nodeSteps.push(runScript('build'));
        }
      }

      if (nodeSteps.length > 0) {
        stacks.push(relPrefix ? `Node.js (${relPrefix})` : 'Node.js');
        commands.push(wrap(nodeSteps.join(' && ')));
      }
    } catch {
      // ignore invalid package.json
    }
  }

  // 4. Python (pyproject.toml / pytest.ini / requirements.txt)
  if (
    entries.includes('pyproject.toml') ||
    entries.includes('pytest.ini') ||
    entries.includes('requirements.txt')
  ) {
    const hasTests =
      (await exists(path.join(dir, 'tests'))) || (await exists(path.join(dir, 'test')));
    if (hasTests || entries.includes('pytest.ini')) {
      stacks.push(relPrefix ? `Python (${relPrefix})` : 'Python');
      commands.push(wrap('pytest -q'));
    }
  }

  // 5. Go (go.mod)
  if (entries.includes('go.mod')) {
    stacks.push(relPrefix ? `Go (${relPrefix})` : 'Go');
    commands.push(wrap('go test ./...'));
  }

  // 6. Rust (Cargo.toml)
  if (entries.includes('Cargo.toml')) {
    stacks.push(relPrefix ? `Rust (${relPrefix})` : 'Rust');
    commands.push(wrap('cargo test --quiet'));
  }

  return { stacks, commands };
}

export async function detectVerificationCommands(
  repoPath: string,
): Promise<DetectedVerificationStack> {
  const absRoot = path.resolve(repoPath);
  const stacks: string[] = [];
  const commands: string[] = [];

  // Check root directory first
  const rootDetected = await detectInDir(absRoot, '');
  stacks.push(...rootDetected.stacks);
  commands.push(...rootDetected.commands);

  // Check immediate subdirectories (monorepo support: backend/, mobile/, panel/, web/, orchestrator/, dashboard/, etc.)
  try {
    const entries = await fs.readdir(absRoot, { withFileTypes: true });
    const subdirs = entries
      .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !SKIP_DIRS.has(e.name))
      .map((e) => e.name)
      .sort();

    for (const sub of subdirs) {
      const subRes = await detectInDir(path.join(absRoot, sub), sub);
      stacks.push(...subRes.stacks);
      commands.push(...subRes.commands);
    }
  } catch {
    // ignore readdir failure
  }

  // Fallback to Makefile `check` or `test` target if no stack commands were detected
  if (commands.length === 0 && (await exists(path.join(absRoot, 'Makefile')))) {
    const mk = await readTextSafe(path.join(absRoot, 'Makefile'));
    if (/^check\s*:/m.test(mk)) {
      stacks.push('Makefile');
      commands.push('make check');
    } else if (/^test\s*:/m.test(mk)) {
      stacks.push('Makefile');
      commands.push('make test');
    }
  }

  return {
    stacks: Array.from(new Set(stacks)),
    commands: Array.from(new Set(commands)),
  };
}
