export interface DiscoveredReposListProps {
  repos: any[];
  onSelectRepo: (repo: any) => void;
}

export function DiscoveredReposList({ repos, onSelectRepo }: DiscoveredReposListProps) {
  if (repos.length === 0) return null;

  return (
    <div className="card" style={{ background: '#0d1117', marginBottom: 14 }}>
      <h4 style={{ marginTop: 0 }}>Discovered Local Git Repositories ({repos.length})</h4>
      <p className="muted" style={{ marginTop: -6 }}>
        Click any existing repository to auto-fill its path and settings (read-only scan; nothing is
        modified until you register and approve a plan).
      </p>
      <div style={{ maxHeight: 220, overflowY: 'auto', display: 'grid', gap: 6 }}>
        {repos.map((repo) => (
          <div
            key={repo.repoPath}
            className="row"
            style={{
              justifyContent: 'space-between',
              padding: '6px 10px',
              border: '1px solid #30363d',
              borderRadius: 6,
            }}
          >
            <div>
              <strong>{repo.name}</strong> <span className="muted">({repo.currentBranch})</span>
              {repo.hasClaudeMd && (
                <span className="badge info" style={{ marginLeft: 6 }}>
                  CLAUDE.md
                </span>
              )}
              {repo.hasAgentsMd && (
                <span className="badge purple" style={{ marginLeft: 4 }}>
                  AGENTS.md
                </span>
              )}
              {repo.hasDocsDir && (
                <span className="badge ok" style={{ marginLeft: 4 }}>
                  docs/
                </span>
              )}
              <div className="muted" style={{ fontSize: 11 }}>
                {repo.repoPath}
              </div>
            </div>
            <button disabled={repo.alreadyRegistered} onClick={() => onSelectRepo(repo)}>
              {repo.alreadyRegistered ? 'Registered' : 'Use This Repo'}
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
