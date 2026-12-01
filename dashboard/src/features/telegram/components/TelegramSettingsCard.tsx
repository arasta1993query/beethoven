import { useState } from 'react';
import type { TelegramState } from '../api/telegramApi';

export interface TelegramSettingsCardProps {
  state: TelegramState;
  busy: boolean;
  onSaveSettings: (payload: {
    enabled?: boolean;
    botToken?: string;
    notificationsEnabled?: boolean;
  }) => Promise<void>;
  onRegenerateInvite: () => Promise<void>;
}

export function TelegramSettingsCard({
  state,
  busy,
  onSaveSettings,
  onRegenerateInvite,
}: TelegramSettingsCardProps) {
  const [tokenInput, setTokenInput] = useState('');
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    if (!state.inviteLink) return;
    try {
      await navigator.clipboard.writeText(state.inviteLink);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  }

  return (
    <div className="card">
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
        <div>
          <h3 style={{ margin: 0 }}>Telegram Bot (Long Polling — No Static IP Needed)</h3>
          <div className="muted">
            Control Beethoven, approve human gates, check agent quotas, and run Auto-Refine Council
            directly from Telegram.
          </div>
        </div>
        <div className="row">
          <span className={state.running ? 'badge ok' : 'badge warn'}>
            <span className={`status-dot ${state.running ? 'ok' : 'err'}`} />
            {state.running ? `Connected (@${state.botUsername || 'bot'})` : 'Stopped'}
          </span>
          <button
            className={state.enabled ? 'danger' : 'success'}
            disabled={busy || (!state.enabled && !state.hasToken)}
            onClick={() => void onSaveSettings({ enabled: !state.enabled })}
          >
            {state.enabled ? 'Turn Bot OFF' : 'Turn Bot ON'}
          </button>
        </div>
      </div>

      {state.lastError && (
        <div
          className="card"
          style={{ borderColor: '#f87171', background: 'rgba(248, 113, 113, 0.08)' }}
        >
          <strong>Telegram Warning:</strong> {state.lastError}
        </div>
      )}

      <div className="grid-2">
        <div className="field">
          <label>
            Bot Token from @BotFather{' '}
            {state.hasToken && (
              <span className="muted"> (saved: {state.maskedToken})</span>
            )}
          </label>
          <div className="row" style={{ flexWrap: 'nowrap' }}>
            <input
              type="password"
              placeholder={
                state.hasToken
                  ? 'Enter a new token to replace the saved one...'
                  : '123456789:ABCdefGHIjklMNOpqrsTUVwxyz'
              }
              value={tokenInput}
              onChange={(e) => setTokenInput(e.target.value)}
            />
            <button
              className="primary"
              disabled={busy || !tokenInput.trim()}
              onClick={async () => {
                await onSaveSettings({ botToken: tokenInput.trim(), enabled: true });
                setTokenInput('');
              }}
            >
              Save Token
            </button>
          </div>
        </div>

        <div className="field">
          <label>General Notifications (Anti-Spam)</label>
          <div
            className="row"
            style={{
              justifyContent: 'space-between',
              padding: '8px 12px',
              background: 'var(--bg-elevated)',
              border: '1px solid var(--border)',
              borderRadius: 8,
            }}
          >
            <span className="muted">
              {state.notificationsEnabled
                ? 'ON — task/milestone alerts sent to approved users'
                : 'OFF — quiet mode (Human Approvals are still sent)'}
            </span>
            <button
              disabled={busy}
              onClick={() =>
                void onSaveSettings({ notificationsEnabled: !state.notificationsEnabled })
              }
            >
              {state.notificationsEnabled ? 'Turn OFF' : 'Turn ON'}
            </button>
          </div>
        </div>
      </div>

      <div
        className="card"
        style={{ background: 'var(--bg-elevated)', marginTop: 8, marginBottom: 0 }}
      >
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
          <strong>Telegram Invite / Pairing Link</strong>
          <button disabled={busy || !state.hasToken} onClick={() => void onRegenerateInvite()}>
            Regenerate Link
          </button>
        </div>
        {state.inviteLink ? (
          <>
            <p className="muted" style={{ marginTop: 0, marginBottom: 8 }}>
              Open this link in Telegram (or share it with a teammate) and press{' '}
              <strong>Start</strong>. Every new account joins as <strong>Pending (Read-Only)</strong>{' '}
              until you approve &amp; set their role below.
            </p>
            <div className="row" style={{ flexWrap: 'nowrap' }}>
              <input readOnly value={state.inviteLink} onFocus={(e) => e.currentTarget.select()} />
              <button className="primary" onClick={() => void handleCopy()}>
                {copied ? 'Copied ✓' : 'Copy Link'}
              </button>
              <a
                href={state.inviteLink}
                target="_blank"
                rel="noreferrer"
                style={{ textDecoration: 'none' }}
              >
                <button type="button">Open in Telegram</button>
              </a>
            </div>
          </>
        ) : (
          <p className="muted" style={{ margin: 0 }}>
            Save a valid Bot Token from <code>@BotFather</code> above to generate your pairing
            invite link automatically.
          </p>
        )}
      </div>
    </div>
  );
}
