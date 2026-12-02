import { useCallback, useEffect, useState } from 'react';
import {
  type AgentProviderId,
  applyProviderRepair,
  checkProviderUpdates,
  deleteCustomProvider,
  discoverProviderProfile,
  dismissProviderDrift,
  getProviderDiscoveryPrompt,
  getProvidersHealth,
  getSystemSettings,
  importProviderProfileJson,
  installProviderCli,
  openProviderLoginTerminal,
  openProviderLogoutTerminal,
  type ProviderHealthEntry,
  repairProviderProfile,
  saveCustomProvider,
  updateProviderCli,
  updateSystemSettings,
} from '../features/system/api/systemApi';
import { ProviderProfileEditor } from '../features/system/components/ProviderProfileEditor';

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
  const [repairingId, setRepairingId] = useState<string | null>(null);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [expandedProfileId, setExpandedProfileId] = useState<string | null>(null);
  const [showCustomForm, setShowCustomForm] = useState(false);
  const [customMode, setCustomMode] = useState<'discover' | 'import' | 'manual'>('discover');
  const [discoverName, setDiscoverName] = useState('');
  const [discoverBinary, setDiscoverBinary] = useState('');
  const [discovering, setDiscovering] = useState(false);
  const [discoveryPrompt, setDiscoveryPrompt] = useState('');
  const [importJsonText, setImportJsonText] = useState('');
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

  async function handleCheckUpdates() {
    setCheckingUpdates(true);
    setBannerError('');
    setBannerSuccess('');
    try {
      const res = await checkProviderUpdates();
      setProviders(res.providers || []);
      const avail = (res.updates || []).filter((u) => u.updateAvailable);
      setBannerSuccess(
        avail.length > 0
          ? `Found ${avail.length} CLI update(s): ${avail.map((u) => `${u.displayName} (${u.installedVersion} → ${u.latestVersion})`).join(', ')}`
          : 'All installed AI CLI providers are up to date!',
      );
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    } finally {
      setCheckingUpdates(false);
    }
  }

  async function handleUpdateCli(providerId: string) {
    setUpdatingId(providerId);
    setBannerError('');
    setBannerSuccess('');
    try {
      const res = await updateProviderCli(providerId);
      const combinedOutput = [
        res.output,
        res.postUpdateDryRun
          ? `\n=== Post-Update Command Verification (${res.postUpdateDryRun.passed ? 'PASSED' : 'FAILED'}) ===\n${res.postUpdateDryRun.output}`
          : '',
      ]
        .filter(Boolean)
        .join('\n');
      setInstallLogs((prev) => ({
        ...prev,
        [providerId]: {
          ok: res.ok && (res.postUpdateDryRun ? res.postUpdateDryRun.passed : true),
          output: combinedOutput,
        },
      }));
      if (res.providers) setProviders(res.providers);
      if (res.ok) {
        if (res.postUpdateDryRun?.passed) {
          setBannerSuccess(`Updated "${providerId}" CLI and verified all commands passed Dry-Run!`);
        } else if (res.autoRepaired) {
          setBannerSuccess(
            `Updated "${providerId}" CLI. Command drift was detected — review & click Apply Repaired Profile below.`,
          );
        } else {
          setBannerError(
            `Updated "${providerId}" CLI, but post-update command check detected a change. Click Repair / Verify.`,
          );
        }
      } else {
        setBannerError(`Update failed for "${providerId}". See output below.`);
      }
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    } finally {
      setUpdatingId(null);
    }
  }

  async function handleRepairProvider(providerId: string) {
    setRepairingId(providerId);
    setBannerError('');
    setBannerSuccess('');
    try {
      const res = await repairProviderProfile(providerId);
      setProviders(res.providers || []);
      setBannerSuccess(
        `Self-healing repair completed using ${res.usedProvider} (Dry-Run: ${res.dryRunPassed ? 'PASSED' : 'WARNING'}). Review the proposed profile below and click Apply.`,
      );
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    } finally {
      setRepairingId(null);
    }
  }

  async function handleApplyRepair(providerId: string) {
    setSaving(true);
    setBannerError('');
    setBannerSuccess('');
    try {
      const res = await applyProviderRepair(providerId);
      setProviders(res.providers || []);
      setBannerSuccess(`Applied repaired command profile for "${providerId}" and marked as verified.`);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleDismissDrift(providerId: string) {
    setSaving(true);
    setBannerError('');
    try {
      const res = await dismissProviderDrift(providerId);
      setProviders(res.providers || []);
      setBannerSuccess(`Marked "${providerId}" profile as verified.`);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleOpenLogout(providerId: AgentProviderId) {
    setOpeningLoginId(providerId);
    setBannerError('');
    setBannerSuccess('');
    try {
      const res = await openProviderLogoutTerminal(providerId);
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

  async function handleAutoDiscoverProvider() {
    if (!discoverName.trim()) {
      setBannerError('Enter a provider name (e.g. Aider, Kiro, Goose).');
      return;
    }
    setDiscovering(true);
    setBannerError('');
    setBannerSuccess('');
    try {
      const res = await discoverProviderProfile(
        discoverName.trim(),
        discoverBinary.trim() || undefined,
      );
      setDiscoveryPrompt(res.discoveryPrompt);
      if (res.needsManual || !res.proposedProfile) {
        setCustomMode('import');
        setBannerError(
          'No logged-in AI agent found to auto-discover. Copy the Discovery Prompt below, run it in any chatbot, and paste the JSON result here.',
        );
      } else {
        setImportJsonText(JSON.stringify(res.proposedProfile, null, 2));
        setCustomMode('import');
        setBannerSuccess(
          `Extracted full command profile using ${res.usedProvider}! Review the JSON below and click Import & Save.`,
        );
      }
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    } finally {
      setDiscovering(false);
    }
  }

  async function handleCopyDiscoveryPrompt() {
    try {
      const prompt =
        discoveryPrompt ||
        (await getProviderDiscoveryPrompt(discoverName.trim() || 'My AI Coding CLI')).prompt;
      setDiscoveryPrompt(prompt);
      await navigator.clipboard?.writeText(prompt);
      setBannerSuccess('Discovery prompt copied! Paste it into any chatbot and paste the JSON response below.');
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleImportProfileJson() {
    if (!importJsonText.trim()) {
      setBannerError('Paste the JSON profile first.');
      return;
    }
    setSaving(true);
    setBannerError('');
    setBannerSuccess('');
    try {
      const res = await importProviderProfileJson(importJsonText);
      setProviders(res.providers || []);
      setImportJsonText('');
      setDiscoverName('');
      setDiscoverBinary('');
      setShowCustomForm(false);
      setBannerSuccess(
        `Imported "${res.profile.display_name}" command profile into database! Available in all Role Routing menus.`,
      );
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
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
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="primary"
              onClick={() => setShowCustomForm((v) => !v)}
            >
              {showCustomForm ? 'Cancel' : '+ Add Custom CLI Provider'}
            </button>
            <button
              type="button"
              disabled={checkingUpdates}
              onClick={() => void handleCheckUpdates()}
            >
              {checkingUpdates ? (
                <>
                  <span className="spinner" /> Checking Updates...
                </>
              ) : (
                '🔍 Check Updates'
              )}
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
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10, flexWrap: 'wrap', gap: 8 }}>
              <h4 style={{ margin: 0 }}>Add Custom CLI Provider (Admin)</h4>
              <div className="row" style={{ gap: 6 }}>
                <button
                  type="button"
                  className={customMode === 'discover' ? 'primary' : ''}
                  style={{ padding: '3px 10px', fontSize: 12 }}
                  onClick={() => setCustomMode('discover')}
                >
                  ✨ AI Auto-Discover
                </button>
                <button
                  type="button"
                  className={customMode === 'import' ? 'primary' : ''}
                  style={{ padding: '3px 10px', fontSize: 12 }}
                  onClick={() => setCustomMode('import')}
                >
                  📋 Prompt / Paste JSON
                </button>
                <button
                  type="button"
                  className={customMode === 'manual' ? 'primary' : ''}
                  style={{ padding: '3px 10px', fontSize: 12 }}
                  onClick={() => setCustomMode('manual')}
                >
                  ✍️ Manual
                </button>
              </div>
            </div>

            {customMode === 'discover' && (
              <div style={{ display: 'grid', gap: 10 }}>
                <div className="muted" style={{ fontSize: 12 }}>
                  Enter the CLI provider name and Beethoven will use your first logged-in agent to
                  extract all official install/login/logout/headless/read-only commands automatically.
                </div>
                <div className="grid-2">
                  <div className="field" style={{ marginBottom: 0 }}>
                    <label>Provider Name *</label>
                    <input
                      placeholder="e.g. Aider, Kiro CLI, Goose, Cline CLI"
                      value={discoverName}
                      onChange={(e) => setDiscoverName(e.target.value)}
                    />
                  </div>
                  <div className="field" style={{ marginBottom: 0 }}>
                    <label>CLI Binary (optional — used to inspect --help if installed)</label>
                    <input
                      placeholder="e.g. aider"
                      value={discoverBinary}
                      onChange={(e) => setDiscoverBinary(e.target.value)}
                    />
                  </div>
                </div>
                <div className="row" style={{ gap: 8 }}>
                  <button
                    type="button"
                    className="primary"
                    disabled={discovering}
                    onClick={() => void handleAutoDiscoverProvider()}
                  >
                    {discovering ? (
                      <>
                        <span className="spinner" /> Extracting Commands with Active Agent...
                      </>
                    ) : (
                      '✨ Auto-Discover Command Profile'
                    )}
                  </button>
                  <button type="button" onClick={() => void handleCopyDiscoveryPrompt()}>
                    📋 Copy Discovery Prompt (for External Chatbot)
                  </button>
                </div>
              </div>
            )}

            {customMode === 'import' && (
              <div style={{ display: 'grid', gap: 10 }}>
                <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                  <span className="muted" style={{ fontSize: 12 }}>
                    Paste the extracted JSON profile below (from AI Auto-Discover or any external chatbot):
                  </span>
                  <button
                    type="button"
                    style={{ padding: '3px 10px', fontSize: 12 }}
                    onClick={() => void handleCopyDiscoveryPrompt()}
                  >
                    📋 Copy Discovery Prompt
                  </button>
                </div>
                <textarea
                  rows={10}
                  placeholder='{"display_name": "Aider CLI", "binary": "aider", "run_headless_template": "aider --yes --message {{prompt}}", ...}'
                  value={importJsonText}
                  onChange={(e) => setImportJsonText(e.target.value)}
                />
                <div>
                  <button
                    type="button"
                    className="primary"
                    disabled={saving || !importJsonText.trim()}
                    onClick={() => void handleImportProfileJson()}
                  >
                    {saving ? 'Importing...' : '✅ Import & Save Provider Profile'}
                  </button>
                </div>
              </div>
            )}

            {customMode === 'manual' && (
              <>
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
              </>
            )}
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
                    {p.profile?.profile_status === 'drift_detected' && (
                      <span className="badge warn" style={{ marginLeft: 6 }}>
                        ⚠️ CLI Drift Detected
                      </span>
                    )}
                    {p.profile?.update_available === 1 && p.profile?.latest_available_version && (
                      <span className="badge info" style={{ marginLeft: 6 }}>
                        ⬆ Update Available (v{p.profile.latest_available_version})
                      </span>
                    )}
                    <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
                      {p.status.details || p.apiKeyHint}
                    </div>
                    {p.profile?.drift_reason && (
                      <div style={{ fontSize: 12, color: 'var(--yellow)', marginTop: 4 }}>
                        ⚠️ {p.profile.drift_reason}
                      </div>
                    )}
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
                    {p.status.available && !p.status.authenticated && (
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
                    {p.status.available && p.status.authenticated && (
                      <button
                        type="button"
                        disabled={isOpeningLogin}
                        style={{ padding: '4px 10px', fontSize: 12 }}
                        onClick={() => void handleOpenLogout(p.id)}
                      >
                        {isOpeningLogin ? 'Opening...' : '🚪 Logout / Switch Account'}
                      </button>
                    )}
                    {p.status.available && (p.installCommand || p.id === 'antigravity') && (
                      <button
                        type="button"
                        className={p.profile?.update_available === 1 ? 'success' : ''}
                        disabled={updatingId !== null || installingId !== null}
                        style={{ padding: '4px 10px', fontSize: 12 }}
                        onClick={() => void handleUpdateCli(p.id)}
                      >
                        {updatingId === p.id ? (
                          <>
                            <span className="spinner" /> Updating &amp; Verifying...
                          </>
                        ) : p.profile?.update_available === 1 ? (
                          `⬆ Update to v${p.profile.latest_available_version}`
                        ) : (
                          '⬆ Update CLI'
                        )}
                      </button>
                    )}
                    {p.status.available && (
                      <button
                        type="button"
                        className={p.profile?.profile_status === 'drift_detected' ? 'primary' : ''}
                        disabled={repairingId !== null}
                        style={{ padding: '3px 8px', fontSize: 11.5 }}
                        onClick={() => void handleRepairProvider(p.id)}
                      >
                        {repairingId === p.id ? (
                          <>
                            <span className="spinner" /> Repairing &amp; Dry-Run...
                          </>
                        ) : (
                          '🔧 Repair / Verify'
                        )}
                      </button>
                    )}
                    <button
                      type="button"
                      style={{ padding: '3px 8px', fontSize: 11.5 }}
                      onClick={() =>
                        setExpandedProfileId((prev) => (prev === p.id ? null : p.id))
                      }
                    >
                      {expandedProfileId === p.id ? 'Hide Profile' : '⚙️ Command Profile'}
                    </button>
                    <button
                      type="button"
                      style={{ padding: '3px 8px', fontSize: 11.5 }}
                      onClick={() =>
                        copyCmd(
                          p.id,
                          p.status.authenticated && p.logoutCommand
                            ? p.logoutCommand
                            : p.loginCommand,
                        )
                      }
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
                {p.profile?.proposed_profile_json && (
                  <div
                    style={{
                      marginTop: 10,
                      padding: 12,
                      borderRadius: 8,
                      background: 'rgba(15, 23, 42, 0.85)',
                      border: `1px solid ${p.profile.dry_run_passed ? 'rgba(52,211,153,0.45)' : 'rgba(251,191,36,0.45)'}`,
                      display: 'grid',
                      gap: 8,
                    }}
                  >
                    <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                      <strong style={{ fontSize: 12.5 }}>
                        🔧 Proposed Self-Healing Profile Repair
                      </strong>
                      <span className={p.profile.dry_run_passed ? 'badge ok' : 'badge warn'}>
                        {p.profile.dry_run_passed ? '✅ Dry-Run Passed' : '⚠️ Dry-Run Warning'}
                      </span>
                    </div>
                    {p.profile.dry_run_output && (
                      <pre style={{ margin: 0, fontSize: 11.5, whiteSpace: 'pre-wrap' }}>
                        {p.profile.dry_run_output}
                      </pre>
                    )}
                    <pre
                      style={{
                        margin: 0,
                        padding: 8,
                        borderRadius: 6,
                        maxHeight: 200,
                        overflowY: 'auto',
                        fontSize: 11,
                        background: 'rgba(2, 6, 23, 0.7)',
                      }}
                    >
                      {JSON.stringify(p.profile.proposed_profile_json, null, 2)}
                    </pre>
                    <div className="row" style={{ gap: 8 }}>
                      <button
                        type="button"
                        className="success"
                        disabled={saving}
                        onClick={() => void handleApplyRepair(p.id)}
                      >
                        ✅ Apply Repaired Profile
                      </button>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void handleDismissDrift(p.id)}
                      >
                        ✖ Dismiss
                      </button>
                    </div>
                  </div>
                )}
                {expandedProfileId === p.id && (
                  <ProviderProfileEditor
                    provider={p}
                    onSaved={(next) => setProviders(next)}
                    onError={setBannerError}
                    onSuccess={setBannerSuccess}
                  />
                )}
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
