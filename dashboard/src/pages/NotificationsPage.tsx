import { markNotificationRead } from '../features/notifications/api/notificationsApi';
import { statusBadgeClass } from '../utils/statusBadge';

export interface NotificationsPageProps {
  notifications: any[];
  runAction: (fn: () => Promise<void>) => Promise<void>;
}

export function NotificationsPage({ notifications, runAction }: NotificationsPageProps) {
  return (
    <div className="card">
      <h3>Notifications</h3>
      {notifications.map((n) => (
        <div key={n.id} className="card">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <div>
              <strong>{n.title}</strong>{' '}
              <span className={statusBadgeClass(n.severity)}>{n.severity}</span>
              <span className="muted" style={{ marginLeft: 8 }}>
                {new Date(n.created_at).toLocaleString()}
              </span>
            </div>
            {!n.read_at && (
              <button onClick={() => runAction(() => markNotificationRead(n.id))}>
                Mark Read
              </button>
            )}
          </div>
          <p>{n.message}</p>
        </div>
      ))}
    </div>
  );
}
