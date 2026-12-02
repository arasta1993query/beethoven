import { describe, expect, it } from 'vitest';
import {
  evaluateBrokerCommandPolicy,
  issueBrokerToken,
  revokeBrokerToken,
  verifyBrokerToken,
} from '../src/services/brokerService.js';
import { decryptSecret, encryptSecret, redactSecrets } from '../src/services/vaultService.js';

describe('Vault & Zero-Secret Broker Security', () => {
  it('encrypts and decrypts secrets with AES-256-GCM', () => {
    const plain = 'super-secret-db-password-987654';
    const enc = encryptSecret(plain);
    expect(enc.startsWith('v1:')).toBe(true);
    expect(enc).not.toContain(plain);
    expect(decryptSecret(enc)).toBe(plain);
  });

  it('redacts private key blocks and known secret values from output', () => {
    const sample = [
      'Connecting...',
      '-----BEGIN OPENSSH PRIVATE KEY-----\nAAAASECRETKEYBODY\n-----END OPENSSH PRIVATE KEY-----',
      'Token=my_top_secret_token_12345',
    ].join('\n');
    const { redacted, count } = redactSecrets(sample, ['my_top_secret_token_12345']);
    expect(count).toBeGreaterThanOrEqual(2);
    expect(redacted).not.toContain('AAAASECRETKEYBODY');
    expect(redacted).not.toContain('my_top_secret_token_12345');
    expect(redacted).toContain('[REDACTED_PRIVATE_KEY]');
    expect(redacted).toContain('[REDACTED_SECRET]');
  });

  it('enforces strict non-bypassable broker command policies', () => {
    expect(evaluateBrokerCommandPolicy('cat ~/.ssh/id_ed25519', 'staging').decision).toBe('deny');
    expect(evaluateBrokerCommandPolicy('printenv', 'staging').decision).toBe('deny');
    expect(evaluateBrokerCommandPolicy('cat ~/.beethoven/master.key', 'staging').decision).toBe('deny');
    expect(evaluateBrokerCommandPolicy('rm -rf /', 'staging').decision).toBe('deny');
    expect(evaluateBrokerCommandPolicy('docker ps && env', 'staging').decision).toBe('deny');

    expect(evaluateBrokerCommandPolicy('docker ps', 'production').decision).toBe('allow_readonly');
    expect(evaluateBrokerCommandPolicy('docker compose up -d', 'production').decision).toBe(
      'require_approval',
    );
    expect(evaluateBrokerCommandPolicy('docker compose up -d', 'staging').decision).toBe(
      'allow_staging_mutate',
    );
  });

  it('issues, verifies, and revokes task-scoped broker tokens', () => {
    const token = issueBrokerToken('proj-1', 'task-1');
    expect(verifyBrokerToken(token)).toMatchObject({ projectId: 'proj-1', taskId: 'task-1' });
    revokeBrokerToken(token);
    expect(verifyBrokerToken(token)).toBeNull();
  });
});
