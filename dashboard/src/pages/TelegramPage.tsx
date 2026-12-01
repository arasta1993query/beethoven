import { useCallback, useEffect, useState } from 'react';
import {
  getTelegramSettings,
  regenerateTelegramInvite,
  removeTelegramUser,
  type TelegramState,
  updateTelegramSettings,
  updateTelegramUser,
} from '../features/telegram/api/telegramApi';
import { TelegramAuditCard } from '../features/telegram/components/TelegramAuditCard';
import { TelegramSettingsCard } from '../features/telegram/components/TelegramSettingsCard';
import { TelegramUsersCard } from '../features/telegram/components/TelegramUsersCard';

export interface TelegramPageProps {
  setBannerError: (msg: string) => void;
  setBannerSuccess: (msg: string) => void;
}

export function TelegramPage({ setBannerError, setBannerSuccess }: TelegramPageProps) {
  const [state, setState] = useState<TelegramState | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await getTelegramSettings();
      setState(res);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    }
  }, [setBannerError]);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 5000);
    return () => clearInterval(t);
  }, [load]);

  async function withBusy(fn: () => Promise<void>, successMsg?: string) {
    setBusy(true);
    setBannerError('');
    try {
      await fn();
      if (successMsg) setBannerSuccess(successMsg);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  if (!state) {
    return (
      <div className="card">
        <span className="spinner" /> Loading Telegram Bot settings...
      </div>
    );
  }

  return (
    <>
      <TelegramSettingsCard
        state={state}
        busy={busy}
        onSaveSettings={(payload) =>
          withBusy(async () => {
            const updated = await updateTelegramSettings(payload);
            setState(updated);
          }, 'Telegram bot settings updated.')
        }
        onRegenerateInvite={() =>
          withBusy(async () => {
            const updated = await regenerateTelegramInvite();
            setState(updated);
          }, 'New Telegram pairing invite link generated.')
        }
      />

      <TelegramUsersCard
        users={state.users}
        busy={busy}
        onUpdateUser={(chatId, payload) =>
          withBusy(async () => {
            await updateTelegramUser(chatId, payload);
            await load();
          }, 'Telegram member permissions updated.')
        }
        onRemoveUser={(chatId) =>
          withBusy(async () => {
            await removeTelegramUser(chatId);
            await load();
          }, 'Telegram member removed.')
        }
      />

      <TelegramAuditCard />
    </>
  );
}
