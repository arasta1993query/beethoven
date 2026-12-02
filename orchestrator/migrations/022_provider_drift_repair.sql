-- Migration 022: CLI Drift Detection & Safe Self-Healing Repair Protocol

ALTER TABLE provider_command_profiles ADD COLUMN drift_reason TEXT;
ALTER TABLE provider_command_profiles ADD COLUMN proposed_profile_json TEXT;
ALTER TABLE provider_command_profiles ADD COLUMN dry_run_passed INTEGER NOT NULL DEFAULT 0;
ALTER TABLE provider_command_profiles ADD COLUMN dry_run_output TEXT;
ALTER TABLE provider_command_profiles ADD COLUMN last_verified_at TEXT;
