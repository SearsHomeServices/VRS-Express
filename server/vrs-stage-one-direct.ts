// Stage 1 "Send to VRS AI" for an AHS / First American authorization ticket
// that has no VRS AI bridge row (a technician ticket whose AHS details were
// never saved, so the card would say "Approve Submission").
//
// Only for users in VRS_LOCAL_AI_USERS (server/vrs-local-ai.ts), only while
// VRS_AI_CALLS_ENABLED is on, and only when the user leaves "Send to VRS AI"
// ticked in the Stage 1 confirm dialog. Everyone else, and every other
// ticket, is unchanged.
//
// The request is the best-effort one the "Send to VRS AI for review" path
// builds (buildVrsAiReviewPayload: the AHS details when complete, otherwise
// what the ticket carries), sent WITHOUT hold_for_review, so VRS AI dials as
// for any Stage 1 approval. VRS AI validates it; a refusal is shown to the
// user and Stage 1 is not approved (untick "Send to VRS AI" to approve
// manually). Once accepted, the call id goes on a new app-origin bridge row so
// VRS AI's result closes the ticket the usual way.
//
// Tracking: a staff-only note "[VRS AI] Sent from Stage 1 by <ID> as call
// <id> (state <state>)." Ids, states and field names only, never values.
import { isVrsAiWarrantyType } from "@shared/warranty";
import type { VrsAuthorizeRequest } from "./vrs-sasha-contract";
import { buildVrsAuthorizeEnrichmentCandidates, resolveVrsPhotoUrls } from "./vrs-sasha-queue";
import type { VrsStageOneBridgeResult } from "./vrs-stage-one-bridge";
import {
  buildVrsAiReviewPayload,
  missingReviewFields,
  recordDirectVrsAiCall,
  type ReviewSubmission,
  type VrsAiReviewDeps,
} from "./vrs-ai-review";

export const STAGE_ONE_DIRECT_NOTE_PREFIX = "[VRS AI] Sent from Stage 1 by ";

export async function sendStageOneWithoutBridge(
  deps: Pick<VrsAiReviewDeps, "resolveConfig" | "getUser" | "send" | "store" | "createNote" | "signObjectPhotoUrl">,
  submission: ReviewSubmission,
  actor: { id: number; role: string; loginId: string },
  options?: { extraFields?: Record<string, unknown> },
): Promise<VrsStageOneBridgeResult> {
  if (submission.requestType !== "authorization" || !isVrsAiWarrantyType(submission.warrantyType)) {
    return { kind: "not_applicable" };
  }
  const config = deps.resolveConfig();
  if (!config) {
    return {
      kind: "http_error",
      status: 503,
      code: "VRS_AI_NOT_CONFIGURED",
      message: "VRS AI is not configured on this server, so nothing was sent. Untick “Send to VRS AI” to approve manually.",
    };
  }

  const technician = await deps.getUser(submission.technicianId);
  const payload = buildVrsAiReviewPayload(submission, technician);
  const missing = missingReviewFields(payload);
  try {
    const candidates = buildVrsAuthorizeEnrichmentCandidates({ submissionPhotos: submission.photos }).appliancePhotos ?? [];
    const current = payload.appliance_photos;
    if (candidates.length && (!Array.isArray(current) || current.length === 0)) {
      payload.appliance_photos = (await resolveVrsPhotoUrls(candidates, deps.signObjectPhotoUrl)).urls;
    }
  } catch {
    // Photos are optional; send without them.
  }

  let result: Awaited<ReturnType<VrsAiReviewDeps["send"]>>;
  try {
    result = await deps.send({
      ...config,
      payload: payload as unknown as VrsAuthorizeRequest,
      skipSourceParse: true,
      includeErrorDetail: true,
      ...(options?.extraFields ? { extraFields: { ...options.extraFields } } : {}),
    });
  } catch (error) {
    result = { kind: "failed", message: error instanceof Error ? error.message : String(error) };
  }

  const missingText = missing.length ? ` Not on the ticket: ${missing.join(", ")}.` : "";
  if (result.kind === "accepted") {
    const state = result.rawState ?? result.state;
    if (result.duplicate) {
      return {
        kind: "http_error",
        status: 409,
        code: "VRS_AI_ALREADY_SENT",
        message: `VRS AI already has call ${result.callId} for this service order (${state}), so nothing new was sent. Approve it in the VRS AI dashboard, or untick “Send to VRS AI” to approve manually.`,
      };
    }
    const row = await recordDirectVrsAiCall(deps, submission, technician, payload, result.callId, result.state);
    const rowText = row === "recorded" || row === "existing"
      ? ""
      : ` The call was not linked to this ticket (${row}); VRS AI's result may not close it.`;
    try {
      await deps.createNote({
        submissionId: submission.id,
        authorId: actor.id,
        authorRole: actor.role,
        visibility: "staff_only",
        body: `${STAGE_ONE_DIRECT_NOTE_PREFIX}${actor.loginId} as call ${result.callId} (state ${state}).${missingText}${rowText}`,
      });
    } catch (error) {
      console.error(`[stage1-direct] note for submission ${submission.id} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    return { kind: "direct_accepted", callId: result.callId, state: result.state };
  }
  if (result.kind === "rate_limited") {
    return { kind: "http_error", status: 429, code: "VRS_AI_RATE_LIMITED", message: result.message };
  }
  return {
    kind: "http_error",
    status: result.status === 422 || result.status === 400 ? 422 : 502,
    code: "VRS_AI_DISPATCH_FAILED",
    message: `VRS AI did not accept this ticket: ${result.message}${missingText} Nothing was approved. Fix the ticket and try again, or untick “Send to VRS AI” to approve manually.`,
  };
}
