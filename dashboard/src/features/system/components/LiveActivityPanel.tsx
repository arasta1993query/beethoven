import { useEffect, useRef, useState } from 'react';

export interface ActivityItem {
  id: string;
  itemKey?: string; // Stable ID from Codex item.id or Claude tool_use id for in-place updates
  executionId?: string;
  taskKey?: string;
  timestamp: string;
  agent: 'claude' | 'codex' | 'system';
  kind: 'thinking' | 'tool' | 'command' | 'file' | 'message' | 'state' | 'error';
  status?: 'running' | 'done' | 'error';
  title: string;
  detail?: string;
}

export function mergeActivityItems(
  prev: ActivityItem[],
  incoming: ActivityItem[],
): ActivityItem[] {
  const next = [...prev];
  for (const item of incoming) {
    if (item.itemKey) {
      const idx = next.findIndex((x) => x.itemKey === item.itemKey);
      if (idx >= 0) {
        const wasRunning = next[idx].status === 'running';
        const updated = {
          ...next[idx],
          ...item,
          detail: item.detail ?? next[idx].detail,
        };
        if (wasRunning && item.status !== 'running') {
          // Move newly finished item to the end of completed history so it stays right where it finished
          next.splice(idx, 1);
          next.push(updated);
        } else {
          next[idx] = updated;
        }
        continue;
      }
    }
    next.push(item);
  }
  return next.slice(-250);
}

export function parseAgentLine(
  agent: 'claude' | 'codex',
  line: string,
  timestamp: string,
  executionId = 'default',
): ActivityItem[] {
  const trimmed = line.trim();
  if (!trimmed) return [];

  let parsed: any = null;
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      parsed = null;
    }
  }

  if (!parsed) {
    if (trimmed.length > 2) {
      return [
        {
          id: `${Date.now()}-${Math.random()}`,
          timestamp,
          agent,
          kind: 'message',
          status: 'done',
          title: trimmed.slice(0, 140),
          detail: trimmed.length > 140 ? trimmed : undefined,
        },
      ];
    }
    return [];
  }

  // --- Codex CLI --json JSONL events ---
  if (agent === 'codex') {
    const t = parsed.type;
    if (t === 'thread.started') {
      return [
        {
          id: `${Date.now()}-${Math.random()}`,
          timestamp,
          agent,
          kind: 'state',
          status: 'done',
          title: `Codex session started (${parsed.thread_id || ''})`,
        },
      ];
    }
    if (t === 'turn.started') {
      return [
        {
          id: `${Date.now()}-${Math.random()}`,
          itemKey: `codex-thinking-${executionId}`,
          timestamp,
          agent,
          kind: 'thinking',
          status: 'running',
          title: 'Codex is thinking...',
        },
      ];
    }
    if (t === 'item.started' || t === 'item.updated' || t === 'item.completed') {
      const item = parsed.item || {};
      const isRunning = t !== 'item.completed' && item.status !== 'completed';
      const isError =
        item.status === 'failed' ||
        (typeof item.exit_code === 'number' && item.exit_code !== 0);
      const itemKey = item.id ? `codex-${executionId}-${item.id}` : undefined;

      if (item.type === 'reasoning') {
        return [
          {
            id: `${Date.now()}-${Math.random()}`,
            itemKey,
            timestamp,
            agent,
            kind: 'thinking',
            status: isRunning ? 'running' : 'done',
            title: isRunning ? 'Thinking...' : 'Thought',
            detail: item.text || '',
          },
        ];
      }
      if (item.type === 'command_execution') {
        const exitLabel =
          !isRunning && typeof item.exit_code === 'number'
            ? item.exit_code === 0
              ? ' ✓'
              : ` ✗ exit ${item.exit_code}`
            : '';
        return [
          {
            id: `${Date.now()}-${Math.random()}`,
            itemKey,
            timestamp,
            agent,
            kind: 'command',
            status: isRunning ? 'running' : isError ? 'error' : 'done',
            title: `$ ${item.command || 'shell command'}${exitLabel}`,
            detail: item.aggregated_output
              ? String(item.aggregated_output).slice(-2000)
              : undefined,
          },
        ];
      }
      if (item.type === 'file_change') {
        const changes = Array.isArray(item.changes)
          ? item.changes.map((c: any) => `${c.kind || 'edit'} ${c.path || ''}`).join('\n')
          : '';
        return [
          {
            id: `${Date.now()}-${Math.random()}`,
            itemKey,
            timestamp,
            agent,
            kind: 'file',
            status: isRunning ? 'running' : 'done',
            title: isRunning
              ? 'Editing files...'
              : `File changes (${Array.isArray(item.changes) ? item.changes.length : 1})`,
            detail: changes,
          },
        ];
      }
      if (item.type === 'agent_message' && item.text) {
        return [
          {
            id: `${Date.now()}-${Math.random()}`,
            itemKey,
            timestamp,
            agent,
            kind: 'message',
            status: isRunning ? 'running' : 'done',
            title: 'Codex response',
            detail: item.text,
          },
        ];
      }
    }
    if (t === 'turn.completed') {
      const u = parsed.usage || {};
      const inK = typeof u.input_tokens === 'number' ? `${Math.round(u.input_tokens / 1000)}k` : '';
      const outK = typeof u.output_tokens === 'number' ? `${Math.round(u.output_tokens / 1000)}k` : '';
      const usageNote = inK || outK ? ` (in: ${inK || '0'}, out: ${outK || '0'})` : '';
      return [
        {
          id: `${Date.now()}-${Math.random()}`,
          itemKey: `codex-thinking-${executionId}`,
          timestamp,
          agent,
          kind: 'state',
          status: 'done',
          title: `Codex turn completed${usageNote}`,
        },
      ];
    }
    return [];
  }

  // --- Claude Code CLI --output-format stream-json events ---
  if (agent === 'claude') {
    const out: ActivityItem[] = [];
    if (parsed.type === 'stream_progress') {
      const kb = ((Number(parsed.bytes) || 0) / 1024).toFixed(1);
      const tok = Number(parsed.approxTokens) || 0;
      const tokLabel = tok >= 1000 ? `~${(tok / 1000).toFixed(1)}k tok` : tok > 0 ? `~${tok} tok` : '';
      const meta = [ `${kb} KB`, tokLabel ].filter(Boolean).join(' · ');
      const toolName = typeof parsed.toolName === 'string' && parsed.toolName ? parsed.toolName : 'StructuredOutput';
      const kindLabel =
        parsed.kind === 'structured_json'
          ? `Generating ${toolName}... (${meta})`
          : parsed.kind === 'thinking'
            ? `Claude is thinking... (${meta})`
            : `Claude is writing... (${meta})`;
      const preview = typeof parsed.preview === 'string' && parsed.preview.trim() ? parsed.preview : undefined;
      out.push({
        id: `${Date.now()}-${Math.random()}`,
        itemKey: `claude-stream-${executionId}`,
        timestamp,
        agent,
        kind:
          parsed.kind === 'thinking'
            ? 'thinking'
            : parsed.kind === 'structured_json'
              ? 'tool'
              : 'message',
        status: 'running',
        title: kindLabel,
        detail: preview,
      });
      return out;
    }
    if (parsed.type === 'assistant' && parsed.message?.content) {
      const blocks = Array.isArray(parsed.message.content) ? parsed.message.content : [];
      for (const b of blocks) {
        if (b.type === 'thinking' && b.thinking) {
          out.push({
            id: `${Date.now()}-${Math.random()}`,
            timestamp,
            agent,
            kind: 'thinking',
            status: 'done',
            title: 'Claude thinking',
            detail: b.thinking.slice(0, 1500),
          });
        } else if (b.type === 'tool_use') {
          const inputPreview = b.input ? JSON.stringify(b.input).slice(0, 400) : '';
          out.push({
            id: `${Date.now()}-${Math.random()}`,
            itemKey: b.id ? `claude-tool-${b.id}` : undefined,
            timestamp,
            agent,
            kind: 'tool',
            status: 'running',
            title: `Tool: ${b.name}`,
            detail: inputPreview,
          });
        } else if (b.type === 'text' && b.text) {
          out.push({
            id: `${Date.now()}-${Math.random()}`,
            timestamp,
            agent,
            kind: 'message',
            status: 'done',
            title: 'Claude output',
            detail: b.text.slice(0, 1500),
          });
        }
      }
    } else if (parsed.type === 'user' && parsed.message?.content) {
      // Mark Claude tool_use as completed when tool_result arrives
      const blocks = Array.isArray(parsed.message.content) ? parsed.message.content : [];
      for (const b of blocks) {
        if (b.type === 'tool_result' && b.tool_use_id) {
          out.push({
            id: `${Date.now()}-${Math.random()}`,
            itemKey: `claude-tool-${b.tool_use_id}`,
            timestamp,
            agent,
            kind: 'tool',
            status: b.is_error ? 'error' : 'done',
            title: b.is_error ? 'Tool failed' : 'Tool completed ✓',
          });
        }
      }
    } else if (parsed.type === 'result') {
      out.push({
        id: `${Date.now()}-${Math.random()}`,
        itemKey: `claude-stream-${executionId}`,
        timestamp,
        agent,
        kind: parsed.is_error ? 'error' : 'state',
        status: parsed.is_error ? 'error' : 'done',
        title: parsed.is_error
          ? 'Claude execution error'
          : `Claude finished (${Math.round((parsed.duration_ms || 0) / 1000)}s)`,
        detail: typeof parsed.result === 'string' ? parsed.result.slice(0, 1000) : undefined,
      });
    }
    return out;
  }

  return [];
}

interface LiveActivityPanelProps {
  open: boolean;
  onClose: () => void;
  items: ActivityItem[];
  taskKeyById?: Record<string, string>;
  activeProcesses: Array<{
    executionId: string;
    taskId?: string;
    projectId: string;
    pid: number;
    startedAt: number;
  }>;
  onClear: () => void;
}

const KIND_ICON: Record<ActivityItem['kind'], string> = {
  thinking: '🧠',
  tool: '🔧',
  command: '💻',
  file: '📝',
  message: '💬',
  state: '⚡',
  error: '❌',
};

export function LiveActivityPanel({
  open,
  onClose,
  items,
  taskKeyById = {},
  activeProcesses,
  onClear,
}: LiveActivityPanelProps) {
  const [filter, setFilter] = useState<'all' | 'claude' | 'codex'>('all');
  const [now, setNow] = useState(Date.now());
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [open]);

  useEffect(() => {
    if (open) {
      endRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [items, open]);

  if (!open) return null;

  const filtered = filter === 'all' ? items : items.filter((i) => i.agent === filter);
  const activeExecIds = new Set(activeProcesses.map((p) => p.executionId));
  // Treat verification commands (`verify:...`) as actively running while status === 'running'
  // even when no LLM agent process is alive, so they stay pinned at the bottom with a loading tag
  // and jump up into completed history once finished.
  const isVerificationRunning = (i: ActivityItem) =>
    i.status === 'running' && Boolean(i.itemKey?.startsWith('verify:'));
  const isEffectivelyRunning = (i: ActivityItem) =>
    isVerificationRunning(i) ||
    (i.status === 'running' &&
      activeProcesses.length > 0 &&
      (!i.executionId || activeExecIds.has(i.executionId)));

  // Keep completed/settled items above, and pin active loading (running) items at the very bottom
  const completedItems = filtered.filter((i) => !isEffectivelyRunning(i));
  const runningItems = filtered.filter((i) => isEffectivelyRunning(i));
  const orderedItems = [...completedItems, ...runningItems];
  const hasRunningCard = runningItems.length > 0;

  return (
    <div
      style={{
        position: 'fixed',
        top: 56,
        right: 0,
        bottom: 0,
        width: 'min(580px, 95vw)',
        background: '#0d1117',
        borderLeft: '1px solid #30363d',
        zIndex: 60,
        display: 'flex',
        flexDirection: 'column',
        boxShadow: '-8px 0 28px rgba(0,0,0,0.65)',
      }}
    >
      <div
        className="row"
        style={{
          justifyContent: 'space-between',
          padding: '12px 16px',
          background: '#161b22',
          borderBottom: '1px solid #30363d',
        }}
      >
        <div>
          <strong>Live Agent Activity</strong>
          <span className="muted" style={{ marginLeft: 8 }}>
            {activeProcesses.length} active
          </span>
        </div>
        <div className="row" style={{ gap: 6 }}>
          <button className={filter === 'all' ? 'primary' : ''} onClick={() => setFilter('all')}>
            All
          </button>
          <button className={filter === 'claude' ? 'primary' : ''} onClick={() => setFilter('claude')}>
            Claude
          </button>
          <button className={filter === 'codex' ? 'primary' : ''} onClick={() => setFilter('codex')}>
            Codex
          </button>
          <button onClick={onClear}>Clear</button>
          <button onClick={onClose}>✕</button>
        </div>
      </div>

      {activeProcesses.length > 0 && (
        <div style={{ padding: '10px 14px', background: '#151226', borderBottom: '1px solid #30363d' }}>
          {activeProcesses.map((proc) => {
            const elapsed = Math.max(0, Math.floor((now - proc.startedAt) / 1000));
            const procTaskKey = proc.taskId ? taskKeyById[proc.taskId] : undefined;
            return (
              <div key={proc.executionId} className="row" style={{ justifyContent: 'space-between', fontSize: 12 }}>
                <div>
                  <span className="spinner" />
                  <strong>{procTaskKey ? `[${procTaskKey}] Active Agent` : 'Active Agent Process'}</strong>{' '}
                  <span className="muted">PID {proc.pid}</span>
                </div>
                <span className="badge purple">{elapsed}s</span>
              </div>
            );
          })}
        </div>
      )}

      <div style={{ flex: 1, overflowY: 'auto', overflowX: 'hidden', padding: 14 }}>
        {filtered.length === 0 && activeProcesses.length === 0 ? (
          <div className="muted" style={{ textAlign: 'center', marginTop: 40 }}>
            No live activity captured yet. Events appear here automatically while Claude or Codex runs.
          </div>
        ) : (
          orderedItems.map((item) => {
            const itemRunning = isEffectivelyRunning(item);
            return (
            <div
              key={item.id}
              className="card"
              style={{
                padding: '9px 12px',
                marginBottom: 8,
                minWidth: 0,
                maxWidth: '100%',
                overflow: 'hidden',
                background:
                  itemRunning
                    ? '#151226'
                    : item.kind === 'thinking'
                      ? '#131622'
                      : '#161b22',
                borderColor:
                  item.status === 'error' || item.kind === 'error'
                    ? '#f85149'
                    : itemRunning
                      ? '#bc8cff'
                      : item.kind === 'command'
                        ? '#388bfd'
                        : item.kind === 'file'
                          ? '#3fb950'
                          : '#30363d',
              }}
            >
              <div
                className="row"
                style={{
                  justifyContent: 'space-between',
                  alignItems: 'flex-start',
                  marginBottom: 4,
                  minWidth: 0,
                  flexWrap: 'nowrap',
                }}
              >
                <div
                  style={{
                    fontSize: 13,
                    minWidth: 0,
                    flex: 1,
                    whiteSpace: 'pre-wrap',
                    overflowWrap: 'anywhere',
                    wordBreak: 'break-word',
                  }}
                >
                  {itemRunning ? (
                    <span className="spinner" />
                  ) : (
                    <span style={{ marginRight: 6 }}>{KIND_ICON[item.kind]}</span>
                  )}
                  <span
                    className={`badge ${item.agent === 'claude' ? 'purple' : item.agent === 'codex' ? 'info' : 'ok'}`}
                    style={{ marginRight: 6 }}
                  >
                    {item.agent}
                  </span>
                  {item.taskKey && (
                    <span
                      className="badge"
                      style={{
                        marginRight: 6,
                        background: '#21262d',
                        color: '#c9d1d9',
                        fontSize: 10,
                      }}
                    >
                      {item.taskKey}
                    </span>
                  )}
                  <strong>{item.title}</strong>
                </div>
                <span className="muted" style={{ fontSize: 11, flexShrink: 0, marginLeft: 8 }}>
                  {itemRunning ? (
                    <span className="badge purple" style={{ fontSize: 10 }}>
                      {isVerificationRunning(item) ? '⏳ verifying...' : '⏳ running...'}
                    </span>
                  ) : (
                    new Date(item.timestamp).toLocaleTimeString()
                  )}
                </span>
              </div>
              {item.detail && (
                <pre
                  dir="auto"
                  style={{
                    margin: '6px 0 0',
                    maxHeight: 240,
                    fontSize: 11,
                    whiteSpace: 'pre-wrap',
                    overflowWrap: 'anywhere',
                    wordBreak: 'break-word',
                    overflowX: 'hidden',
                  }}
                >
                  {item.detail}
                </pre>
              )}
            </div>
          );
          })
        )}

        {activeProcesses.length > 0 && !hasRunningCard && (
          <div
            className="card"
            style={{
              padding: '9px 12px',
              background: '#151226',
              borderColor: '#bc8cff',
            }}
          >
            <span className="spinner" />
            <strong>🧠 Agent is thinking / working...</strong>
            <span className="muted" style={{ marginLeft: 8 }}>
              Waiting for next command or output
            </span>
          </div>
        )}
        <div ref={endRef} />
      </div>
    </div>
  );
}
