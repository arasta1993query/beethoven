import { useCallback, useEffect, useState } from 'react';
import {
  getSystemSettings,
  updateSystemSettings,
} from '../features/system/api/systemApi';

export interface GlobalSettingsPageProps {
  setBannerError: (msg: string) => void;
  setBannerSuccess: (msg: string) => void;
  onOpenTelegram: () => void;
}

export function GlobalSettingsPage({
  setBannerError,
  setBannerSuccess,
  onOpenTelegram,
}: GlobalSettingsPageProps) {
  const [responseLanguage, setResponseLanguage] = useState('auto');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await getSystemSettings();
      setResponseLanguage(res.responseLanguage || 'auto');
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [setBannerError]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleSave() {
    setSaving(true);
    setBannerError('');
    setBannerSuccess('');
    try {
      const updated = await updateSystemSettings({ responseLanguage });
      setResponseLanguage(updated.responseLanguage);
      setBannerSuccess('Global settings saved! All agents will use this language across every project.');
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="card" style={{ maxWidth: 720 }}>
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
        <div>
          <h3 style={{ margin: 0 }}>Global Settings</h3>
          <div className="muted">
            System-wide preferences applied across all projects and autonomous agents.
          </div>
        </div>
        <button type="button" onClick={onOpenTelegram}>
          Telegram Bot Settings
        </button>
      </div>

      {loading ? (
        <p className="muted">
          <span className="spinner" /> Loading global settings...
        </p>
      ) : (
        <>
          <div className="field" style={{ maxWidth: 420 }}>
            <label>Agent Communication Language</label>
            <select
              value={responseLanguage}
              onChange={(e) => setResponseLanguage(e.target.value)}
            >
              <option value="auto">Auto (Match Prompt Language)</option>
              <option value="fa">Persian (فارسی)</option>
              <option value="en">English</option>
              <option value="ar">Arabic (العربية)</option>
              <option value="tr">Turkish (Türkçe)</option>
              <option value="de">German (Deutsch)</option>
              <option value="fr">French (Français)</option>
              <option value="es">Spanish (Español)</option>
              <option value="ru">Russian (Русский)</option>
              <option value="zh">Chinese (中文)</option>
              <option value="ja">Japanese (日本語)</option>
            </select>
            <div className="muted" style={{ marginTop: 6 }}>
              Automatically instructs Claude &amp; Codex behind the scenes to write all summaries,
              reviews, council minutes, and questions in this language while keeping source code,
              file paths, and commands in technical English.
            </div>
          </div>

          <button className="primary" disabled={saving} onClick={() => void handleSave()}>
            {saving ? 'Saving...' : 'Save Global Settings'}
          </button>
        </>
      )}
    </div>
  );
}
