export interface UsageMetrics {
  modelUsed: string | null;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  totalTokens: number;
  costUsd: number;
}

// Approximate equivalent API list pricing ($ per 1M tokens) for estimating Codex/fallback cost
function estimateCodexCostUsd(
  model: string | null,
  inputTokens: number,
  cachedTokens: number,
  outputTokens: number,
): number {
  const m = (model || '').toLowerCase();
  const uncachedInput = Math.max(0, inputTokens - cachedTokens);
  // Reasonable tier defaults for GPT-5/6 Codex family
  let inPerM = 2.5;
  let cachedPerM = 0.25;
  let outPerM = 10.0;
  if (m.includes('luna') || m.includes('mini')) {
    inPerM = 0.6;
    cachedPerM = 0.06;
    outPerM = 2.4;
  } else if (m.includes('astra') || m.includes('pro')) {
    inPerM = 5.0;
    cachedPerM = 0.5;
    outPerM = 20.0;
  }
  const cost =
    (uncachedInput * inPerM + cachedTokens * cachedPerM + outputTokens * outPerM) / 1_000_000;
  return Number(cost.toFixed(6));
}

export function extractUsageMetrics(
  agentType: 'claude' | 'codex',
  rawStdout: string,
  requestedModel?: string | null,
): UsageMetrics {
  const fallbackModel = requestedModel || (agentType === 'claude' ? 'claude-default' : 'codex-default');
  if (!rawStdout) {
    return {
      modelUsed: fallbackModel,
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      totalTokens: 0,
      costUsd: 0,
    };
  }

  const lines = rawStdout.trim().split('\n');

  if (agentType === 'claude') {
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i].trim();
      if (!line.startsWith('{')) continue;
      try {
        const obj = JSON.parse(line) as Record<string, any>;
        if (obj.type === 'result' || obj.usage || obj.modelUsage) {
          let modelUsed = fallbackModel;
          if (obj.modelUsage && typeof obj.modelUsage === 'object') {
            const keys = Object.keys(obj.modelUsage);
            if (keys.length > 0) modelUsed = keys[0];
          }
          const u = obj.usage || {};
          const inputTokens = Number(u.input_tokens || 0) + Number(u.cache_creation_input_tokens || 0);
          const cachedTokens = Number(u.cache_read_input_tokens || 0);
          const outputTokens = Number(u.output_tokens || 0);
          const totalTokens = inputTokens + cachedTokens + outputTokens;
          const costUsd = typeof obj.total_cost_usd === 'number' ? Number(obj.total_cost_usd.toFixed(6)) : 0;
          return { modelUsed, inputTokens, outputTokens, cachedTokens, totalTokens, costUsd };
        }
      } catch {
        // continue
      }
    }
  } else {
    // Codex CLI: sum all turn.completed usage events in JSONL stream
    let inputTokens = 0;
    let cachedTokens = 0;
    let outputTokens = 0;
    for (const raw of lines) {
      const line = raw.trim();
      if (!line.startsWith('{')) continue;
      try {
        const obj = JSON.parse(line) as Record<string, any>;
        if (obj.type === 'turn.completed' && obj.usage) {
          inputTokens += Number(obj.usage.input_tokens || 0);
          cachedTokens += Number(obj.usage.cached_input_tokens || 0);
          outputTokens += Number(obj.usage.output_tokens || 0);
        }
      } catch {
        // continue
      }
    }
    const totalTokens = inputTokens + outputTokens;
    const costUsd = estimateCodexCostUsd(fallbackModel, inputTokens, cachedTokens, outputTokens);
    return {
      modelUsed: fallbackModel,
      inputTokens,
      outputTokens,
      cachedTokens,
      totalTokens,
      costUsd,
    };
  }

  return {
    modelUsed: fallbackModel,
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    totalTokens: 0,
    costUsd: 0,
  };
}
