import { statusBadgeClass } from '../../../utils/statusBadge';

export function ReviewLogCard({ review: r }: { review: any }) {
  return (
    <div className="card" style={{ background: '#0d1117' }}>
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
        <div>
          <strong>{r.task_key}</strong> — Review Attempt #{r.attempt_number}{' '}
          <span className={statusBadgeClass(r.decision)}>{r.decision}</span>
        </div>
        <span className="muted">{new Date(r.created_at).toLocaleString()}</span>
      </div>
      <p dir="auto" style={{ margin: '4px 0 8px' }}>
        {r.summary}
      </p>
      {r.issues?.length > 0 && (
        <ul>
          {r.issues.map((iss: any, i: number) => (
            <li key={i}>
              <strong>[{iss.severity}]</strong> {iss.file}: {iss.description}
            </li>
          ))}
        </ul>
      )}
      {r.fix_prompt && (
        <details open>
          <summary>Corrective Prompt Sent from Claude → Codex</summary>
          <pre dir="auto">{r.fix_prompt}</pre>
        </details>
      )}
    </div>
  );
}
