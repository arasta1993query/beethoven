# Beethoven Operational Runbook

## 1. Service Management

### Docker Infrastructure (PostgreSQL, n8n, Dashboard)
```bash
cd /home/alireza/MyProject/Beethoven
docker compose ps
docker compose up -d
docker compose restart dashboard
docker compose logs -f postgres n8n dashboard
```

### Host Orchestrator Daemon (`systemd --user`)
```bash
systemctl --user status beethoven-orchestrator.service
systemctl --user restart beethoven-orchestrator.service
systemctl --user stop beethoven-orchestrator.service
tail -f /home/alireza/MyProject/Beethoven/logs/orchestrator.log
```

## 2. Database Migrations
```bash
cd /home/alireza/MyProject/Beethoven/orchestrator
npm run migrate
```

## 3. Backup & Recovery

### Automated/Manual Backup
```bash
/home/alireza/MyProject/Beethoven/scripts/backup.sh
```
Creates compressed dumps of both `beethoven` and `n8n` PostgreSQL databases in `data/backups/` and retains the latest 14 backups.

### Restore
```bash
systemctl --user stop beethoven-orchestrator.service
/home/alireza/MyProject/Beethoven/scripts/restore.sh /home/alireza/MyProject/Beethoven/data/backups/beethoven-<timestamp>.sql.gz
systemctl --user start beethoven-orchestrator.service
```

### Crash / Restart Recovery
On startup, the orchestrator automatically runs `recoverInterruptedWork()`:
- Marks orphaned `running` executions whose PID is dead as `failed`.
- Releases expired worker leases (`lease_expires_at < NOW()`).
- Returns interrupted tasks to `TASK_READY` while preserving their `codex_session_id` and `worktree_path`.

You can also trigger recovery manually via API:
```bash
curl -X POST http://127.0.0.1:4100/api/system/recover \
  -H "Authorization: Bearer $ORCHESTRATOR_API_TOKEN"
```

## 4. Troubleshooting

| Symptom | Cause | Resolution |
| :--- | :--- | :--- |
| Dashboard shows `Claude: Auth Needed` | Claude Code CLI not logged in | Run `$CLAUDE_CLI_PATH auth login` interactively on the server |
| Dashboard shows `Codex: Auth Needed` | ChatGPT session expired | Run `$CODEX_CLI_PATH login` interactively on the server |
| Project paused with `rate_limit` gate | Agent subscription quota hit | Wait for quota reset, then approve the `rate_limit` gate in Dashboard |
| Task paused with `merge_conflict` | Parallel branch conflicted with `dev_branch` | Resolve conflict in repo, commit, then click Retry in Dashboard |
| `Repository path is outside ALLOWED_REPO_ROOTS` | Path not authorized | Add parent directory to `ALLOWED_REPO_ROOTS` in `.env` and restart orchestrator |
| Dirty working tree error | Uncommitted manual changes in repo | Commit or stash local changes in the target repository |

## 5. Importing n8n Workflows
1. Open `http://127.0.0.1:5678` (via SSH tunnel if remote).
2. Import:
   - `n8n/workflows/beethoven-event-router.json`
   - `n8n/workflows/beethoven-health-recovery.json`
3. Activate both workflows.
