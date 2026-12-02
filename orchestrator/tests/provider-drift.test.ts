import { describe, expect, it } from 'vitest';
import { detectCliFlagDriftError } from '../src/services/providerDriftService.js';

describe('Provider CLI Drift Detection', () => {
  it('detects unknown/unrecognized/deprecated CLI flag errors', () => {
    expect(detectCliFlagDriftError("error: unknown option '--effort'")).toContain('unknown option');
    expect(detectCliFlagDriftError('flag provided but not defined: -json-schema')).toContain(
      'flag provided but not defined',
    );
    expect(detectCliFlagDriftError("error: unexpected argument '--permission-mode' found")).toContain(
      'unexpected argument',
    );
    expect(detectCliFlagDriftError("Option '--legacy' is deprecated and removed")).toContain(
      'deprecated',
    );
  });

  it('does not false-positive on ordinary build or test failures', () => {
    expect(
      detectCliFlagDriftError('src/index.ts(14,3): error TS2322: Type string is not assignable to number'),
    ).toBeNull();
    expect(detectCliFlagDriftError('FAIL tests/app.test.ts — expected 200 to equal 404')).toBeNull();
    expect(detectCliFlagDriftError('')).toBeNull();
  });
});
