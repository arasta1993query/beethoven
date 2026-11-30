# Beethoven Agent Prompt Templates

Beethoven uses deterministic, role-scoped prompt templates implemented in `orchestrator/src/services/prompts.ts` and validated with JSON Schemas in `orchestrator/src/schemas/contracts.ts`.

## Claude Code (Architect, Planner, Reviewer, Documentation Lead)
1. **Refinement (`buildRefinementPrompt`)**
   - Uses persistent `--session-id` / `--resume` per project.
   - Collaborates with the user on requirements, architecture, business rules, and docs.
2. **Planning (`buildPlanningPrompt` + `PLAN_JSON_SCHEMA`)**
   - Runs read-only (`--tools Read,Glob,Grep`) with `--json-schema`.
   - Outputs milestone, summary, and dependency-linked tasks validated by `PlanOutputSchema` and cycle detection.
3. **Independent Code Review (`buildClaudeReviewPrompt` + `REVIEW_JSON_SCHEMA`)**
   - Runs read-only (`--tools Read,Glob,Grep`) with `--json-schema`.
   - Receives actual `git diff`, changed files, verification command outputs, scope violations, and previous review attempts.
   - Outputs `approved | rejected | blocked | human_review_required`, structured `issues[]`, and `fixPrompt`.
4. **Documentation Update (`buildClaudeDocsUpdatePrompt` + `DOCS_UPDATE_JSON_SCHEMA`)**
   - Runs after task approval with `--allowedTools Read,Glob,Grep,Edit,Write`.
   - Updates `docs/`, `CLAUDE.md`, `AGENTS.md`, or `README.md` without altering feature code.

## OpenAI Codex (Implementation & Bug Fixing)
1. **Implementation (`buildCodexImplementationPrompt`)**
   - Runs inside an isolated Git worktree (`codex exec --json -C <worktree> -s workspace-write --approve-for-me`).
   - Persists the official `thread_id` emitted by Codex in `agent_sessions`.
2. **Correction / Fix (`buildCodexFixPrompt`)**
   - Resumes the **same** Codex session (`codex exec resume <thread_id>`) in the **same** Git worktree.
   - If the session becomes unavailable, logs an incident and reconstructs context from persisted task history and repository state.
