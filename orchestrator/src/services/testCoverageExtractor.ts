import fs from 'node:fs/promises';
import path from 'node:path';

export interface CoveredTestsSummary {
  file: string;
  tests: string[];
}

const TEST_FILE_PATTERN =
  /(?:Tests?\.cs|\.test\.[jt]sx?|\.spec\.[jt]sx?|_test\.dart|_test\.go|test_.*\.py)$/i;

/**
 * Deterministically extracts test method/case names from changed test files
 * (C# xUnit/NUnit, JS/TS Vitest/Jest, Dart/Flutter, Go, Python) so Claude can
 * verify scenario coverage and focus on missing edge cases without re-running tests.
 */
export async function extractCoveredTestScenarios(
  workingDir: string,
  changedFiles: string[],
): Promise<CoveredTestsSummary[]> {
  const summaries: CoveredTestsSummary[] = [];

  for (const rel of changedFiles) {
    if (!TEST_FILE_PATTERN.test(rel)) continue;
    let content = '';
    try {
      content = await fs.readFile(path.join(workingDir, rel), 'utf8');
    } catch {
      continue;
    }

    const found = new Set<string>();

    if (rel.endsWith('.cs')) {
      // Match C# [Fact] / [Theory] / [Test] followed by method name
      const csRe =
        /\[(?:Fact|Theory|Test)\b[^\]]*\][\s\S]{0,220}?\b(?:public|internal|private)?\s*(?:static\s+)?(?:async\s+)?(?:Task(?:<[^>]+>)?|void)\s+([A-Za-z0-9_]+)\s*\(/g;
      for (const m of content.matchAll(csRe)) {
        if (m[1]) found.add(m[1]);
      }
    } else if (/\.(?:[jt]sx?|dart)$/i.test(rel)) {
      // Match JS/TS/Dart/Flutter test('...'), it('...'), testWidgets('...')
      const jsDartRe = /\b(?:test|it|testWidgets)\s*\(\s*(['"`])([^'"`\n]{2,140})\1/g;
      for (const m of content.matchAll(jsDartRe)) {
        if (m[2]) found.add(m[2]);
      }
    } else if (rel.endsWith('.py')) {
      const pyRe = /^\s*(?:async\s+)?def\s+(test_[A-Za-z0-9_]+)\s*\(/gm;
      for (const m of content.matchAll(pyRe)) {
        if (m[1]) found.add(m[1]);
      }
    } else if (rel.endsWith('.go')) {
      const goRe = /^func\s+(Test[A-Za-z0-9_]+)\s*\(/gm;
      for (const m of content.matchAll(goRe)) {
        if (m[1]) found.add(m[1]);
      }
    }

    if (found.size > 0) {
      summaries.push({
        file: rel,
        tests: Array.from(found).slice(0, 40),
      });
    }
  }

  return summaries;
}
