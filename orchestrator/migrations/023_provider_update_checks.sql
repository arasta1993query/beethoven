-- Migration 023: Daily Provider CLI Update Checker

ALTER TABLE provider_command_profiles ADD COLUMN latest_available_version TEXT;
ALTER TABLE provider_command_profiles ADD COLUMN update_available INTEGER NOT NULL DEFAULT 0;
ALTER TABLE provider_command_profiles ADD COLUMN last_update_check_at TEXT;
