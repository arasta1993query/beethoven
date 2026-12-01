import { useState } from 'react';
import { setToken } from '../api/client';
import { login } from '../features/auth/api/authApi';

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
      const res = await login({ username, password });
      setToken(res.token);
      onSuccess();
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : 'Login failed');
    }
  }

  return (
    <div className="login-shell">
      <div className="login-box">
        <div className="brand" style={{ marginBottom: 14 }}>
          <div className="brand-mark" aria-hidden="true">
            B
          </div>
          <div>
            <h2 style={{ margin: 0, fontSize: 19 }}>Beethoven</h2>
            <div className="muted">AI Development Orchestrator</div>
          </div>
        </div>
        <p className="muted" style={{ marginBottom: 18 }}>
          Sign in to manage Claude Code &amp; Codex autonomous workflows.
        </p>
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
          {loginError && <p style={{ color: '#f87171', fontSize: 13 }}>{loginError}</p>}
          <button type="submit" className="primary" style={{ width: '100%', marginTop: 6 }}>
            Sign In
          </button>
        </form>
      </div>
    </div>
  );
}
