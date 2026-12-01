import { apiFetch } from '../../../api/client';

export function listNotifications() {
  return apiFetch<{ notifications: any[] }>('/notifications');
}

export function markNotificationRead(notificationId: string) {
  return apiFetch<void>(`/notifications/${notificationId}/read`, {
    method: 'POST',
  });
}
