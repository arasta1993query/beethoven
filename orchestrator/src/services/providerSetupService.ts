import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import {
  type AgentProviderId,
  isCustomProviderId,
  PROVIDER_DEFINITIONS,
  VALID_PROVIDER_IDS,
} from '../adapters/providerRegistry.js';
import { getCustomProvider } from './customProviderService.js';
import { getProviderProfile } from './providerProfileService.js';
import { eventBus } from './logger.js';

const execFileAsync = promisify(execFile);

export interface ProviderInstallSpec {
  installCommand: string | null;
  installNote: string;
}

export const PROVIDER_INSTALL_SPECS: Record<AgentProviderId, ProviderInstallSpec> = {
  claude: {
    installCommand: 'npm install -g @anthropic-ai/claude-code',
    installNote: 'Installs Claude Code CLI globally via npm.',
  },
  codex: {
    installCommand: 'npm install -g @openai/codex',
    installNote: 'Installs OpenAI Codex CLI globally via npm.',
  },
  gemini: {
    installCommand: 'npm install -g @google/gemini-cli',
    installNote: 'Installs Google Gemini CLI globally via npm.',
  },
  antigravity: {
    installCommand: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
    installNote: 'Installs official Google Antigravity CLI (agy) to ~/.local/bin/agy.',
  },
  opencode: {
    installCommand: 'npm install -g opencode-ai',
    installNote: 'Installs OpenCode multi-provider CLI globally via npm.',
  },
};

export function isValidProviderId(id: string): boolean {
  return VALID_PROVIDER_IDS.includes(id as AgentProviderId) || isCustomProviderId(id);
}

export async function installProviderCli(providerId: string): Promise<{
  ok: boolean;
  exitCode: number | null;
  output: string;
  durationMs: number;
  installCommand: string | null;
}> {
  let installCommand: string | null = null;
  let installNote = 'No install command configured.';

  if (VALID_PROVIDER_IDS.includes(providerId as AgentProviderId)) {
    const spec = PROVIDER_INSTALL_SPECS[providerId as AgentProviderId];
    installCommand = spec.installCommand;
    installNote = spec.installNote;
  } else if (isCustomProviderId(providerId)) {
    const custom = await getCustomProvider(providerId);
    installCommand = custom?.install_command || null;
    installNote = custom ? 'No install command configured for this custom CLI.' : 'Custom provider not found.';
  }

  if (!installCommand) {
    return {
      ok: false,
      exitCode: 1,
      output: installNote,
      durationMs: 0,
      installCommand: null,
    };
  }

  let effectiveCmd = installCommand;
  if (/\bnpm\s+(?:i|install)\s+(?:-g|--global)\b/i.test(effectiveCmd)) {
    effectiveCmd = `if [ -w "$(npm prefix -g 2>/dev/null || echo /nonexistent)" ]; then ${effectiveCmd}; else ${effectiveCmd.replace(/\bnpm\s+(?:i|install)\s+(?:-g|--global)\b/i, 'npm install -g --prefix "$HOME/.local"')}; fi`;
  }

  const startedAt = Date.now();
  return new Promise((resolve) => {
    let output = `$ ${installCommand}\n`;
    const child = spawn('bash', ['-lc', effectiveCmd], {
      env: { ...process.env, CI: 'true' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const onChunk = (buf: Buffer) => {
      const text = buf.toString('utf8');
      output += text;
      eventBus.emitEvent({
        type: 'provider.install.output',
        payload: { providerId, chunk: text },
      });
    };

    child.stdout.on('data', onChunk);
    child.stderr.on('data', onChunk);

    const timer = setTimeout(() => {
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      resolve({
        ok: false,
        exitCode: null,
        output: `${output}\n[Timed out after 5 minutes]`,
        durationMs: Date.now() - startedAt,
        installCommand,
      });
    }, 5 * 60 * 1000);

    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({
        ok: false,
        exitCode: null,
        output: `${output}\n${err.message}`,
        durationMs: Date.now() - startedAt,
        installCommand,
      });
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({
        ok: code === 0,
        exitCode: code,
        output,
        durationMs: Date.now() - startedAt,
        installCommand,
      });
    });
  });
}

async function resolveDesktopEnv(): Promise<NodeJS.ProcessEnv> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  if (process.platform !== 'linux') return env;
  if (env.DISPLAY || env.WAYLAND_DISPLAY) return env;

  // When running inside systemd --user, DISPLAY/WAYLAND_DISPLAY live in the user manager environment
  try {
    const { stdout } = await execFileAsync('systemctl', ['--user', 'show-environment'], {
      timeout: 3_000,
    });
    for (const line of stdout.split('\n')) {
      const idx = line.indexOf('=');
      if (idx <= 0) continue;
      const k = line.slice(0, idx);
      const v = line.slice(idx + 1);
      if (
        k === 'DISPLAY' ||
        k === 'WAYLAND_DISPLAY' ||
        k === 'XAUTHORITY' ||
        k === 'DBUS_SESSION_BUS_ADDRESS' ||
        k === 'XDG_RUNTIME_DIR'
      ) {
        if (!env[k] && v) env[k] = v;
      }
    }
  } catch {
    // non-systemd or headless
  }
  return env;
}

async function commandExists(bin: string): Promise<boolean> {
  try {
    await execFileAsync('which', [bin], { timeout: 2_000 });
    return true;
  } catch {
    return false;
  }
}

export async function openProviderLoginTerminal(providerId: string): Promise<{
  opened: boolean;
  terminal?: string;
  headless?: boolean;
  loginCommand: string;
  message: string;
}> {
  let displayName = providerId;
  let loginCommand = providerId;
  const profile = await getProviderProfile(providerId);
  if (profile) {
    displayName = profile.display_name;
    loginCommand = profile.login_cmd || profile.binary;
  } else if (VALID_PROVIDER_IDS.includes(providerId as AgentProviderId)) {
    const def = PROVIDER_DEFINITIONS[providerId as AgentProviderId];
    displayName = def.displayName;
    loginCommand = def.loginCommand;
  } else if (isCustomProviderId(providerId)) {
    const custom = await getCustomProvider(providerId);
    if (!custom) throw new Error('Custom provider not found');
    displayName = custom.display_name;
    loginCommand = custom.login_command || custom.binary;
  }
  const shellScript = [
    `echo "=== Beethoven — ${displayName} Login ==="`,
    `echo "Running: ${loginCommand}"`,
    `echo ""`,
    loginCommand,
    `echo ""`,
    `echo "Done! Return to Beethoven Dashboard and click Refresh Status."`,
    `exec \${SHELL:-bash}`,
  ].join('; ');

  if (process.platform === 'darwin') {
    const escaped = shellScript.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const child = spawn(
      'osascript',
      ['-e', `tell application "Terminal" to do script "${escaped}"`, '-e', 'tell application "Terminal" to activate'],
      { detached: true, stdio: 'ignore' },
    );
    child.unref();
    return {
      opened: true,
      terminal: 'Terminal.app',
      loginCommand,
      message: `Opened macOS Terminal for ${displayName} login.`,
    };
  }

  const desktopEnv = await resolveDesktopEnv();
  if (!desktopEnv.DISPLAY && !desktopEnv.WAYLAND_DISPLAY) {
    return {
      opened: false,
      headless: true,
      loginCommand,
      message: `Headless environment detected (no GUI display). Run \`${loginCommand}\` directly in your SSH terminal.`,
    };
  }

  const candidates: Array<{ bin: string; args: string[] }> = [
    { bin: 'gnome-terminal', args: ['--', 'bash', '-lc', shellScript] },
    { bin: 'konsole', args: ['-e', 'bash', '-lc', shellScript] },
    { bin: 'xfce4-terminal', args: ['--command', `bash -lc "${shellScript.replace(/"/g, '\\"')}"`] },
    { bin: 'kitty', args: ['bash', '-lc', shellScript] },
    { bin: 'alacritty', args: ['-e', 'bash', '-lc', shellScript] },
    { bin: 'x-terminal-emulator', args: ['-e', 'bash', '-lc', shellScript] },
    { bin: 'xterm', args: ['-e', 'bash', '-lc', shellScript] },
  ];

  for (const c of candidates) {
    if (await commandExists(c.bin)) {
      const child = spawn(c.bin, c.args, {
        env: desktopEnv,
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
      return {
        opened: true,
        terminal: c.bin,
        loginCommand,
        message: `Opened ${c.bin} with \`${loginCommand}\`. Complete login there, then click Refresh Status.`,
      };
    }
  }

  return {
    opened: false,
    headless: true,
    loginCommand,
    message: `No supported desktop terminal emulator found. Run \`${loginCommand}\` in your terminal.`,
  };
}

export async function openProviderLogoutTerminal(providerId: string): Promise<{
  opened: boolean;
  terminal?: string;
  headless?: boolean;
  logoutCommand: string;
  message: string;
}> {
  const profile = await getProviderProfile(providerId);
  const displayName = profile?.display_name || providerId;
  const logoutCommand = profile?.logout_cmd?.trim() || '';
  if (!logoutCommand) {
    return {
      opened: false,
      headless: false,
      logoutCommand: '',
      message: `No logout command configured for ${displayName}. You can set one in Command Profile.`,
    };
  }

  const shellScript = [
    `echo "=== Beethoven — ${displayName} Logout / Switch Account ==="`,
    `echo "Running: ${logoutCommand}"`,
    `echo ""`,
    logoutCommand,
    `echo ""`,
    `echo "Logged out! To sign into a different account, run: ${profile?.login_cmd || providerId}"`,
    `echo "Then return to Beethoven Dashboard and click Refresh Status."`,
    `exec \${SHELL:-bash}`,
  ].join('; ');

  if (process.platform === 'darwin') {
    const escaped = shellScript.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const child = spawn(
      'osascript',
      ['-e', `tell application "Terminal" to do script "${escaped}"`, '-e', 'tell application "Terminal" to activate'],
      { detached: true, stdio: 'ignore' },
    );
    child.unref();
    return {
      opened: true,
      terminal: 'Terminal.app',
      logoutCommand,
      message: `Opened macOS Terminal to log out of ${displayName}.`,
    };
  }

  const desktopEnv = await resolveDesktopEnv();
  if (!desktopEnv.DISPLAY && !desktopEnv.WAYLAND_DISPLAY) {
    return {
      opened: false,
      headless: true,
      logoutCommand,
      message: `Headless environment detected. Run \`${logoutCommand}\` in your SSH terminal.`,
    };
  }

  const candidates: Array<{ bin: string; args: string[] }> = [
    { bin: 'gnome-terminal', args: ['--', 'bash', '-lc', shellScript] },
    { bin: 'konsole', args: ['-e', 'bash', '-lc', shellScript] },
    { bin: 'xfce4-terminal', args: ['--command', `bash -lc "${shellScript.replace(/"/g, '\\"')}"`] },
    { bin: 'kitty', args: ['bash', '-lc', shellScript] },
    { bin: 'alacritty', args: ['-e', 'bash', '-lc', shellScript] },
    { bin: 'x-terminal-emulator', args: ['-e', 'bash', '-lc', shellScript] },
    { bin: 'xterm', args: ['-e', 'bash', '-lc', shellScript] },
  ];

  for (const c of candidates) {
    if (await commandExists(c.bin)) {
      const child = spawn(c.bin, c.args, {
        env: desktopEnv,
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
      return {
        opened: true,
        terminal: c.bin,
        logoutCommand,
        message: `Opened ${c.bin} with \`${logoutCommand}\`. Click Refresh Status after logging out.`,
      };
    }
  }

  return {
    opened: false,
    headless: true,
    logoutCommand,
    message: `No supported desktop terminal emulator found. Run \`${logoutCommand}\` in your terminal.`,
  };
}
