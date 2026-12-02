import {
  type AgentProviderId,
  GenericCliAdapter,
  PROVIDER_DEFINITIONS,
  type ProviderDefinition,
  extractJsonObjectFromText,
  wrapPromptWithJsonSchemaFallback,
} from './genericCliAdapter.js';
import { PROVIDER_INSTALL_SPECS } from '../services/providerSetupService.js';
import {
  CustomCliAdapter,
  getCustomProvider,
  listCustomProviders,
} from '../services/customProviderService.js';
import {
  ensureBuiltinProviderProfiles,
  listProviderProfiles,
  type ProviderCommandProfileRow,
  updateProviderRuntimeState,
} from '../services/providerProfileService.js';
import type {
  AgentExecutionResult,
  AgentRunOptions,
  CliAuthStatus,
  IAgentProviderAdapter,
  IClaudeAdapter,
  ICodexAdapter,
} from './types.js';

export type { AgentProviderId, ProviderDefinition };
export { PROVIDER_DEFINITIONS };

export const VALID_PROVIDER_IDS: AgentProviderId[] = [
  'claude',
  'codex',
  'gemini',
  'antigravity',
  'opencode',
];

export function isCustomProviderId(value: string): boolean {
  return /^custom_[a-z0-9_-]+$/.test(value);
}

export function normalizeProviderId(
  value: string | null | undefined,
  fallback: AgentProviderId,
): string {
  const v = (value || '').trim().toLowerCase();
  if (VALID_PROVIDER_IDS.includes(v as AgentProviderId) || isCustomProviderId(v)) {
    return v;
  }
  return fallback;
}

class SchemaFallbackWrapper implements IAgentProviderAdapter {
  constructor(private readonly inner: IAgentProviderAdapter) {}

  checkAuthStatus(): Promise<CliAuthStatus> {
    return this.inner.checkAuthStatus();
  }

  async run(options: AgentRunOptions): Promise<AgentExecutionResult> {
    if (!options.jsonSchema && !options.readOnly) {
      return this.inner.run(options);
    }
    const prompt = wrapPromptWithJsonSchemaFallback(
      options.prompt,
      options.jsonSchema,
      options.readOnly,
    );
    const res = await this.inner.run({
      ...options,
      prompt,
      jsonSchema: undefined,
    });
    if (options.jsonSchema && !res.structuredOutput && res.textOutput) {
      res.structuredOutput = extractJsonObjectFromText(res.textOutput);
    }
    return res;
  }
}

export interface ProviderHealthEntry {
  id: string;
  displayName: string;
  binary: string;
  loginCommand: string;
  logoutCommand: string | null;
  installCommand: string | null;
  installNote: string;
  apiKeyHint: string;
  docsUrl: string;
  isCustom?: boolean;
  commandTemplate?: string;
  promptMode?: 'stdin' | 'arg';
  profile?: ProviderCommandProfileRow | null;
  capabilities: ProviderDefinition['capabilities'];
  defaultModels: ProviderDefinition['defaultModels'];
  status: CliAuthStatus;
}

export class AgentProviderRegistry {
  private readonly adapters: Record<AgentProviderId, IAgentProviderAdapter>;

  constructor(claude: IClaudeAdapter, codex: ICodexAdapter) {
    this.adapters = {
      claude,
      codex: new SchemaFallbackWrapper(codex),
      gemini: new GenericCliAdapter(PROVIDER_DEFINITIONS.gemini),
      antigravity: new GenericCliAdapter(PROVIDER_DEFINITIONS.antigravity),
      opencode: new GenericCliAdapter(PROVIDER_DEFINITIONS.opencode),
    };
  }

  getAdapter(id: AgentProviderId): IAgentProviderAdapter {
    return this.adapters[id] || this.adapters.claude;
  }

  async getAdapterAsync(id: string): Promise<IAgentProviderAdapter> {
    if (VALID_PROVIDER_IDS.includes(id as AgentProviderId)) {
      return this.adapters[id as AgentProviderId];
    }
    if (isCustomProviderId(id)) {
      const row = await getCustomProvider(id);
      if (row) return new CustomCliAdapter(row);
    }
    return this.adapters.claude;
  }

  async checkAllHealth(): Promise<ProviderHealthEntry[]> {
    await ensureBuiltinProviderProfiles();
    const profileRows = await listProviderProfiles();
    const profileMap = new Map(profileRows.map((r) => [r.provider_id, r]));

    const builtIn = await Promise.all(
      VALID_PROVIDER_IDS.map(async (id) => {
        const def = PROVIDER_DEFINITIONS[id];
        const spec = PROVIDER_INSTALL_SPECS[id];
        const profile = profileMap.get(id) ?? null;
        const status = await this.adapters[id].checkAuthStatus();
        await updateProviderRuntimeState(id, {
          version: status.available ? status.version : null,
          isAuthenticated: status.available && status.authenticated,
          authMethod: status.method,
        });
        return {
          id,
          displayName: profile?.display_name || def.displayName,
          binary: profile?.binary || def.binary,
          loginCommand: profile?.login_cmd || def.loginCommand,
          logoutCommand: profile?.logout_cmd ?? null,
          installCommand: profile?.install_cmd ?? spec.installCommand,
          installNote: spec.installNote,
          apiKeyHint: def.apiKeyHint,
          docsUrl: def.docsUrl,
          isCustom: false,
          profile,
          capabilities: def.capabilities,
          defaultModels: def.defaultModels,
          status,
        };
      }),
    );

    const customRows = await listCustomProviders();
    const customEntries = await Promise.all(
      customRows.map(async (row) => {
        const adapter = new CustomCliAdapter(row);
        const status = await adapter.checkAuthStatus();
        const profile = profileMap.get(row.id) ?? null;
        await updateProviderRuntimeState(row.id, {
          version: status.available ? status.version : null,
          isAuthenticated: status.available && status.authenticated,
          authMethod: status.method,
        });
        return {
          id: row.id,
          displayName: profile?.display_name || row.display_name,
          binary: profile?.binary || row.binary,
          loginCommand: profile?.login_cmd || row.login_command || row.binary,
          logoutCommand: profile?.logout_cmd ?? null,
          installCommand: profile?.install_cmd ?? row.install_command,
          installNote: row.install_command ? `Custom install: ${row.install_command}` : 'Custom CLI',
          apiKeyHint: `Custom CLI command: ${profile?.run_headless_template || row.command_template}`,
          docsUrl: '',
          isCustom: true,
          commandTemplate: profile?.run_headless_template || row.command_template,
          promptMode: (profile?.prompt_mode as 'stdin' | 'arg') || row.prompt_mode,
          profile,
          capabilities: {
            supportsSessionResume: Boolean(profile?.resume_session_template),
            supportsNativeJsonSchema: Boolean(profile?.run_json_schema_template),
            supportsReadOnly: Boolean(profile?.run_readonly_template),
            supportsEffort: false,
          },
          defaultModels: [{ id: '', label: 'Default' }],
          status,
        };
      }),
    );

    return [...builtIn, ...customEntries];
  }

  async findFirstAuthenticatedAdapter(excludeProviderId?: string): Promise<{
    providerId: string;
    adapter: IAgentProviderAdapter;
  } | null> {
    const ordered = excludeProviderId
      ? [
          ...VALID_PROVIDER_IDS.filter((id) => id !== excludeProviderId),
          ...VALID_PROVIDER_IDS.filter((id) => id === excludeProviderId),
        ]
      : VALID_PROVIDER_IDS;
    for (const id of ordered) {
      const adapter = this.adapters[id];
      const status = await adapter.checkAuthStatus();
      if (status.available && status.authenticated) {
        return { providerId: id, adapter };
      }
    }
    return null;
  }
}
