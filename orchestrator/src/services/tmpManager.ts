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
