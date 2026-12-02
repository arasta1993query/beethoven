import { useCallback, useEffect, useRef, useState } from 'react';
import {
  type ActivityItem,
  mergeActivityItems,
  parseAgentLine,
} from '../components/LiveActivityPanel';

const STORAGE_KEY = 'beethoven_live_activity';

export function useLiveActivityStream() {
  const [liveLogs, setLiveLogs] = useState<string[]>([]);
  const [activityItems, setActivityItems] = useState<ActivityItem[]>(() => {
    try {
      const saved = sessionStorage.getItem(STORAGE_KEY);
      return saved ? (JSON.parse(saved) as ActivityItem[]) : [];
    } catch {
      return [];
    }
  });
  const [activityOpen, setActivityOpen] = useState(false);

  const streamLineBufRef = useRef<Record<string, string>>({});
  const taskKeyByIdRef = useRef<Record<string, string>>({});

  const syncTaskKeys = useCallback((tasks: any[] | undefined) => {
    const map: Record<string, string> = {};
    for (const t of tasks || []) {
      if (t.id && t.task_key) map[t.id] = t.task_key;
    }
    taskKeyByIdRef.current = map;
  }, []);

  useEffect(() => {
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(activityItems.slice(-200)));
    } catch {
      // ignore quota errors
    }
  }, [activityItems]);

  const handleLiveEvent = useCallback(
    (evt: Record<string, unknown>, onStateEvent?: () => void) => {
      const ts = (evt.timestamp as string) || new Date().toISOString();
      if (evt.type === 'agent.output') {
        const payload = evt.payload as { agentType?: 'claude' | 'codex'; chunk?: string };
        const agent = payload.agentType || 'claude';
        const execId = (evt.executionId as string) || 'default';
        const execKey = `${execId}:${agent}`;
        const combined = (streamLineBufRef.current[execKey] || '') + (payload.chunk || '');
        const lines = combined.split('\n');
        streamLineBufRef.current[execKey] = lines.pop() ?? '';

        setLiveLogs((prev) => [...prev.slice(-150), `[${agent}] ${payload.chunk || ''}`]);
        const taskKey = evt.taskId ? taskKeyByIdRef.current[String(evt.taskId)] : undefined;
        const incoming: ActivityItem[] = [];
        for (const line of lines) {
          for (const parsedItem of parseAgentLine(agent, line, ts, execId)) {
            incoming.push({ ...parsedItem, executionId: execId, ...(taskKey ? { taskKey } : {}) });
          }
        }
        if (incoming.length > 0) {
          setActivityItems((prev) => mergeActivityItems(prev, incoming));
        }
        return;
      }

      if (evt.type === 'verification.command') {
        const p = (evt.payload || {}) as Record<string, unknown>;
        const status = (p.status as 'running' | 'done' | 'error') || 'running';
        const cmd = String(p.command || '');
        const dur = p.durationMs ? `, ${Math.round(Number(p.durationMs) / 1000)}s` : '';
        const suffix =
          status === 'running'
            ? ''
            : status === 'done'
              ? ` ✓ (exit 0${dur})`
              : ` ✗ (exit ${p.exitCode ?? '?'}${dur})`;
        const detail = [p.error ? `Error: ${p.error}` : '', String(p.output || '')]
          .filter(Boolean)
          .join('\n');
        const taskKey =
          (p.taskKey as string | undefined) ||
          (evt.taskId ? taskKeyByIdRef.current[String(evt.taskId)] : undefined);

        setActivityItems((prev) =>
          mergeActivityItems(prev, [
            {
              id: String(p.itemKey || `${Date.now()}`),
              itemKey: String(p.itemKey || ''),
              taskKey,
              timestamp: ts,
              agent: 'system',
              kind: 'command',
              status,
              title: `Verify: $ ${cmd}${suffix}`,
              detail: detail || undefined,
            },
          ]),
        );
        return;
      }

      if (evt.type === 'verification.summary') {
        const p = (evt.payload || {}) as Record<string, unknown>;
        const allPassed = Boolean(p.allPassed);
        const taskKey =
          (p.taskKey as string | undefined) ||
          (evt.taskId ? taskKeyByIdRef.current[String(evt.taskId)] : undefined);
        setActivityItems((prev) => [
          ...prev.slice(-200),
          {
            id: `${Date.now()}-${Math.random()}`,
            taskKey,
            timestamp: ts,
            agent: 'system',
            kind: 'message',
            status: allPassed ? 'done' : 'error',
            title: `Verification Summary → Sent to Claude (${allPassed ? 'ALL PASSED ✓' : 'FAILED ✗'})`,
            detail: String(p.summaryText || ''),
          },
        ]);
        return;
      }

      setLiveLogs((prev) => [
        ...prev.slice(-150),
        `[${evt.type}] ${JSON.stringify(evt.payload)}`,
      ]);
      const p = (evt.payload || {}) as Record<string, unknown>;
      setActivityItems((prev) => [
        ...prev.slice(-200),
        {
          id: `${Date.now()}-${Math.random()}`,
          timestamp: ts,
          agent: (p.agentType as 'claude' | 'codex') || 'system',
          kind: 'state',
          title:
            evt.type === 'task.state'
              ? `Task ${p.fromState || ''} → ${p.toState}: ${p.reason || ''}`
              : evt.type === 'agent.started'
                ? `${String(p.agentType || 'agent').toUpperCase()} started (${p.phase})`
                : evt.type === 'agent.finished'
                  ? `${String(p.agentType || 'agent').toUpperCase()} finished (${p.status}, ${Math.round(Number(p.durationMs || 0) / 1000)}s)`
                  : String(evt.type),
        },
      ]);
      onStateEvent?.();
    },
    [],
  );

  const clearActivity = useCallback(() => {
    setActivityItems([]);
    sessionStorage.removeItem(STORAGE_KEY);
  }, []);

  const clearLiveLogs = useCallback(() => {
    setLiveLogs([]);
  }, []);

  return {
    liveLogs,
    activityItems,
    activityOpen,
    setActivityOpen,
    taskKeyById: taskKeyByIdRef.current,
    syncTaskKeys,
    handleLiveEvent,
    clearActivity,
    clearLiveLogs,
  };
}
