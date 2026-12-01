# Beethoven Operations Runbook

## Daily Commands

If installed via `./install.sh` or `./setup.sh`, you can run `beethoven` from any directory:

```bash
beethoven status     # Check service state and /api/health
beethoven start      # Start Beethoven (Linux systemd / macOS LaunchAgent / background)
beethoven stop       # Stop Beethoven gracefully
beethoven restart    # Restart Beethoven (auto-recovers interrupted tasks & preserves sessions)
beethoven logs       # Tail live orchestrator stdout/stderr logs
beethoven update     # Pull latest changes, rebuild, migrate, and restart
```

Or run the scripts directly from the Beethoven directory:

```bash
./scripts/start.sh
./scripts/stop.sh
./scripts/restart.sh
./scripts/status.sh
./scripts/logs.sh
./scripts/backup.sh
./scripts/uninstall.sh
```

## Crash & Restart Recovery

Beethoven persists all project states, tasks, worktrees, Codex/Claude session IDs, and quota cooldown timers in SQLite (`data/beethoven.db`). On restart:
- Orphaned `running` executions are marked failed.
- Interrupted tasks are returned to `TASK_READY` (preserving their Git worktree and Codex session ID so they resume where they left off).
- Tasks parked in `REVIEWING` with `awaiting_claude_cooldown = 1` stay parked until Claude's cooldown expires.
- Already-merged branches are reconciled to `COMPLETED` automatically.
