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
  installCommand: string | null;
  installNote: string;
  apiKeyHint: string;
  docsUrl: string;
  isCustom?: boolean;
  commandTemplate?: string;
  promptMode?: 'stdin' | 'arg';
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
    const builtIn = await Promise.all(
      VALID_PROVIDER_IDS.map(async (id) => {
        const def = PROVIDER_DEFINITIONS[id];
        const spec = PROVIDER_INSTALL_SPECS[id];
        const status = await this.adapters[id].checkAuthStatus();
        return {
          id,
          displayName: def.displayName,
          binary: def.binary,
          loginCommand: def.loginCommand,
          installCommand: spec.installCommand,
          installNote: spec.installNote,
          apiKeyHint: def.apiKeyHint,
          docsUrl: def.docsUrl,
          isCustom: false,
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
        return {
          id: row.id,
          displayName: row.display_name,
          binary: row.binary,
          loginCommand: row.login_command || row.binary,
          installCommand: row.install_command,
          installNote: row.install_command ? `Custom install: ${row.install_command}` : 'Custom CLI',
          apiKeyHint: `Custom CLI command: ${row.command_template}`,
          docsUrl: '',
          isCustom: true,
          commandTemplate: row.command_template,
          promptMode: row.prompt_mode,
          capabilities: {
            supportsSessionResume: false,
            supportsNativeJsonSchema: false,
            supportsReadOnly: false,
            supportsEffort: false,
          },
          defaultModels: [{ id: '', label: 'Default' }],
          status,
        };
      }),
    );

    return [...builtIn, ...customEntries];
  }
}
