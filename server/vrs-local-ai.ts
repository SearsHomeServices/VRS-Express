// Optional "Use Local AI (beta)" at Stage 1 "Approve & Send to VRS AI".
//
// Only users listed in VRS_LOCAL_AI_USERS (comma-separated Express login IDs,
// i.e. users.rac_id, case-insensitive) see the choice. Empty or unset: nobody.
// The server re-checks the list on every approve, so a flag sent by anyone
// else is ignored and the approve behaves exactly as without it.
//
// When honored, the VRS AI POST /vrs/authorize body carries two extra
// top-level fields, merged after the contract parse (extraFields in
// sendVrsAuthorizeRequest):
//   ai_engine: "local"
//   ai_engine_requested_by: <login ID, max 80 chars>
// VRS AI runs the call on Local AI when it can, otherwise on the standard
// engine. Results, callbacks, statuses and reports are unchanged.
//
// Tracking, no schema change: a staff-only submission_notes row whose body
// starts with LOCAL_AI_NOTE_PREFIX, plus an agent_activity_log event
// "vrs_local_ai_requested" (details: submissionId, callId).
export const LOCAL_AI_USERS_ENV = "VRS_LOCAL_AI_USERS";
export const LOCAL_AI_ENGINE = "local";
export const LOCAL_AI_REQUESTED_BY_MAX = 80;
export const LOCAL_AI_NOTE_PREFIX = "[VRS AI] Local AI requested";
export const LOCAL_AI_ACTIVITY_EVENT = "vrs_local_ai_requested";

export interface LocalAiEngineFields {
  ai_engine: typeof LOCAL_AI_ENGINE;
  ai_engine_requested_by: string;
}

export function parseLocalAiUsers(
  env: Record<string, string | undefined> = process.env,
): Set<string> {
  const raw = env[LOCAL_AI_USERS_ENV] ?? "";
  return new Set(
    raw
      .split(",")
      .map((entry) => entry.trim().toLowerCase())
      .filter(Boolean),
  );
}

export function isLocalAiUser(
  loginId: string | null | undefined,
  env: Record<string, string | undefined> = process.env,
): boolean {
  const id = (loginId ?? "").trim().toLowerCase();
  if (!id) return false;
  return parseLocalAiUsers(env).has(id);
}

// The extra /vrs/authorize fields, or undefined when the approve must go out
// exactly as today: the box was not ticked (only a literal true counts) or
// the user is not on the list.
export function resolveLocalAiEngineFields(options: {
  requested: unknown;
  loginId: string | null | undefined;
  env?: Record<string, string | undefined>;
}): LocalAiEngineFields | undefined {
  if (options.requested !== true) return undefined;
  if (!isLocalAiUser(options.loginId, options.env)) return undefined;
  return {
    ai_engine: LOCAL_AI_ENGINE,
    ai_engine_requested_by: (options.loginId ?? "").trim().slice(0, LOCAL_AI_REQUESTED_BY_MAX),
  };
}

export function buildLocalAiNote(requestedBy: string, callId: string): string {
  return `${LOCAL_AI_NOTE_PREFIX} by ${requestedBy} for VRS AI call ${callId}.`;
}

export interface LocalAiTrackingEntry {
  submissionId: number;
  authorId: number;
  authorRole: string;
  requestedBy: string;
  callId: string;
}

// Writes the tracking marker for an accepted Local AI request: the staff-only
// note, then the activity event. Best-effort: VRS AI already has the call, so
// a failed write is logged and never fails the approve.
export async function recordLocalAiRequest(
  deps: {
    createNote(note: {
      submissionId: number;
      authorId: number;
      authorRole: string;
      visibility: "staff_only";
      body: string;
    }): Promise<unknown>;
    logActivity(userId: number, eventType: string, details: Record<string, unknown>): Promise<unknown>;
  },
  entry: LocalAiTrackingEntry,
): Promise<void> {
  try {
    await deps.createNote({
      submissionId: entry.submissionId,
      authorId: entry.authorId,
      authorRole: entry.authorRole,
      visibility: "staff_only",
      body: buildLocalAiNote(entry.requestedBy, entry.callId),
    });
  } catch (err) {
    console.error(`[local-ai] note failed for submission ${entry.submissionId}:`, err instanceof Error ? err.message : String(err));
  }
  try {
    await deps.logActivity(entry.authorId, LOCAL_AI_ACTIVITY_EVENT, {
      submissionId: entry.submissionId,
      callId: entry.callId,
    });
  } catch (err) {
    console.error(`[local-ai] activity log failed for submission ${entry.submissionId}:`, err instanceof Error ? err.message : String(err));
  }
}
