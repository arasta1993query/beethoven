import { useEffect, useMemo, useState } from 'react';
import {
  discoverDynamicProjectSettings,
  generateProjectSshKey,
  getDynamicProjectSettings,
  saveDynamicProjectSettings,
  testProjectSshTarget,
  type DynamicSettingField,
  type DynamicSettingsResponse,
} from '../api/dynamicSettingsApi';

export interface DynamicProjectSettingsCardProps {
  projectId: string;
  projectName: string;
  setBannerSuccess: (msg: string) => void;
}

export function DynamicProjectSettingsCard({
  projectId,
  projectName,
  setBannerSuccess,
}: DynamicProjectSettingsCardProps) {
  const [data, setData] = useState<DynamicSettingsResponse | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [error, setError] = useState('');
  const [sshTestResult, setSshTestResult] = useState<
    Record<string, { ok: boolean; text: string }>
  >({});
  const [copiedKey, setCopiedKey] = useState('');

  useEffect(() => {
    setData(null);
    setDraft({});
    setError('');
    setSshTestResult({});
    getDynamicProjectSettings(projectId)
      .then((res) => {
        setData(res);
        const init: Record<string, string> = {};
        for (const f of res.schema) {
          const v = res.values[f.key];
          if (v && !v.isSecret) {
            init[f.key] = v.value ?? '';
          }
        }
        setDraft(init);
      })
      .catch((err) => setError(err?.message || 'Failed to load dynamic settings'));
  }, [projectId]);

  const grouped = useMemo(() => {
    const map = new Map<string, DynamicSettingField[]>();
    for (const f of data?.schema || []) {
      const list = map.get(f.group) || [];
      list.push(f);
      map.set(f.group, list);
    }
    return Array.from(map.entries());
  }, [data]);

  async function handleDiscover() {
    setDiscovering(true);
    setError('');
    try {
      const res = await discoverDynamicProjectSettings(projectId);
      setData(res);
      const nextDraft: Record<string, string> = {};
      for (const f of res.schema) {
        const v = res.values[f.key];
        if (v && !v.isSecret) nextDraft[f.key] = v.value ?? '';
      }
      setDraft(nextDraft);
      setBannerSuccess(
        `Claude discovered ${res.schema.length} tailored setting field(s) for ${projectName}.`,
      );
    } catch (err: any) {
      setError(err?.message || 'Failed to discover project settings');
    } finally {
      setDiscovering(false);
    }
  }

  async function handleSave() {
    setBusy(true);
    setError('');
    try {
      const res = await saveDynamicProjectSettings(projectId, draft);
      setData(res);
      // Clear secret draft inputs after saving
      const cleaned: Record<string, string> = {};
      for (const f of res.schema) {
        const v = res.values[f.key];
        if (v && !v.isSecret) cleaned[f.key] = v.value ?? '';
      }
      setDraft(cleaned);
      setBannerSuccess('Dynamic project settings & encrypted Vault saved.');
    } catch (err: any) {
      setError(err?.message || 'Failed to save dynamic settings');
    } finally {
      setBusy(false);
    }
  }

  async function handleGenerateSshKey(fieldKey: string) {
    setBusy(true);
    setError('');
    try {
      const res = await generateProjectSshKey(projectId, fieldKey);
      setData(res.settings);
      setBannerSuccess(
        `Generated ed25519 SSH keypair for "${fieldKey}". Private key is encrypted in Vault; copy the public key to your server.`,
      );
    } catch (err: any) {
      setError(err?.message || 'Failed to generate SSH keypair');
    } finally {
      setBusy(false);
    }
  }

  async function handleTestSsh(targetName: string) {
    setBusy(true);
    setError('');
    try {
      const res = await testProjectSshTarget(projectId, targetName);
      setSshTestResult((prev) => ({
        ...prev,
        [targetName]: {
          ok: res.ok,
          text: res.ok
            ? `Connected (${res.durationMs}ms): ${(res.stdout || '').trim()}`
            : `Failed: ${res.error || res.stderr || 'Unknown SSH error'}`,
        },
      }));
    } catch (err: any) {
      setSshTestResult((prev) => ({
        ...prev,
        [targetName]: { ok: false, text: err?.message || 'SSH test failed' },
      }));
    } finally {
      setBusy(false);
    }
  }

  function copyText(id: string, text: string) {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedKey(id);
    setTimeout(() => setCopiedKey(''), 1800);
  }

  return (
    <div className="card">
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
        <div>
          <h3 style={{ margin: 0 }}>Dynamic Project Settings &amp; Zero-Secret Vault</h3>
          <p className="muted" style={{ margin: '4px 0 0' }}>
            Tailored per-project infrastructure &amp; release settings. Secrets &amp; SSH keys are
            AES-256-GCM encrypted in Beethoven Vault and NEVER exposed to AI agents — agents can
            only execute policy-checked commands via <code>beethoven-ops</code>.
          </p>
        </div>
        <button
          type="button"
          className="primary"
          disabled={discovering || busy}
          onClick={handleDiscover}
        >
          {discovering ? (
            <>
              <span className="spinner" /> Discovering with Claude...
            </>
          ) : data?.schema.length ? (
            '✨ Re-Discover Schema with Claude'
          ) : (
            '✨ Discover Settings with Claude'
          )}
        </button>
      </div>

      {error && (
        <div className="badge danger" style={{ display: 'block', padding: '8px 10px', marginBottom: 10 }}>
          {error}
        </div>
      )}

      {data && data.sshTargets.length > 0 && (
        <div
          className="card"
          style={{
            background: 'rgba(15, 23, 42, 0.55)',
            marginBottom: 14,
            display: 'grid',
            gap: 8,
          }}
        >
          <strong style={{ fontSize: 13 }}>Zero-Secret SSH Targets (Broker Capabilities)</strong>
          {data.sshTargets.map((t) => {
            const testRes = sshTestResult[t.name];
            return (
              <div
                key={t.name}
                className="row"
                style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}
              >
                <div className="row" style={{ gap: 8 }}>
                  <code>{t.name}</code>
                  <span className={t.scope === 'production' ? 'badge warn' : 'badge info'}>
                    {t.scope}
                  </span>
                  <span className={t.ready ? 'badge ok' : 'badge'}>
                    {t.ready ? 'Ready for Broker' : 'Incomplete'}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={busy || !t.ready}
                  onClick={() => handleTestSsh(t.name)}
                >
                  🔌 Test SSH Connection
                </button>
                {testRes && (
                  <div
                    style={{
                      width: '100%',
                      fontSize: 12,
                      color: testRes.ok ? 'var(--green)' : 'var(--red)',
                      whiteSpace: 'pre-wrap',
                    }}
                  >
                    {testRes.text}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {!data || data.schema.length === 0 ? (
        <p className="muted" style={{ marginTop: 8 }}>
          No project-specific settings schema yet. Click{' '}
          <strong>✨ Discover Settings with Claude</strong> so Beethoven inspects this repo and
          builds the exact settings &amp; server vault fields this project needs.
        </p>
      ) : (
        <div style={{ display: 'grid', gap: 14 }}>
          {grouped.map(([groupName, fields]) => (
            <div key={groupName} className="card" style={{ background: 'var(--bg-elevated)', marginBottom: 0 }}>
              <h4 style={{ marginTop: 0, marginBottom: 10 }}>{groupName}</h4>
              <div className="grid-2">
                {fields.map((f) => {
                  const valView = data.values[f.key];
                  const isSecret = f.type === 'secret' || f.type === 'ssh_key';
                  return (
                    <div key={f.key} className="field" style={{ marginBottom: 8 }}>
                      <div className="row" style={{ justifyContent: 'space-between', gap: 6, marginBottom: 4 }}>
                        <label style={{ marginBottom: 0 }}>
                          {f.label} {f.required && <span style={{ color: 'var(--red)' }}>*</span>}
                        </label>
                        <span
                          className={
                            f.agentVisibility === 'hidden_broker_only' ? 'badge purple' : 'badge info'
                          }
                          style={{ fontSize: 10 }}
                        >
                          {f.agentVisibility === 'hidden_broker_only'
                            ? '🔒 Broker-Only'
                            : '👁 Readable Config'}
                        </span>
                      </div>
                      {f.description && (
                        <div className="muted" dir="auto" style={{ fontSize: 11.5, marginBottom: 4 }}>
                          {f.description}
                        </div>
                      )}

                      {f.type === 'ssh_key' ? (
                        <div style={{ display: 'grid', gap: 6 }}>
                          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                            <span className={valView?.configured ? 'badge ok' : 'badge'}>
                              {valView?.configured ? '🔒 Private Key Stored in Vault' : 'Not Configured'}
                            </span>
                            <button
                              type="button"
                              className="primary"
                              disabled={busy}
                              style={{ padding: '4px 10px', fontSize: 12 }}
                              onClick={() => handleGenerateSshKey(f.key)}
                            >
                              🔑 {valView?.configured ? 'Regenerate' : 'Generate'} SSH Keypair (ed25519)
                            </button>
                          </div>

                          {valView?.publicKey && (
                            <div
                              style={{
                                background: 'rgba(15, 23, 42, 0.75)',
                                padding: 8,
                                borderRadius: 6,
                                fontSize: 11.5,
                              }}
                            >
                              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 4 }}>
                                <span className="muted">Public Key (add to server ~/.ssh/authorized_keys):</span>
                                <div className="row" style={{ gap: 6 }}>
                                  <button
                                    type="button"
                                    style={{ padding: '2px 8px', fontSize: 11 }}
                                    onClick={() => copyText(`pub:${f.key}`, valView.publicKey || '')}
                                  >
                                    {copiedKey === `pub:${f.key}` ? '✓ Copied' : 'Copy PubKey'}
                                  </button>
                                  <button
                                    type="button"
                                    style={{ padding: '2px 8px', fontSize: 11 }}
                                    onClick={() =>
                                      copyText(
                                        `cmd:${f.key}`,
                                        `mkdir -p ~/.ssh && chmod 700 ~/.ssh && echo '${valView.publicKey}' >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys`,
                                      )
                                    }
                                  >
                                    {copiedKey === `cmd:${f.key}` ? '✓ Copied' : 'Copy Server Command'}
                                  </button>
                                </div>
                              </div>
                              <code style={{ wordBreak: 'break-all', fontSize: 11 }}>
                                {valView.publicKey}
                              </code>
                            </div>
                          )}

                          <textarea
                            rows={2}
                            placeholder="Or paste an existing private key (leave blank to keep stored key)..."
                            value={draft[f.key] ?? ''}
                            onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })}
                          />
                        </div>
                      ) : f.type === 'secret' ? (
                        <input
                          type="password"
                          autoComplete="new-password"
                          placeholder={
                            valView?.configured
                              ? '•••••••• (stored in Vault — leave blank to keep)'
                              : 'Enter secret value...'
                          }
                          value={draft[f.key] ?? ''}
                          onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })}
                        />
                      ) : f.type === 'select' && f.options?.length ? (
                        <select
                          value={draft[f.key] ?? ''}
                          onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })}
                        >
                          <option value="">-- Select --</option>
                          {f.options.map((opt) => (
                            <option key={opt} value={opt}>
                              {opt}
                            </option>
                          ))}
                        </select>
                      ) : f.type === 'boolean' ? (
                        <select
                          value={draft[f.key] ?? 'false'}
                          onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })}
                        >
                          <option value="false">False / Disabled</option>
                          <option value="true">True / Enabled</option>
                        </select>
                      ) : (
                        <input
                          type={f.type === 'number' ? 'number' : 'text'}
                          value={draft[f.key] ?? ''}
                          onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })}
                        />
                      )}

                      {isSecret && valView?.updatedAt && (
                        <div className="muted" style={{ fontSize: 10.5, marginTop: 2 }}>
                          Key: <code>{f.key}</code>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}

          <div>
            <button type="button" className="primary" disabled={busy} onClick={handleSave}>
              {busy ? 'Saving...' : '🔒 Save Dynamic Settings & Vault'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
