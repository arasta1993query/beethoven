-- Migration 021: Provider Command Profiles (data-driven CLI commands, auth state cache, and discovery)

CREATE TABLE IF NOT EXISTS provider_command_profiles (
  provider_id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  binary TEXT NOT NULL,
  is_builtin INTEGER NOT NULL DEFAULT 0,
  install_cmd TEXT,
  version_cmd TEXT NOT NULL DEFAULT '',
  auth_check_cmd TEXT,
  auth_logged_in_regex TEXT,
  login_cmd TEXT NOT NULL DEFAULT '',
  logout_cmd TEXT,
  run_headless_template TEXT NOT NULL DEFAULT '',
  run_readonly_template TEXT,
  run_json_schema_template TEXT,
  resume_session_template TEXT,
  list_models_cmd TEXT,
  quota_check_cmd TEXT,
  output_format TEXT NOT NULL DEFAULT 'plain_text',
  prompt_mode TEXT NOT NULL DEFAULT 'arg',
  detected_cli_version TEXT,
  is_authenticated INTEGER NOT NULL DEFAULT 0,
  auth_method TEXT,
  profile_status TEXT NOT NULL DEFAULT 'verified',
  last_checked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
