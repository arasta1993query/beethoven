import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const BEETHOVEN_HOME = path.join(os.homedir(), '.beethoven');
const MASTER_KEY_PATH = path.join(BEETHOVEN_HOME, 'master.key');
const EPHEMERAL_KEYS_DIR = path.join(BEETHOVEN_HOME, 'tmp-keys');

let cachedMasterKey: Buffer | null = null;

function ensureBeethovenHome(): void {
  if (!fs.existsSync(BEETHOVEN_HOME)) {
    fs.mkdirSync(BEETHOVEN_HOME, { recursive: true, mode: 0o700 });
  }
  try {
    fs.chmodSync(BEETHOVEN_HOME, 0o700);
  } catch {
    // ignore on filesystems that don't support chmod
  }
}

export function getMasterKey(): Buffer {
  if (cachedMasterKey) return cachedMasterKey;
  ensureBeethovenHome();
  if (fs.existsSync(MASTER_KEY_PATH)) {
    const raw = fs.readFileSync(MASTER_KEY_PATH, 'utf8').trim();
    const buf = Buffer.from(raw, 'hex');
    if (buf.length === 32) {
      cachedMasterKey = buf;
      return buf;
    }
  }
  const key = crypto.randomBytes(32);
  fs.writeFileSync(MASTER_KEY_PATH, key.toString('hex') + '\n', { mode: 0o600 });
  try {
    fs.chmodSync(MASTER_KEY_PATH, 0o600);
  } catch {
    // ignore
  }
  cachedMasterKey = key;
  return key;
}

export function encryptSecret(plaintext: string): string {
  const key = getMasterKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptSecret(ciphertext: string): string {
  if (!ciphertext || !ciphertext.startsWith('v1:')) {
    throw new Error('Invalid encrypted secret format');
  }
  const parts = ciphertext.split(':');
  if (parts.length !== 4) {
    throw new Error('Corrupted encrypted secret payload');
  }
  const [, ivB64, tagB64, dataB64] = parts;
  const key = getMasterKey();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataB64, 'base64')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

export async function generateSshKeypair(comment: string): Promise<{
  privateKey: string;
  publicKey: string;
}> {
  ensureBeethovenHome();
  if (!fs.existsSync(EPHEMERAL_KEYS_DIR)) {
    fs.mkdirSync(EPHEMERAL_KEYS_DIR, { recursive: true, mode: 0o700 });
  }
  const tmpId = `gen-${crypto.randomUUID()}`;
  const keyFile = path.join(EPHEMERAL_KEYS_DIR, tmpId);
  const pubFile = `${keyFile}.pub`;
  const safeComment = comment.replace(/[^a-zA-Z0-9._@-]/g, '_').slice(0, 64) || 'beethoven-ops';
  try {
    await execFileAsync('ssh-keygen', [
      '-t',
      'ed25519',
      '-N',
      '',
      '-C',
      safeComment,
      '-f',
      keyFile,
    ]);
    const privateKey = fs.readFileSync(keyFile, 'utf8');
    const publicKey = fs.readFileSync(pubFile, 'utf8').trim();
    return { privateKey, publicKey };
  } finally {
    try {
      if (fs.existsSync(keyFile)) fs.unlinkSync(keyFile);
    } catch {
      // ignore
    }
    try {
      if (fs.existsSync(pubFile)) fs.unlinkSync(pubFile);
    } catch {
      // ignore
    }
  }
}

export function withEphemeralSshKey<T>(
  privateKey: string,
  fn: (keyPath: string) => Promise<T>,
): Promise<T> {
  ensureBeethovenHome();
  if (!fs.existsSync(EPHEMERAL_KEYS_DIR)) {
    fs.mkdirSync(EPHEMERAL_KEYS_DIR, { recursive: true, mode: 0o700 });
  }
  const keyPath = path.join(EPHEMERAL_KEYS_DIR, `run-${crypto.randomUUID()}`);
  const normalized = privateKey.endsWith('\n') ? privateKey : `${privateKey}\n`;
  fs.writeFileSync(keyPath, normalized, { mode: 0o600 });
  try {
    fs.chmodSync(keyPath, 0o600);
  } catch {
    // ignore
  }
  return fn(keyPath).finally(() => {
    try {
      if (fs.existsSync(keyPath)) fs.unlinkSync(keyPath);
    } catch {
      // ignore
    }
  });
}

export function redactSecrets(
  text: string,
  secretValues: string[],
): { redacted: string; count: number } {
  let out = text;
  let count = 0;

  // 1. Redact any PEM / OpenSSH private key blocks
  const keyBlockRegex =
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
  out = out.replace(keyBlockRegex, () => {
    count += 1;
    return '[REDACTED_PRIVATE_KEY]';
  });

  // 2. Redact every known project secret value (length >= 6)
  for (const val of secretValues) {
    const trimmed = (val || '').trim();
    if (trimmed.length < 6) continue;
    // Also redact individual lines of multiline secrets (e.g. key bodies)
    const variants = [trimmed, ...trimmed.split('\n').map((l) => l.trim()).filter((l) => l.length >= 16)];
    for (const v of variants) {
      if (out.includes(v)) {
        const occurrences = out.split(v).length - 1;
        count += occurrences;
        out = out.split(v).join('[REDACTED_SECRET]');
      }
    }
  }

  return { redacted: out, count };
}
