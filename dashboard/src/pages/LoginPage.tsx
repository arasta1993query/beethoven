import { useState } from 'react';
import { apiFetch, setToken } from '../api/client';

export interface LoginPageProps {
  onSuccess: () => void;
}

export function LoginPage({ onSuccess }: LoginPageProps) {
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [loginError, setLoginError] = useState('');

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setLoginError('');
    try {
      const res = await apiFetch<{ token: string }>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      });
      setToken(res.token);
      onSuccess();
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : 'Login failed');
    }
  }

  return (
    <div className="login-box">
      <h2 style={{ marginTop: 0 }}>Beethoven Orchestrator</h2>
      <p className="muted">Sign in to manage Claude Code &amp; Codex autonomous workflows.</p>
      <form onSubmit={handleLogin}>
        <div className="field">
          <label>Username</label>
          <input value={username} onChange={(e) => setUsername(e.target.value)} />
        </div>
        <div className="field">
          <label>Password</label>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>
        {loginError && <p style={{ color: '#f85149', fontSize: 13 }}>{loginError}</p>}
        <button type="submit" className="primary" style={{ width: '100%' }}>
          Sign In
        </button>
      </form>
    </div>
  );
}
