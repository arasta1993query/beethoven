-- Migration 020: Admin-configured Custom CLI Providers

CREATE TABLE IF NOT EXISTS custom_cli_providers (
  id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  binary TEXT NOT NULL,
  command_template TEXT NOT NULL,
  prompt_mode TEXT NOT NULL DEFAULT 'stdin' CHECK (prompt_mode IN ('stdin', 'arg')),
  version_command TEXT NOT NULL DEFAULT '',
  login_command TEXT NOT NULL DEFAULT '',
  install_command TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
