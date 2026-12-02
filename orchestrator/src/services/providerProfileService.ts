import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { query } from '../db/pool.js';
import { extractJsonObjectFromText } from '../adapters/genericCliAdapter.js';
import type { IAgentProviderAdapter } from '../adapters/types.js';
import { upsertCustomProvider } from './customProviderService.js';

const execFileAsync = promisify(execFile);

export interface ProviderCommandProfileRow {
  provider_id: string;
  display_name: string;
  binary: string;
  is_builtin: number;
  install_cmd: string | null;
  version_cmd: string;
  auth_check_cmd: string | null;
  auth_logged_in_regex: string | null;
  login_cmd: string;
  logout_cmd: string | null;
  run_headless_template: string;
  run_readonly_template: string | null;
  run_json_schema_template: string | null;
  resume_session_template: string | null;
  list_models_cmd: string | null;
  quota_check_cmd: string | null;
  output_format: string;
  prompt_mode: 'stdin' | 'arg';
  detected_cli_version: string | null;
  is_authenticated: number;
  auth_method: string | null;
  profile_status: string;
  drift_reason?: string | null;
  proposed_profile_json?: Record<string, unknown> | null;
  dry_run_passed?: number;
  dry_run_output?: string | null;
  last_verified_at?: string | null;
  latest_available_version?: string | null;
  update_available?: number;
  last_update_check_at?: string | null;
  last_checked_at: string | null;
  created_at: string;
  updated_at: string;
}

type BuiltinSeed = Omit<
  ProviderCommandProfileRow,
  | 'detected_cli_version'
  | 'is_authenticated'
  | 'auth_method'
  | 'profile_status'
  | 'drift_reason'
  | 'proposed_profile_json'
  | 'dry_run_passed'
  | 'dry_run_output'
  | 'last_verified_at'
  | 'latest_available_version'
  | 'update_available'
  | 'last_update_check_at'
  | 'last_checked_at'
  | 'created_at'
  | 'updated_at'
>;

const BUILTIN_PROFILE_SEEDS: BuiltinSeed[] = [
  {
    provider_id: 'claude',
    display_name: 'Claude Code (Anthropic)',
    binary: 'claude',
    is_builtin: 1,
    install_cmd: 'npm install -g @anthropic-ai/claude-code',
    version_cmd: 'claude --version',
    auth_check_cmd: 'claude auth status',
    auth_logged_in_regex: 'loggedIn["\']?\\s*:\\s*true|logged\\s+in',
    login_cmd: 'claude login',
    logout_cmd: 'claude auth logout',
    run_headless_template: 'claude --print --output-format stream-json --verbose --dangerously-skip-permissions --model {{model}} --effort {{effort}}',
    run_readonly_template: 'claude --print --output-format stream-json --verbose --permission-mode plan --model {{model}} --effort {{effort}}',
    run_json_schema_template: 'claude --print --output-format stream-json --verbose --json-schema {{schema}}',
    resume_session_template: 'claude --print --resume {{session_id}} --output-format stream-json --verbose',
    list_models_cmd: null,
    quota_check_cmd: 'claude /usage',
    output_format: 'claude_stream_json',
    prompt_mode: 'stdin',
  },
  {
    provider_id: 'codex',
    display_name: 'OpenAI Codex CLI',
    binary: 'codex',
    is_builtin: 1,
    install_cmd: 'npm install -g @openai/codex',
    version_cmd: 'codex --version',
    auth_check_cmd: 'codex login status',
    auth_logged_in_regex: 'logged\\s+in',
    login_cmd: 'codex login',
    logout_cmd: 'codex logout',
    run_headless_template: 'codex exec --json --full-auto --model {{model}} -c model_reasoning_effort={{effort}} -',
    run_readonly_template: 'codex exec --json --sandbox read-only --model {{model}} -',
    run_json_schema_template: null,
    resume_session_template: 'codex exec resume {{session_id}} --json -',
    list_models_cmd: null,
    quota_check_cmd: null,
    output_format: 'codex_jsonl',
    prompt_mode: 'stdin',
  },
  {
    provider_id: 'gemini',
    display_name: 'Google Gemini CLI',
    binary: 'gemini',
    is_builtin: 1,
    install_cmd: 'npm install -g @google/gemini-cli',
    version_cmd: 'gemini --version',
    auth_check_cmd: null,
    auth_logged_in_regex: null,
    login_cmd: 'gemini',
    logout_cmd: 'rm -f ~/.gemini/oauth_creds.json && echo "Logged out of Gemini CLI"',
    run_headless_template: 'gemini -m {{model}} --yolo -p {{prompt}}',
    run_readonly_template: 'gemini -m {{model}} -p {{prompt}}',
    run_json_schema_template: null,
    resume_session_template: null,
    list_models_cmd: null,
    quota_check_cmd: null,
    output_format: 'plain_text',
    prompt_mode: 'arg',
  },
  {
    provider_id: 'antigravity',
    display_name: 'Google Antigravity CLI (agy)',
    binary: 'agy',
    is_builtin: 1,
    install_cmd: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
    version_cmd: 'agy --version',
    auth_check_cmd: null,
    auth_logged_in_regex: null,
    login_cmd: 'agy',
    logout_cmd: 'agy -p "/logout"',
    run_headless_template: 'agy -p {{prompt}} --dangerously-skip-permissions --model {{model}} --effort {{effort}}',
    run_readonly_template: 'agy -p {{prompt}} --mode plan --model {{model}} --effort {{effort}}',
    run_json_schema_template: 'agy -p {{prompt}} --output-format json --json-schema {{schema}}',
    resume_session_template: 'agy -p {{prompt}} --conversation {{session_id}}',
    list_models_cmd: 'agy models',
    quota_check_cmd: null,
    output_format: 'json',
    prompt_mode: 'arg',
  },
  {
    provider_id: 'opencode',
    display_name: 'OpenCode (Multi-Provider / OpenRouter / Ollama)',
    binary: 'opencode',
    is_builtin: 1,
    install_cmd: 'npm install -g opencode-ai',
    version_cmd: 'opencode --version',
    auth_check_cmd: 'opencode auth list',
    auth_logged_in_regex: '.+',
    login_cmd: 'opencode auth login',
    logout_cmd: 'opencode auth logout',
    run_headless_template: 'opencode run -m {{model}} {{prompt}}',
    run_readonly_template: 'opencode run -m {{model}} {{prompt}}',
    run_json_schema_template: null,
    resume_session_template: null,
    list_models_cmd: 'opencode models',
    quota_check_cmd: null,
    output_format: 'plain_text',
    prompt_mode: 'arg',
  },
];

let seeded = false;

export async function ensureBuiltinProviderProfiles(): Promise<void> {
  if (seeded) return;
  try {
    for (const s of BUILTIN_PROFILE_SEEDS) {
      await query(
        `INSERT INTO provider_command_profiles (
           provider_id, display_name, binary, is_builtin,
           install_cmd, version_cmd, auth_check_cmd, auth_logged_in_regex,
           login_cmd, logout_cmd, run_headless_template, run_readonly_template,
           run_json_schema_template, resume_session_template, list_models_cmd,
           quota_check_cmd, output_format, prompt_mode
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
         ON CONFLICT (provider_id) DO NOTHING`,
        [
          s.provider_id,
          s.display_name,
          s.binary,
          s.is_builtin,
          s.install_cmd,
          s.version_cmd,
          s.auth_check_cmd,
          s.auth_logged_in_regex,
          s.login_cmd,
          s.logout_cmd,
          s.run_headless_template,
          s.run_readonly_template,
          s.run_json_schema_template,
          s.resume_session_template,
          s.list_models_cmd,
          s.quota_check_cmd,
          s.output_format,
          s.prompt_mode,
        ],
      );
    }
    seeded = true;
  } catch {
    // table may not exist yet in partial test DBs
  }
}

export async function getProviderProfile(
  providerId: string,
): Promise<ProviderCommandProfileRow | null> {
  await ensureBuiltinProviderProfiles();
  try {
    const res = await query<ProviderCommandProfileRow>(
      `SELECT * FROM provider_command_profiles WHERE provider_id = $1`,
      [providerId],
    );
    return res.rows[0] ?? null;
  } catch {
    return null;
  }
}

export async function listProviderProfiles(): Promise<ProviderCommandProfileRow[]> {
  await ensureBuiltinProviderProfiles();
  try {
    const res = await query<ProviderCommandProfileRow>(
      `SELECT * FROM provider_command_profiles ORDER BY is_builtin DESC, created_at ASC`,
    );
    return res.rows;
  } catch {
    return [];
  }
}

export async function updateProviderRuntimeState(
  providerId: string,
  state: {
    version: string | null;
    isAuthenticated: boolean;
    authMethod: string | null;
  },
): Promise<void> {
  try {
    const prevRes = await query<{ detected_cli_version: string | null }>(
      `SELECT detected_cli_version FROM provider_command_profiles WHERE provider_id = $1`,
      [providerId],
    );
    const prevVer = prevRes.rows[0]?.detected_cli_version?.trim() || null;
    const nextVer = state.version?.trim() || null;
    const isRealVer = (v: string | null) =>
      Boolean(v && v !== 'installed' && v !== 'not installed' && v !== 'unknown');
    const versionChanged = isRealVer(prevVer) && isRealVer(nextVer) && prevVer !== nextVer;

    if (versionChanged) {
      const reason = `CLI version changed (${prevVer} → ${nextVer}). Click Repair / Verify Profile to check flags.`;
      await query(
        `UPDATE provider_command_profiles
         SET detected_cli_version = $1,
             is_authenticated = $2,
             auth_method = $3,
             profile_status = 'drift_detected',
             drift_reason = $4,
             last_checked_at = NOW(),
             updated_at = NOW()
         WHERE provider_id = $5`,
        [nextVer, state.isAuthenticated ? 1 : 0, state.authMethod, reason, providerId],
      );
      return;
    }

    await query(
      `UPDATE provider_command_profiles
       SET detected_cli_version = COALESCE($1, detected_cli_version),
           is_authenticated = $2,
           auth_method = $3,
           last_checked_at = NOW(),
           updated_at = NOW()
       WHERE provider_id = $4`,
      [nextVer, state.isAuthenticated ? 1 : 0, state.authMethod, providerId],
    );
  } catch {
    // non-fatal
  }
}

export interface ProviderProfilePatch {
  display_name?: string;
  binary?: string;
  install_cmd?: string | null;
  version_cmd?: string;
  auth_check_cmd?: string | null;
  auth_logged_in_regex?: string | null;
  login_cmd?: string;
  logout_cmd?: string | null;
  run_headless_template?: string;
  run_readonly_template?: string | null;
  run_json_schema_template?: string | null;
  resume_session_template?: string | null;
  list_models_cmd?: string | null;
  quota_check_cmd?: string | null;
  output_format?: string;
  prompt_mode?: 'stdin' | 'arg';
}

export async function updateProviderProfile(
  providerId: string,
  patch: ProviderProfilePatch,
): Promise<ProviderCommandProfileRow | null> {
  await ensureBuiltinProviderProfiles();
  const existing = await getProviderProfile(providerId);
  if (!existing) return null;

  const merged = {
    display_name: patch.display_name?.trim() || existing.display_name,
    binary: patch.binary?.trim() || existing.binary,
    install_cmd: patch.install_cmd !== undefined ? patch.install_cmd?.trim() || null : existing.install_cmd,
    version_cmd: patch.version_cmd?.trim() || existing.version_cmd,
    auth_check_cmd: patch.auth_check_cmd !== undefined ? patch.auth_check_cmd?.trim() || null : existing.auth_check_cmd,
    auth_logged_in_regex:
      patch.auth_logged_in_regex !== undefined
        ? patch.auth_logged_in_regex?.trim() || null
        : existing.auth_logged_in_regex,
    login_cmd: patch.login_cmd?.trim() || existing.login_cmd,
    logout_cmd: patch.logout_cmd !== undefined ? patch.logout_cmd?.trim() || null : existing.logout_cmd,
    run_headless_template: patch.run_headless_template?.trim() || existing.run_headless_template,
    run_readonly_template:
      patch.run_readonly_template !== undefined
        ? patch.run_readonly_template?.trim() || null
        : existing.run_readonly_template,
    run_json_schema_template:
      patch.run_json_schema_template !== undefined
        ? patch.run_json_schema_template?.trim() || null
        : existing.run_json_schema_template,
    resume_session_template:
      patch.resume_session_template !== undefined
        ? patch.resume_session_template?.trim() || null
        : existing.resume_session_template,
    list_models_cmd:
      patch.list_models_cmd !== undefined ? patch.list_models_cmd?.trim() || null : existing.list_models_cmd,
    quota_check_cmd:
      patch.quota_check_cmd !== undefined ? patch.quota_check_cmd?.trim() || null : existing.quota_check_cmd,
    output_format: patch.output_format?.trim() || existing.output_format,
    prompt_mode: patch.prompt_mode === 'stdin' || patch.prompt_mode === 'arg' ? patch.prompt_mode : existing.prompt_mode,
  };

  const res = await query<ProviderCommandProfileRow>(
    `UPDATE provider_command_profiles SET
       display_name = $1,
       binary = $2,
       install_cmd = $3,
       version_cmd = $4,
       auth_check_cmd = $5,
       auth_logged_in_regex = $6,
       login_cmd = $7,
       logout_cmd = $8,
       run_headless_template = $9,
       run_readonly_template = $10,
       run_json_schema_template = $11,
       resume_session_template = $12,
       list_models_cmd = $13,
       quota_check_cmd = $14,
       output_format = $15,
       prompt_mode = $16,
       profile_status = 'verified',
       updated_at = NOW()
     WHERE provider_id = $17
     RETURNING *`,
    [
      merged.display_name,
      merged.binary,
      merged.install_cmd,
      merged.version_cmd,
      merged.auth_check_cmd,
      merged.auth_logged_in_regex,
      merged.login_cmd,
      merged.logout_cmd,
      merged.run_headless_template,
      merged.run_readonly_template,
      merged.run_json_schema_template,
      merged.resume_session_template,
      merged.list_models_cmd,
      merged.quota_check_cmd,
      merged.output_format,
      merged.prompt_mode,
      providerId,
    ],
  );

  // Sync custom_cli_providers if this is a custom provider
  if (existing.is_builtin === 0) {
    await upsertCustomProvider({
      id: providerId,
      displayName: merged.display_name,
      binary: merged.binary,
      commandTemplate: merged.run_headless_template,
      promptMode: merged.prompt_mode,
      versionCommand: merged.version_cmd,
      loginCommand: merged.login_cmd,
      installCommand: merged.install_cmd,
    }).catch(() => {});
  }

  return res.rows[0] ?? null;
}

export function buildProviderDiscoveryPrompt(
  providerName: string,
  helpOutput?: string,
): string {
  return [
    `You are configuring an AI coding CLI provider for Beethoven (an autonomous software orchestrator).`,
    `Target CLI Provider: "${providerName}"`,
    ...(helpOutput
      ? ['', 'LOCAL CLI --help OUTPUT:', '```', helpOutput.slice(0, 6000), '```']
      : []),
    '',
    'Extract the EXACT official CLI commands and flags for this provider to satisfy all Beethoven orchestration goals.',
    'Return ONLY a single valid JSON object (no markdown outside the JSON) with these exact keys:',
    '{',
    '  "display_name": "Human-friendly name, e.g. Aider CLI",',
    '  "binary": "Executable binary name in PATH, e.g. aider",',
    '  "install_cmd": "Official one-line install command or null",',
    '  "version_cmd": "Command to check installed version, e.g. aider --version",',
    '  "auth_check_cmd": "Command to check login/auth status or null if unsupported",',
    '  "auth_logged_in_regex": "Case-insensitive regex matching logged-in output or null",',
    '  "login_cmd": "Interactive command to authenticate/login or configure API key",',
    '  "logout_cmd": "Command to log out / switch account or null",',
    '  "run_headless_template": "Non-interactive coding command using {{prompt}} (or omit {{prompt}} if prompt_mode is stdin)",',
    '  "run_readonly_template": "Read-only / plan / review command or null",',
    '  "run_json_schema_template": "Command enforcing JSON schema with {{schema}} or null if unsupported",',
    '  "resume_session_template": "Command resuming a session with {{session_id}} or null if unsupported",',
    '  "list_models_cmd": "Command listing supported models or null",',
    '  "quota_check_cmd": "Command checking usage/quota or null",',
    '  "output_format": "plain_text | json | claude_stream_json | codex_jsonl",',
    '  "prompt_mode": "arg | stdin"',
    '}',
    '',
    'Rules:',
    '- Use null for any optional capability the CLI does not natively support — do NOT invent fake flags.',
    '- Ensure run_headless_template runs completely non-interactively (no interactive confirmation prompts).',
  ].join('\n');
}

export async function importProviderProfileFromJson(
  rawJsonOrObject: string | Record<string, unknown>,
): Promise<ProviderCommandProfileRow> {
  const parsed =
    typeof rawJsonOrObject === 'string'
      ? (extractJsonObjectFromText(rawJsonOrObject) as Record<string, any> | undefined)
      : (rawJsonOrObject as Record<string, any>);

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Could not parse a valid JSON object from the provided profile.');
  }

  const displayName = String(parsed.display_name || parsed.displayName || '').trim();
  const binary = String(parsed.binary || '').trim();
  const runHeadless = String(
    parsed.run_headless_template || parsed.commandTemplate || parsed.command_template || '',
  ).trim();

  if (!displayName || !binary || !runHeadless) {
    throw new Error('Profile JSON must include display_name, binary, and run_headless_template.');
  }

  const promptMode: 'stdin' | 'arg' =
    parsed.prompt_mode === 'stdin' || (!runHeadless.includes('{{prompt}}') && parsed.prompt_mode !== 'arg')
      ? 'stdin'
      : 'arg';

  const customRow = await upsertCustomProvider({
    id: typeof parsed.provider_id === 'string' ? parsed.provider_id : undefined,
    displayName,
    binary,
    commandTemplate: runHeadless,
    promptMode,
    versionCommand: String(parsed.version_cmd || `${binary} --version`).trim(),
    loginCommand: String(parsed.login_cmd || binary).trim(),
    installCommand: parsed.install_cmd ? String(parsed.install_cmd).trim() : null,
  });

  const res = await query<ProviderCommandProfileRow>(
    `INSERT INTO provider_command_profiles (
       provider_id, display_name, binary, is_builtin,
       install_cmd, version_cmd, auth_check_cmd, auth_logged_in_regex,
       login_cmd, logout_cmd, run_headless_template, run_readonly_template,
       run_json_schema_template, resume_session_template, list_models_cmd,
       quota_check_cmd, output_format, prompt_mode, profile_status, updated_at
     ) VALUES ($1,$2,$3,0,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,'verified',NOW())
     ON CONFLICT (provider_id) DO UPDATE SET
       display_name = excluded.display_name,
       binary = excluded.binary,
       install_cmd = excluded.install_cmd,
       version_cmd = excluded.version_cmd,
       auth_check_cmd = excluded.auth_check_cmd,
       auth_logged_in_regex = excluded.auth_logged_in_regex,
       login_cmd = excluded.login_cmd,
       logout_cmd = excluded.logout_cmd,
       run_headless_template = excluded.run_headless_template,
       run_readonly_template = excluded.run_readonly_template,
       run_json_schema_template = excluded.run_json_schema_template,
       resume_session_template = excluded.resume_session_template,
       list_models_cmd = excluded.list_models_cmd,
       quota_check_cmd = excluded.quota_check_cmd,
       output_format = excluded.output_format,
       prompt_mode = excluded.prompt_mode,
       profile_status = 'verified',
       updated_at = NOW()
     RETURNING *`,
    [
      customRow.id,
      displayName,
      binary,
      parsed.install_cmd ? String(parsed.install_cmd).trim() : null,
      String(parsed.version_cmd || `${binary} --version`).trim(),
      parsed.auth_check_cmd ? String(parsed.auth_check_cmd).trim() : null,
      parsed.auth_logged_in_regex ? String(parsed.auth_logged_in_regex).trim() : null,
      String(parsed.login_cmd || binary).trim(),
      parsed.logout_cmd ? String(parsed.logout_cmd).trim() : null,
      runHeadless,
      parsed.run_readonly_template ? String(parsed.run_readonly_template).trim() : null,
      parsed.run_json_schema_template ? String(parsed.run_json_schema_template).trim() : null,
      parsed.resume_session_template ? String(parsed.resume_session_template).trim() : null,
      parsed.list_models_cmd ? String(parsed.list_models_cmd).trim() : null,
      parsed.quota_check_cmd ? String(parsed.quota_check_cmd).trim() : null,
      String(parsed.output_format || 'plain_text').trim(),
      promptMode,
    ],
  );

  return res.rows[0];
}

export async function discoverProviderProfileWithAdapter(params: {
  providerName: string;
  binaryHint?: string;
  adapter: IAgentProviderAdapter;
  workingDir: string;
}): Promise<{ proposedProfile: Record<string, unknown>; rawText: string }> {
  let helpOutput = '';
  const binCandidate = (params.binaryHint || params.providerName.split(/\s+/)[0] || '')
    .trim()
    .toLowerCase();
  if (/^[a-z0-9._-]+$/.test(binCandidate)) {
    try {
      const { stdout, stderr } = await execFileAsync(binCandidate, ['--help'], { timeout: 5_000 });
      helpOutput = `${stdout}\n${stderr}`.trim();
    } catch {
      // not installed locally yet — agent will use its knowledge/docs
    }
  }

  const prompt = buildProviderDiscoveryPrompt(params.providerName, helpOutput || undefined);
  const result = await params.adapter.run({
    workingDir: params.workingDir,
    prompt,
    readOnly: true,
    effort: 'low',
    timeoutMs: 120_000,
  });

  if (result.status !== 'succeeded') {
    throw new Error(result.errorMessage || `Discovery agent failed (${result.status})`);
  }

  const parsed = extractJsonObjectFromText(result.textOutput) as Record<string, unknown> | undefined;
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Agent did not return a valid JSON profile. Please copy the prompt and paste JSON manually.');
  }

  return { proposedProfile: parsed, rawText: result.textOutput };
}

export async function deleteProviderProfileRow(providerId: string): Promise<void> {
  await query(
    `DELETE FROM provider_command_profiles WHERE provider_id = $1 AND is_builtin = 0`,
    [providerId],
  ).catch(() => {});
}
