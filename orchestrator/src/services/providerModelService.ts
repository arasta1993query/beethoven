import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { PROVIDER_DEFINITIONS } from '../adapters/providerRegistry.js';
import { listProviderProfiles } from './providerProfileService.js';

const execFileAsync = promisify(execFile);

export interface ModelOption {
  id: string;
  label: string;
}

const modelCache = new Map<string, { models: ModelOption[]; expiresAt: number }>();
const CACHE_TTL_MS = 5 * 60 * 1000;

function parseModelsFromCliOutput(raw: string): ModelOption[] {
  const seen = new Set<string>();
  const out: ModelOption[] = [];
  const trimmed = raw.trim();
  if (!trimmed) return out;

  // Try JSON array first
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as any;
      const arr = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.models) ? parsed.models : [];
      for (const item of arr) {
        const id = typeof item === 'string' ? item.trim() : String(item?.id || item?.slug || item?.name || '').trim();
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const label = typeof item === 'object' && item?.display_name ? `${item.display_name} (${id})` : id;
        out.push({ id, label });
      }
      if (out.length > 0) return out;
    } catch {
      // fall through to line parser
    }
  }

  for (const line of trimmed.split('\n')) {
    const clean = line.replace(/\x1b\[[0-9;]*m/g, '').trim();
    if (!clean || /^[-=─]+$/.test(clean) || /^(models|available|id\b|name\b)/i.test(clean)) continue;
    // Extract first model-like token (e.g. "openai/gpt-5", "gemini-2.5-pro", "claude-opus-4-6")
    const m = clean.match(/^([a-zA-Z0-9._:/-]{2,80})/);
    if (!m) continue;
    const id = m[1];
    if (seen.has(id) || id.startsWith('--')) continue;
    seen.add(id);
    out.push({ id, label: clean.length <= 72 ? clean : id });
  }
  return out.slice(0, 60);
}

async function getCodexModels(): Promise<ModelOption[]> {
  const models: ModelOption[] = [{ id: '', label: 'CLI Default (Recommended)' }];
  try {
    const cachePath = path.join(process.env.HOME || '', '.codex', 'models_cache.json');
    const raw = await fs.readFile(cachePath, 'utf8');
    const parsed = JSON.parse(raw) as {
      models?: Array<{ slug?: string; id?: string; display_name?: string; visibility?: string }>;
    };
    const list = Array.isArray(parsed.models) ? parsed.models : [];
    for (const m of list) {
      if (m.visibility && m.visibility !== 'list') continue;
      const id = m.slug || m.id;
      if (!id) continue;
      models.push({ id, label: `${m.display_name || id} (${id})` });
    }
  } catch {
    models.push(
      { id: 'gpt-5.4', label: 'GPT-5.4' },
      { id: 'gpt-5.3-codex', label: 'GPT-5.3 Codex' },
      { id: 'gpt-5.1-codex-mini', label: 'GPT-5.1 Codex Mini' },
    );
  }
  return models;
}

export async function getModelsForProvider(providerId: string): Promise<ModelOption[]> {
  const cached = modelCache.get(providerId);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.models;
  }

  let models: ModelOption[] = [{ id: '', label: 'CLI Default (Recommended)' }];

  if (providerId === 'claude') {
    models = [
      { id: '', label: 'CLI Default (Recommended)' },
      { id: 'sonnet', label: 'Claude Sonnet (latest alias)' },
      { id: 'opus', label: 'Claude Opus (latest alias)' },
      { id: 'haiku', label: 'Claude Haiku (latest alias)' },
      { id: 'fable', label: 'Claude Fable (latest alias)' },
    ];
  } else if (providerId === 'codex') {
    models = await getCodexModels();
  } else {
    const profiles = await listProviderProfiles();
    const profile = profiles.find((p) => p.provider_id === providerId);
    let discovered: ModelOption[] = [];

    if (profile?.list_models_cmd?.trim()) {
      const parts = profile.list_models_cmd.trim().split(/\s+/);
      try {
        const { stdout } = await execFileAsync(parts[0], parts.slice(1), { timeout: 6_000 });
        discovered = parseModelsFromCliOutput(stdout);
      } catch {
        // CLI not installed or command failed — fall back to defaults
      }
    }

    if (discovered.length > 0) {
      models = [{ id: '', label: 'CLI Default (Recommended)' }, ...discovered];
    } else if (providerId in PROVIDER_DEFINITIONS) {
      const defaults =
        PROVIDER_DEFINITIONS[providerId as keyof typeof PROVIDER_DEFINITIONS].defaultModels || [];
      const nonEmpty = defaults.filter((d) => d.id);
      models = [{ id: '', label: 'CLI Default (Recommended)' }, ...nonEmpty];
    }
  }

  modelCache.set(providerId, { models, expiresAt: Date.now() + CACHE_TTL_MS });
  return models;
}

export async function getAllProvidersModels(): Promise<Record<string, ModelOption[]>> {
  const profiles = await listProviderProfiles();
  const ids = Array.from(
    new Set(['claude', 'codex', 'gemini', 'antigravity', 'opencode', ...profiles.map((p) => p.provider_id)]),
  );
  const entries = await Promise.all(
    ids.map(async (id) => [id, await getModelsForProvider(id)] as const),
  );
  return Object.fromEntries(entries);
}
