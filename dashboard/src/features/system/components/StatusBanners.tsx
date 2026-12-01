export interface StatusBannersProps {
  error: string;
  success: string;
  onDismissError: () => void;
  onDismissSuccess: () => void;
}

export function StatusBanners({
  error,
  success,
  onDismissError,
  onDismissSuccess,
}: StatusBannersProps) {
  return (
    <>
      {error && (
        <div
          className="card"
          style={{
            borderColor: '#f85149',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 12,
          }}
        >
          <div>
            <strong>Error:</strong> {error}
          </div>
          <button
            type="button"
            aria-label="Dismiss error"
            onClick={onDismissError}
            style={{ padding: '2px 8px', fontSize: 13 }}
          >
            ×
          </button>
        </div>
      )}
      {success && (
        <div
          className="card"
          style={{
            borderColor: '#3fb950',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 12,
          }}
        >
          <div>{success}</div>
          <button
            type="button"
            aria-label="Dismiss notice"
            onClick={onDismissSuccess}
            style={{ padding: '2px 8px', fontSize: 13 }}
          >
            ×
          </button>
        </div>
      )}
    </>
  );
}
