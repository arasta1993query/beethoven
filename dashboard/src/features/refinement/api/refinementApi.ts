import { apiFetch } from '../../../api/client';

export interface SendRefinementMessagePayload {
  message: string;
  allowDocEdits: boolean;
  attachSessionId?: string;
}

export interface StartCouncilSessionPayload {
  title?: string;
  topic: string;
  referenceUrls: string[];
  referenceContext: string;
  selectedRoles: string[];
}

export function sendRefinementMessage(projectId: string, payload: SendRefinementMessagePayload) {
  return apiFetch<void>(`/projects/${projectId}/refinement/message`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function generateStructuredPlan(projectId: string, additionalInstructions: string) {
  return apiFetch<void>(`/projects/${projectId}/plan/generate`, {
    method: 'POST',
    body: JSON.stringify({ additionalInstructions }),
  });
}

export function listCouncilSessions<TSession = any, TRole = any>(projectId: string) {
  return apiFetch<{ sessions: TSession[]; roles: TRole[] }>(`/projects/${projectId}/council`);
}

export function getCouncilSession<TSession = any, TContribution = any>(sessionId: string) {
  return apiFetch<{ session: TSession; contributions: TContribution[] }>(`/council/${sessionId}`);
}

export function startCouncilSession<TSession = any>(
  projectId: string,
  payload: StartCouncilSessionPayload,
) {
  return apiFetch<{ session: TSession }>(`/projects/${projectId}/council`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function sendCouncilFollowup(sessionId: string, feedback: string) {
  return apiFetch(`/council/${sessionId}/followup`, {
    method: 'POST',
    body: JSON.stringify({ feedback }),
  });
}

export function generateCouncilDocs(sessionId: string, instructions?: string) {
  return apiFetch(`/council/${sessionId}/generate-docs`, {
    method: 'POST',
    body: JSON.stringify({ instructions }),
  });
}

export function syncCouncilToRoadmap(sessionId: string) {
  return apiFetch(`/council/${sessionId}/to-roadmap`, {
    method: 'POST',
  });
}
