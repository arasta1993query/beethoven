import { useCallback, useEffect, useState } from 'react';
import {
  type AgentProviderId,
  deleteCustomProvider,
  getProvidersHealth,
  getSystemSettings,
  installProviderCli,
  openProviderLoginTerminal,
  type ProviderHealthEntry,
  saveCustomProvider,
  updateSystemSettings,
} from '../features/system/api/systemApi';

export interface GlobalSettingsPageProps {
  setBannerError: (msg: string) => void;
  setBannerSuccess: (msg: string) => void;
  onOpenTelegram: () => void;
}

const PROVIDER_OPTIONS: Array<{ id: AgentProviderId; label: string }> = [
  { id: 'claude', label: 'Claude Code (Anthropic)' },
  { id: 'codex', label: 'OpenAI Codex CLI' },
  { id: 'gemini', label: 'Google Gemini CLI' },
  { id: 'antigravity', label: 'Google Antigravity (agy)' },
  { id: 'opencode', label: 'OpenCode (Multi-Provider / OpenRouter / Ollama)' },
];

export function GlobalSettingsPage({
  setBannerError,
  setBannerSuccess,
  onOpenTelegram,
}: GlobalSettingsPageProps) {
  const [responseLanguage, setResponseLanguage] = useState('auto');
  const [autoResumeOnQuotaReset, setAutoResumeOnQuotaReset] = useState(true);
  const [defaultArchitectProvider, setDefaultArchitectProvider] = useState<AgentProviderId>('claude');
  const [defaultImplementerProvider, setDefaultImplementerProvider] =
    useState<AgentProviderId>('codex');
  const [defaultReviewerProvider, setDefaultReviewerProvider] = useState<AgentProviderId>('claude');
  const [defaultDocsProvider, setDefaultDocsProvider] = useState<AgentProviderId>('claude');
  const [providers, setProviders] = useState<ProviderHealthEntry[]>([]);
  const [copiedId, setCopiedId] = useState('');
  const [installingId, setInstallingId] = useState<AgentProviderId | null>(null);
  const [installLogs, setInstallLogs] = useState<Record<string, { ok: boolean; output: string }>>({});
  const [openingLoginId, setOpeningLoginId] = useState<AgentProviderId | null>(null);
  const [showCustomForm, setShowCustomForm] = useState(false);
  const [customForm, setCustomForm] = useState({
    displayName: '',
    binary: '',
    commandTemplate: '',
    promptMode: 'arg' as 'stdin' | 'arg',
    loginCommand: '',
    installCommand: '',
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const allProviderOptions =
    providers.length > 0
      ? providers.map((p) => ({ id: p.id, label: p.displayName }))
      : PROVIDER_OPTIONS;

  const load = useCallback(async () => {
    try {
      const [res, provRes] = await Promise.all([
        getSystemSettings(),
        getProvidersHealth().catch(() => ({ providers: [] })),
      ]);
      setResponseLanguage(res.responseLanguage || 'auto');
      setAutoResumeOnQuotaReset(res.autoResumeOnQuotaReset !== false);
      setDefaultArchitectProvider(res.defaultArchitectProvider || 'claude');
      setDefaultImplementerProvider(res.defaultImplementerProvider || 'codex');
      setDefaultReviewerProvider(res.defaultReviewerProvider || 'claude');
      setDefaultDocsProvider(res.defaultDocsProvider || 'claude');
      setProviders(provRes.providers || []);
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
      const updated = await updateSystemSettings({
        responseLanguage,
        autoResumeOnQuotaReset,
        defaultArchitectProvider,
        defaultImplementerProvider,
        defaultReviewerProvider,
        defaultDocsProvider,
      });
      setResponseLanguage(updated.responseLanguage);
      setAutoResumeOnQuotaReset(updated.autoResumeOnQuotaReset);
      setBannerSuccess('Global settings saved!');
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  function copyCmd(id: string, cmd: string) {
    navigator.clipboard?.writeText(cmd).catch(() => {});
    setCopiedId(id);
    setTimeout(() => setCopiedId(''), 1800);
  }

  async function handleInstall(providerId: AgentProviderId) {
    setInstallingId(providerId);
    setBannerError('');
    setBannerSuccess('');
    try {
      const res = await installProviderCli(providerId);
      setInstallLogs((prev) => ({
        ...prev,
        [providerId]: { ok: res.ok, output: res.output },
      }));
      if (res.providers) setProviders(res.providers);
      if (res.ok) {
        setBannerSuccess(`Installed ${providerId} CLI successfully! Now click Open Login Terminal to authenticate.`);
      } else {
        setBannerError(`Install failed for ${providerId} (exit ${res.exitCode ?? '?'}). See output below.`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setInstallLogs((prev) => ({ ...prev, [providerId]: { ok: false, output: msg } }));
      setBannerError(msg);
    } finally {
      setInstallingId(null);
    }
  }

  async function handleOpenLogin(providerId: AgentProviderId) {
    setOpeningLoginId(providerId);
    setBannerError('');
    setBannerSuccess('');
    try {
      const res = await openProviderLoginTerminal(providerId);
      if (res.opened) {
        setBannerSuccess(res.message);
      } else {
        setBannerError(res.message);
      }
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    } finally {
      setOpeningLoginId(null);
    }
  }

  async function handleAddCustomProvider() {
    if (!customForm.displayName.trim() || !customForm.binary.trim() || !customForm.commandTemplate.trim()) {
      setBannerError('Display Name, Binary, and Command Template are required.');
      return;
    }
    setSaving(true);
    setBannerError('');
    setBannerSuccess('');
    try {
      const res = await saveCustomProvider({
        displayName: customForm.displayName.trim(),
        binary: customForm.binary.trim(),
        commandTemplate: customForm.commandTemplate.trim(),
        promptMode: customForm.promptMode,
        loginCommand: customForm.loginCommand.trim() || undefined,
        installCommand: customForm.installCommand.trim() || undefined,
      });
      setProviders(res.providers || []);
      setCustomForm({
        displayName: '',
        binary: '',
        commandTemplate: '',
        promptMode: 'arg',
        loginCommand: '',
        installCommand: '',
      });
      setShowCustomForm(false);
      setBannerSuccess('Custom CLI Provider added! It is now available in all Role Routing dropdowns.');
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteCustomProvider(id: string) {
    setSaving(true);
    setBannerError('');
    setBannerSuccess('');
    try {
      const res = await deleteCustomProvider(id);
      setProviders(res.providers || []);
      setBannerSuccess('Custom CLI Provider removed.');
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div style={{ display: 'grid', gap: 14, maxWidth: 960 }}>
      <div className="card">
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
          <div style={{ display: 'grid', gap: 14 }}>
            <div className="grid-2">
              <div className="field">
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
                <div className="muted" style={{ marginTop: 4, fontSize: 12 }}>
                  Applies to human-facing summaries, reviews, council minutes, and AI Guide; keeps
                  code and agent-to-agent prompts in technical English.
                </div>
              </div>

              <div className="field">
                <label>Quota Reset Behavior (5-hour / Weekly Limits)</label>
                <label
                  style={{
                    display: 'flex',
                    gap: 8,
                    alignItems: 'flex-start',
                    marginTop: 6,
                    cursor: 'pointer',
                  }}
                >
                  <input
                    type="checkbox"
                    style={{ width: 'auto', marginTop: 3 }}
                    checked={autoResumeOnQuotaReset}
                    onChange={(e) => setAutoResumeOnQuotaReset(e.target.checked)}
                  />
                  <span>
                    <strong>Auto-resume automatically when quota resets</strong>
                    <div className="muted" style={{ fontSize: 12, fontWeight: 400 }}>
                      Turn OFF if you want Beethoven to stay PAUSED when a quota/rate limit is hit
                      until you manually click Resume (recommended when watching API spend).
                    </div>
                  </span>
                </label>
              </div>
            </div>

            <div>
              <h4 style={{ margin: '0 0 8px' }}>Default Role-Based Agent Routing</h4>
              <div className="grid-2">
                <div className="field">
                  <label>Architect (Refinement &amp; Planning)</label>
                  <select
                    value={defaultArchitectProvider}
                    onChange={(e) => setDefaultArchitectProvider(e.target.value as AgentProviderId)}
                  >
                    {allProviderOptions.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label>Implementer (Coding &amp; Fixes)</label>
                  <select
                    value={defaultImplementerProvider}
                    onChange={(e) =>
                      setDefaultImplementerProvider(e.target.value as AgentProviderId)
                    }
                  >
                    {allProviderOptions.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label>Reviewer (Code Review)</label>
                  <select
                    value={defaultReviewerProvider}
                    onChange={(e) => setDefaultReviewerProvider(e.target.value as AgentProviderId)}
                  >
                    {allProviderOptions.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label>Docs &amp; Guide Writer</label>
                  <select
                    value={defaultDocsProvider}
                    onChange={(e) => setDefaultDocsProvider(e.target.value as AgentProviderId)}
                  >
                    {allProviderOptions.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>

            <div>
              <button className="primary" disabled={saving} onClick={() => void handleSave()}>
                {saving ? 'Saving...' : 'Save Global Settings'}
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
          <div>
            <h3 style={{ margin: 0 }}>AI CLI Providers &amp; Native Authentication</h3>
            <div className="muted">
              Beethoven never stores your AI API keys — authenticate directly inside each provider
              CLI using either your subscription account or API key.
            </div>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <button
              type="button"
              className="primary"
              onClick={() => setShowCustomForm((v) => !v)}
            >
              {showCustomForm ? 'Cancel' : '+ Add Custom CLI Provider'}
            </button>
            <button type="button" onClick={() => void load()}>
              🔄 Refresh Status
            </button>
          </div>
        </div>

        {showCustomForm && (
          <div
            className="card"
            style={{
              background: 'rgba(139, 92, 246, 0.08)',
              borderColor: 'rgba(139, 92, 246, 0.4)',
              marginBottom: 12,
            }}
          >
            <h4 style={{ marginTop: 0, marginBottom: 8 }}>Add Custom CLI Provider (Admin)</h4>
            <div className="grid-2">
              <div className="field">
                <label>Display Name *</label>
                <input
                  placeholder="e.g. Aider / Goose / My Agent"
                  value={customForm.displayName}
                  onChange={(e) => setCustomForm({ ...customForm, displayName: e.target.value })}
                />
              </div>
              <div className="field">
                <label>CLI Binary *</label>
                <input
                  placeholder="e.g. aider"
                  value={customForm.binary}
                  onChange={(e) => setCustomForm({ ...customForm, binary: e.target.value })}
                />
              </div>
              <div className="field">
                <label>Command Template * (use <code>{'{{prompt}}'}</code> or leave for stdin)</label>
                <input
                  placeholder="e.g. aider --yes --message {{prompt}}"
                  value={customForm.commandTemplate}
                  onChange={(e) => setCustomForm({ ...customForm, commandTemplate: e.target.value })}
                />
              </div>
              <div className="field">
                <label>Prompt Passing Mode</label>
                <select
                  value={customForm.promptMode}
                  onChange={(e) =>
                    setCustomForm({ ...customForm, promptMode: e.target.value as 'stdin' | 'arg' })
                  }
                >
                  <option value="arg">CLI Argument (replaces {'{{prompt}}'} or appends)</option>
                  <option value="stdin">Standard Input (stdin)</option>
                </select>
              </div>
              <div className="field">
                <label>Login Command (optional)</label>
                <input
                  placeholder="e.g. aider --login"
                  value={customForm.loginCommand}
                  onChange={(e) => setCustomForm({ ...customForm, loginCommand: e.target.value })}
                />
              </div>
              <div className="field">
                <label>Install Command (optional)</label>
                <input
                  placeholder="e.g. pip install aider-chat"
                  value={customForm.installCommand}
                  onChange={(e) => setCustomForm({ ...customForm, installCommand: e.target.value })}
                />
              </div>
            </div>
            <button
              type="button"
              className="primary"
              disabled={saving}
              onClick={() => void handleAddCustomProvider()}
            >
              Save Custom Provider
            </button>
          </div>
        )}

        <div style={{ display: 'grid', gap: 10 }}>
          {providers.map((p) => {
            const log = installLogs[p.id];
            const isInstalling = installingId === p.id;
            const isOpeningLogin = openingLoginId === p.id;
            return (
              <div
                key={p.id}
                className="card"
                style={{ background: 'var(--bg-elevated)', marginBottom: 0, padding: '12px 14px' }}
              >
                <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                  <div>
                    <strong>{p.displayName}</strong>{' '}
                    <span
                      className={
                        p.status.available && p.status.authenticated
                          ? 'badge ok'
                          : p.status.available
                            ? 'badge warn'
                            : 'badge'
                      }
                    >
                      {p.status.available && p.status.authenticated
                        ? `Ready (${p.status.method})`
                        : p.status.available
                          ? 'Auth Needed'
                          : 'Not Installed'}
                    </span>
                    <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
                      {p.status.details || p.apiKeyHint}
                    </div>
                  </div>
                  <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                    {!p.status.available && p.installCommand && (
                      <button
                        type="button"
                        className="primary"
                        disabled={isInstalling || installingId !== null}
                        style={{ padding: '4px 10px', fontSize: 12 }}
                        onClick={() => void handleInstall(p.id)}
                      >
                        {isInstalling ? (
                          <>
                            <span className="spinner" /> Installing...
                          </>
                        ) : (
                          '⬇️ Install CLI'
                        )}
                      </button>
                    )}
                    {p.status.available && (
                      <button
                        type="button"
                        className="primary"
                        disabled={isOpeningLogin}
                        style={{ padding: '4px 10px', fontSize: 12 }}
                        onClick={() => void handleOpenLogin(p.id)}
                      >
                        {isOpeningLogin ? 'Opening...' : '🔐 Open Login Terminal'}
                      </button>
                    )}
                    <code style={{ fontSize: 12 }}>{p.loginCommand}</code>
                    <button
                      type="button"
                      style={{ padding: '3px 8px', fontSize: 11.5 }}
                      onClick={() => copyCmd(p.id, p.loginCommand)}
                    >
                      {copiedId === p.id ? '✓ Copied' : 'Copy Cmd'}
                    </button>
                    {p.isCustom && (
                      <button
                        type="button"
                        className="danger"
                        disabled={saving}
                        style={{ padding: '3px 8px', fontSize: 11.5 }}
                        onClick={() => void handleDeleteCustomProvider(p.id)}
                      >
                        🗑 Delete
                      </button>
                    )}
                  </div>
                </div>
                {log && (
                  <pre
                    style={{
                      marginTop: 10,
                      marginBottom: 0,
                      padding: 10,
                      borderRadius: 6,
                      maxHeight: 200,
                      overflowY: 'auto',
                      fontSize: 11.5,
                      background: 'rgba(15, 23, 42, 0.85)',
                      border: `1px solid ${log.ok ? 'rgba(52,211,153,0.35)' : 'rgba(248,113,113,0.4)'}`,
                      whiteSpace: 'pre-wrap',
                    }}
                  >
                    {log.output}
                  </pre>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
