import {
  type AgentProviderId,
  GenericCliAdapter,
  PROVIDER_DEFINITIONS,
  type ProviderDefinition,
  extractJsonObjectFromText,
  wrapPromptWithJsonSchemaFallback,
} from './genericCliAdapter.js';
import { PROVIDER_INSTALL_SPECS } from '../services/providerSetupService.js';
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

export function normalizeProviderId(
  value: string | null | undefined,
  fallback: AgentProviderId,
): AgentProviderId {
  const v = (value || '').trim().toLowerCase() as AgentProviderId;
  return VALID_PROVIDER_IDS.includes(v) ? v : fallback;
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
  id: AgentProviderId;
  displayName: string;
  binary: string;
  loginCommand: string;
  installCommand: string | null;
  installNote: string;
  apiKeyHint: string;
  docsUrl: string;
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

  async checkAllHealth(): Promise<ProviderHealthEntry[]> {
    const entries = await Promise.all(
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
          capabilities: def.capabilities,
          defaultModels: def.defaultModels,
          status,
        };
      }),
    );
    return entries;
  }
}
