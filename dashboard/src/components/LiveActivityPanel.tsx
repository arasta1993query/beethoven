import { useEffect, useRef, useState } from 'react';

export interface ActivityItem {
  id: string;
  timestamp: string;
  agent: 'claude' | 'codex' | 'system';
  kind: 'thinking' | 'tool' | 'command' | 'file' | 'message' | 'state' | 'error';
  title: string;
  detail?: string;
}

export function parseAgentChunk(
  agent: 'claude' | 'codex',
  chunk: string,
  timestamp: string,
): ActivityItem[] {
  const items: ActivityItem[] = [];
  const lines = chunk.split('\n').map((l) => l.trim()).filter(Boolean);

  for (const line of lines) {
    let parsed: any = null;
    if (line.startsWith('{') && line.endsWith('}')) {
      try {
        parsed = JSON.parse(line);
      } catch {
        parsed = null;
      }
    }

    if (!parsed) {
      if (line.length > 2) {
        items.push({
          id: `${Date.now()}-${Math.random()}`,
          timestamp,
          agent,
          kind: 'message',
          title: line.slice(0, 140),
          detail: line.length > 140 ? line : undefined,
        });
      }
      continue;
    }

    // --- Codex CLI --json JSONL events ---
    if (agent === 'codex') {
      const t = parsed.type;
      if (t === 'thread.started') {
        items.push({
          id: `${Date.now()}-${Math.random()}`,
          timestamp,
          agent,
          kind: 'state',
          title: `Codex session started (${parsed.thread_id || ''})`,
        });
      } else if (t === 'item.started' || t === 'item.completed') {
        const item = parsed.item || {};
        if (item.type === 'reasoning') {
          items.push({
            id: `${Date.now()}-${Math.random()}`,
            timestamp,
            agent,
            kind: 'thinking',
            title: 'Reasoning',
            detail: item.text || '',
          });
        } else if (item.type === 'command_execution') {
          items.push({
            id: `${Date.now()}-${Math.random()}`,
            timestamp,
            agent,
            kind: 'command',
            title: `$ ${item.command || 'shell command'}${item.status ? ` [${item.status}]` : ''}`,
            detail: item.aggregated_output ? String(item.aggregated_output).slice(-1200) : undefined,
          });
        } else if (item.type === 'file_change') {
          const changes = Array.isArray(item.changes)
            ? item.changes.map((c: any) => `${c.kind || 'edit'} ${c.path || ''}`).join('\n')
            : '';
          items.push({
            id: `${Date.now()}-${Math.random()}`,
            timestamp,
            agent,
            kind: 'file',
            title: `File changes (${Array.isArray(item.changes) ? item.changes.length : 1})`,
            detail: changes,
          });
        } else if (item.type === 'agent_message' && item.text) {
          items.push({
            id: `${Date.now()}-${Math.random()}`,
            timestamp,
            agent,
            kind: 'message',
            title: 'Codex response',
            detail: item.text,
          });
        }
      } else if (t === 'turn.completed') {
        items.push({
          id: `${Date.now()}-${Math.random()}`,
          timestamp,
          agent,
          kind: 'state',
          title: 'Codex turn completed',
        });
      }
      continue;
    }

    // --- Claude Code CLI --output-format stream-json / json events ---
    if (agent === 'claude') {
      if (parsed.type === 'assistant' && parsed.message?.content) {
        const blocks = Array.isArray(parsed.message.content) ? parsed.message.content : [];
        for (const b of blocks) {
          if (b.type === 'thinking' && b.thinking) {
            items.push({
              id: `${Date.now()}-${Math.random()}`,
              timestamp,
              agent,
              kind: 'thinking',
              title: 'Claude thinking',
              detail: b.thinking.slice(0, 1500),
            });
          } else if (b.type === 'tool_use') {
            const inputPreview = b.input ? JSON.stringify(b.input).slice(0, 400) : '';
            items.push({
              id: `${Date.now()}-${Math.random()}`,
              timestamp,
              agent,
              kind: 'tool',
              title: `Tool: ${b.name}`,
              detail: inputPreview,
            });
          } else if (b.type === 'text' && b.text) {
            items.push({
              id: `${Date.now()}-${Math.random()}`,
              timestamp,
              agent,
              kind: 'message',
              title: 'Claude output',
              detail: b.text.slice(0, 1500),
            });
          }
        }
      } else if (parsed.type === 'result') {
        items.push({
          id: `${Date.now()}-${Math.random()}`,
          timestamp,
          agent,
          kind: parsed.is_error ? 'error' : 'state',
          title: parsed.is_error
            ? 'Claude execution error'
            : `Claude finished (${Math.round((parsed.duration_ms || 0) / 1000)}s)`,
          detail: typeof parsed.result === 'string' ? parsed.result.slice(0, 1000) : undefined,
        });
      }
    }
  }

  return items;
}

interface LiveActivityPanelProps {
  open: boolean;
  onClose: () => void;
  items: ActivityItem[];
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
  }, [items.length, open]);

  if (!open) return null;

  const filtered = filter === 'all' ? items : items.filter((i) => i.agent === filter);

  return (
    <div
      style={{
        position: 'fixed',
        top: 56,
        right: 0,
        bottom: 0,
        width: 'min(560px, 95vw)',
        background: '#0d1117',
        borderLeft: '1px solid #30363d',
        zIndex: 60,
        display: 'flex',
        flexDirection: 'column',
        boxShadow: '-8px 0 28px rgba(0,0,0,0.6)',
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
            return (
              <div key={proc.executionId} className="row" style={{ justifyContent: 'space-between', fontSize: 12 }}>
                <div>
                  <span className="spinner" />
                  <strong>Active Process</strong>{' '}
                  <span className="muted">PID {proc.pid}</span>
                </div>
                <span className="badge purple">{elapsed}s running</span>
              </div>
            );
          })}
        </div>
      )}

      <div style={{ flex: 1, overflowY: 'auto', padding: 14 }}>
        {filtered.length === 0 ? (
          <div className="muted" style={{ textAlign: 'center', marginTop: 40 }}>
            {activeProcesses.length > 0
              ? 'Agent is working... streaming steps will appear here as they arrive.'
              : 'No live activity captured yet. Events appear here automatically while Claude or Codex runs.'}
          </div>
        ) : (
          filtered.map((item) => (
            <div
              key={item.id}
              className="card"
              style={{
                padding: '9px 12px',
                marginBottom: 8,
                background: item.kind === 'thinking' ? '#131622' : '#161b22',
                borderColor:
                  item.kind === 'error'
                    ? '#f85149'
                    : item.kind === 'command'
                      ? '#388bfd'
                      : item.kind === 'file'
                        ? '#3fb950'
                        : '#30363d',
              }}
            >
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 4 }}>
                <div style={{ fontSize: 13 }}>
                  <span style={{ marginRight: 6 }}>{KIND_ICON[item.kind]}</span>
                  <span className={`badge ${item.agent === 'claude' ? 'purple' : item.agent === 'codex' ? 'info' : 'ok'}`} style={{ marginRight: 6 }}>
                    {item.agent}
                  </span>
                  <strong>{item.title}</strong>
                </div>
                <span className="muted" style={{ fontSize: 11 }}>
                  {new Date(item.timestamp).toLocaleTimeString()}
                </span>
              </div>
              {item.detail && (
                <pre dir="auto" style={{ margin: '6px 0 0', maxHeight: 220, fontSize: 11 }}>
                  {item.detail}
                </pre>
              )}
            </div>
          ))
        )}
        <div ref={endRef} />
      </div>
    </div>
  );
}
