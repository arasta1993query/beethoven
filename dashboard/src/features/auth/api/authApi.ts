import { apiFetch } from '../../../api/client';

export interface LoginPayload {
  username: string;
  password: string;
}

export function login(payload: LoginPayload) {
  return apiFetch<{ token: string }>('/auth/login', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}
