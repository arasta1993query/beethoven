import { useState } from 'react';
import {
  type ProviderCommandProfile,
  type ProviderHealthEntry,
  updateProviderProfile,
} from '../api/systemApi';

export interface ProviderProfileEditorProps {
  provider: ProviderHealthEntry;
  onSaved: (providers: ProviderHealthEntry[]) => void;
  onError: (msg: string) => void;
  onSuccess: (msg: string) => void;
}

export function ProviderProfileEditor({
  provider,
  onSaved,
  onError,
  onSuccess,
}: ProviderProfileEditorProps) {
  const p = provider.profile;
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    install_cmd: p?.install_cmd ?? provider.installCommand ?? '',
    version_cmd: p?.version_cmd ?? `${provider.binary} --version`,
    auth_check_cmd: p?.auth_check_cmd ?? '',
    auth_logged_in_regex: p?.auth_logged_in_regex ?? '',
    login_cmd: p?.login_cmd ?? provider.loginCommand ?? '',
    logout_cmd: p?.logout_cmd ?? provider.logoutCommand ?? '',
    run_headless_template: p?.run_headless_template ?? provider.commandTemplate ?? '',
    run_readonly_template: p?.run_readonly_template ?? '',
    run_json_schema_template: p?.run_json_schema_template ?? '',
    resume_session_template: p?.resume_session_template ?? '',
    list_models_cmd: p?.list_models_cmd ?? '',
    quota_check_cmd: p?.quota_check_cmd ?? '',
    output_format: p?.output_format ?? 'plain_text',
    prompt_mode: (p?.prompt_mode ?? provider.promptMode ?? 'arg') as 'stdin' | 'arg',
  });

  async function handleSave() {
    setSaving(true);
    onError('');
    try {
      const res = await updateProviderProfile(provider.id, {
        install_cmd: form.install_cmd.trim() || null,
        version_cmd: form.version_cmd.trim(),
        auth_check_cmd: form.auth_check_cmd.trim() || null,
        auth_logged_in_regex: form.auth_logged_in_regex.trim() || null,
        login_cmd: form.login_cmd.trim(),
        logout_cmd: form.logout_cmd.trim() || null,
        run_headless_template: form.run_headless_template.trim(),
        run_readonly_template: form.run_readonly_template.trim() || null,
        run_json_schema_template: form.run_json_schema_template.trim() || null,
        resume_session_template: form.resume_session_template.trim() || null,
        list_models_cmd: form.list_models_cmd.trim() || null,
        quota_check_cmd: form.quota_check_cmd.trim() || null,
        output_format: form.output_format,
        prompt_mode: form.prompt_mode,
      } as Partial<ProviderCommandProfile>);
      onSaved(res.providers);
      onSuccess(`Command profile saved for ${provider.displayName}.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      style={{
        marginTop: 10,
        padding: 12,
        borderRadius: 8,
        background: 'rgba(15, 23, 42, 0.7)',
        border: '1px solid rgba(148, 163, 184, 0.25)',
      }}
    >
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
        <strong style={{ fontSize: 12.5 }}>
          ⚙️ Stored Command Profile — {provider.displayName}
        </strong>
        {p?.detected_cli_version && (
          <span className="muted" style={{ fontSize: 11 }}>
            Detected CLI: {p.detected_cli_version}
          </span>
        )}
      </div>

      <div className="grid-2">
        <div className="field">
          <label>Install Command</label>
          <input
            value={form.install_cmd}
            onChange={(e) => setForm({ ...form, install_cmd: e.target.value })}
          />
        </div>
        <div className="field">
          <label>Version Check Command</label>
          <input
            value={form.version_cmd}
            onChange={(e) => setForm({ ...form, version_cmd: e.target.value })}
          />
        </div>
        <div className="field">
          <label>Login Command</label>
          <input
            value={form.login_cmd}
            onChange={(e) => setForm({ ...form, login_cmd: e.target.value })}
          />
        </div>
        <div className="field">
          <label>Logout / Switch Account Command</label>
          <input
            value={form.logout_cmd}
            onChange={(e) => setForm({ ...form, logout_cmd: e.target.value })}
          />
        </div>
        <div className="field">
          <label>Auth Status Check Command</label>
          <input
            value={form.auth_check_cmd}
            onChange={(e) => setForm({ ...form, auth_check_cmd: e.target.value })}
          />
        </div>
        <div className="field">
          <label>Auth Logged-In Regex</label>
          <input
            value={form.auth_logged_in_regex}
            onChange={(e) => setForm({ ...form, auth_logged_in_regex: e.target.value })}
          />
        </div>
        <div className="field">
          <label>Headless Coding Template</label>
          <input
            value={form.run_headless_template}
            onChange={(e) => setForm({ ...form, run_headless_template: e.target.value })}
          />
        </div>
        <div className="field">
          <label>Read-Only (Plan/Review) Template</label>
          <input
            value={form.run_readonly_template}
            onChange={(e) => setForm({ ...form, run_readonly_template: e.target.value })}
          />
        </div>
        <div className="field">
          <label>JSON Schema Template (optional)</label>
          <input
            value={form.run_json_schema_template}
            onChange={(e) => setForm({ ...form, run_json_schema_template: e.target.value })}
          />
        </div>
        <div className="field">
          <label>Resume Session Template (optional)</label>
          <input
            value={form.resume_session_template}
            onChange={(e) => setForm({ ...form, resume_session_template: e.target.value })}
          />
        </div>
        <div className="field">
          <label>List Models Command (optional)</label>
          <input
            value={form.list_models_cmd}
            onChange={(e) => setForm({ ...form, list_models_cmd: e.target.value })}
          />
        </div>
        <div className="field">
          <label>Quota Check Command (optional)</label>
          <input
            value={form.quota_check_cmd}
            onChange={(e) => setForm({ ...form, quota_check_cmd: e.target.value })}
          />
        </div>
      </div>

      <button
        type="button"
        className="primary"
        disabled={saving}
        style={{ padding: '4px 12px', fontSize: 12 }}
        onClick={() => void handleSave()}
      >
        {saving ? 'Saving...' : 'Save Command Profile'}
      </button>
    </div>
  );
}
