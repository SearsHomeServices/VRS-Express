// Automatic "Send to VRS AI for review" (VRS_AI_AUTO_REVIEW_ENABLED, default
// off, server/featureFlags.ts isVrsAiAutoReviewEnabled).
//
// Every new AHS / First American authorization ticket (technician submit,
// resubmission, external API, SASHA intake) is sent to VRS AI's
// POST /vrs/authorize with hold_for_review: true, review_source
// "vrs_express" through sendSubmissionForVrsAiReview (server/vrs-ai-review.ts).
// VRS AI holds it in its dashboard operator queue; the operator's approval
// there places the call. The ticket stays in the Express queue unchanged.
//
//   - Fire-and-forget: never blocks the submit response or the SMS.
//   - Idempotent: one send in flight per ticket in this process; a ticket
//     VRS AI already has (bridge row with a provider call id, or a "[VRS AI
//     review] Sent ..." note) is never sent again; the bridge path's
//     compare-and-set (markDispatching) and VRS AI's own 409 dedupe cover
//     anything else.
//   - Retries: none on a refusal (VRS AI 4xx, or a local refusal). VRS AI
//     429 / 5xx / timeout / network: up to 3 retries in-process with backoff,
//     then the sweeper (every 5 minutes) picks the ticket up again while it
//     is open and under 48 hours old.
//   - Refusals: a staff note "[VRS AI review] Not sent: <reason>; missing:
//     <fields>", once per distinct reason. The sweeper skips the ticket from
//     then on; the manual button (VRS_AI_REVIEW_BUTTON_ENABLED) can resend.
//
// VRS AI's result for a ticket it held closes the Express ticket without an
// Express claim or Stage 1 approval (isVrsAiHeldReviewTicket, used by the
// call-result route and the signed webhook in server/routes.ts).
import { isVrsAiWarrantyType } from "@shared/warranty";
import {
  VRS_AI_REVIEW_NOTE_PREFIX,
  VRS_AI_REVIEW_SENT_NOTE_PREFIX,
  VRS_AI_REVIEW_BRIDGE_STATE,
  sendSubmissionForVrsAiReview,
  type VrsAiReviewDeps,
  type VrsAiReviewSendResult,
} from "./vrs-ai-review";

export const VRS_AI_AUTO_REVIEW_NOT_SENT_PREFIX = `${VRS_AI_REVIEW_NOTE_PREFIX} Not sent: `;
// Delays before retry 1, 2 and 3 after a retryable failure.
export const VRS_AI_AUTO_REVIEW_RETRY_DELAYS_MS = [2_000, 10_000, 30_000] as const;
export const VRS_AI_AUTO_REVIEW_SWEEP_MS = 5 * 60 * 1000;
export const VRS_AI_AUTO_REVIEW_SWEEP_WINDOW_MS = 48 * 60 * 60 * 1000;
export const VRS_AI_AUTO_REVIEW_SWEEP_BATCH = 10;

export type VrsAiAutoReviewSource = "technician" | "sasha" | "sweeper";

type EligibilityFields = {
  requestType: string | null;
  warrantyType: string | null;
  ticketStatus: string | null;
  submissionApproved?: boolean | null;
};

// AHS / First American authorization tickets still open in the queue (queued,
// or claimed and pending) and not yet approved at Stage 1.
export function isVrsAiAutoReviewEligible(submission: EligibilityFields): boolean {
  return (
    submission.requestType === "authorization" &&
    isVrsAiWarrantyType(submission.warrantyType) &&
    (submission.ticketStatus === "queued" || submission.ticketStatus === "pending") &&
    submission.submissionApproved !== true
  );
}

export interface VrsAiAutoReviewDeps {
  isEnabled(): boolean;
  review: VrsAiReviewDeps;
  // The account auto-review notes are written as (VRS_EXTERNAL_API).
  getSystemActor(): Promise<{ id: number; role: string } | undefined>;
  // Sweeper: ticket ids to try (see DrizzleVrsBridgeStore.listVrsAiAutoReviewCandidates).
  listCandidates?(since: Date, limit: number): Promise<number[]>;
  sleep?(ms: number): Promise<void>;
  now?(): Date;
  log?(message: string): void;
}

export type VrsAiAutoReviewOutcome =
  | { kind: "sent"; callId: string; state: string; attempts: number; bridgeRow?: string }
  | { kind: "skipped"; reason: string }
  | { kind: "refused"; reason: string; noted: boolean; attempts: number }
  | { kind: "retry_later"; reason: string; attempts: number };

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function refusalReason(result: Extract<VrsAiReviewSendResult, { kind: "error" }>): string {
  const reason = result.refusalCode && !result.message.includes(result.refusalCode)
    ? `${result.refusalCode}: ${result.message}`
    : result.message;
  return reason.replace(/\s+/g, " ").trim().slice(0, 500);
}

export function buildVrsAiAutoReviewRefusalNote(reason: string, missingFields: readonly string[] = []): string {
  return `${VRS_AI_AUTO_REVIEW_NOT_SENT_PREFIX}${reason}; missing: ${missingFields.length ? missingFields.join(", ") : "none"}`;
}

export function createVrsAiAutoReview(deps: VrsAiAutoReviewDeps) {
  const inFlight = new Set<number>();
  const sleep = deps.sleep ?? defaultSleep;
  const log = deps.log ?? ((message: string) => console.log(message));

  async function attempt(submissionId: number, source: VrsAiAutoReviewSource): Promise<VrsAiAutoReviewOutcome> {
    let attempts = 0;
    for (;;) {
      const submission = await deps.review.getSubmission(submissionId);
      if (!submission) return { kind: "skipped", reason: "ticket not found" };
      if (!isVrsAiAutoReviewEligible(submission)) {
        return { kind: "skipped", reason: "not an open AHS / First American authorization ticket" };
      }
      const actor = await deps.getSystemActor();
      if (!actor) return { kind: "retry_later", reason: "system account VRS_EXTERNAL_API not found", attempts };

      attempts++;
      const result = await sendSubmissionForVrsAiReview(deps.review, submission, actor, { recordBridgeRow: true });
      if (result.kind === "sent") {
        log(
          `[vrs-ai-auto-review] submission ${submissionId} (${source}): sent call ${result.callId} state ${result.state} via ${result.via}${result.held ? "" : " (not held)"}${result.bridgeRow ? ` row ${result.bridgeRow}` : ""}`,
        );
        return { kind: "sent", callId: result.callId, state: result.state, attempts, bridgeRow: result.bridgeRow };
      }
      if (result.code === "VRS_AI_ALREADY_SENT") {
        return { kind: "skipped", reason: `already with VRS AI${result.callId ? ` as call ${result.callId}` : ""}` };
      }
      if (result.code === "VRS_AI_NOT_CONFIGURED" || result.code === "VRS_AI_DISPATCH_IN_PROGRESS") {
        log(`[vrs-ai-auto-review] submission ${submissionId} (${source}): ${result.code}`);
        return { kind: "retry_later", reason: result.code, attempts };
      }
      if (!result.retryable) {
        const reason = refusalReason(result);
        const body = buildVrsAiAutoReviewRefusalNote(reason, result.missingFields);
        const notes = await deps.review.getNotes(submissionId);
        const already = notes.some((note) => (note.body ?? "").startsWith(`${VRS_AI_AUTO_REVIEW_NOT_SENT_PREFIX}${reason};`));
        if (!already) {
          await deps.review.createNote({
            submissionId,
            authorId: actor.id,
            authorRole: actor.role,
            visibility: "staff_only",
            body,
          });
        }
        log(`[vrs-ai-auto-review] submission ${submissionId} (${source}): refused (${result.status}${result.refusalCode ? ` ${result.refusalCode}` : ""})`);
        return { kind: "refused", reason, noted: !already, attempts };
      }
      const retry = attempts - 1;
      if (retry >= VRS_AI_AUTO_REVIEW_RETRY_DELAYS_MS.length) {
        log(`[vrs-ai-auto-review] submission ${submissionId} (${source}): ${attempts} attempts failed (${result.status}); the sweeper retries`);
        return { kind: "retry_later", reason: refusalReason(result), attempts };
      }
      await sleep(VRS_AI_AUTO_REVIEW_RETRY_DELAYS_MS[retry]);
    }
  }

  // Sends now (awaitable). A second call while one is running is skipped.
  async function sendNow(submissionId: number, source: VrsAiAutoReviewSource): Promise<VrsAiAutoReviewOutcome> {
    if (!deps.isEnabled()) return { kind: "skipped", reason: "VRS_AI_AUTO_REVIEW_ENABLED is off" };
    if (inFlight.has(submissionId)) return { kind: "skipped", reason: "a send is already running" };
    inFlight.add(submissionId);
    try {
      return await attempt(submissionId, source);
    } finally {
      inFlight.delete(submissionId);
    }
  }

  // Fire-and-forget hook for ticket creation. Synchronous checks only; the
  // send runs in the background and never throws to the caller.
  function schedule(
    submission: EligibilityFields & { id: number },
    source: VrsAiAutoReviewSource,
  ): boolean {
    try {
      if (!deps.isEnabled() || !isVrsAiAutoReviewEligible(submission)) return false;
      void sendNow(submission.id, source).catch((error) => {
        console.error(
          `[vrs-ai-auto-review] submission ${submission.id} (${source}) failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
      return true;
    } catch (error) {
      console.error(`[vrs-ai-auto-review] schedule failed: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }

  // SASHA intake hook: only the ticket id is known there.
  function scheduleById(submissionId: number, source: VrsAiAutoReviewSource): void {
    if (!deps.isEnabled()) return;
    void sendNow(submissionId, source).catch((error) => {
      console.error(
        `[vrs-ai-auto-review] submission ${submissionId} (${source}) failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  }

  let sweeping = false;
  // One pass: a small batch, one ticket at a time.
  async function sweep(): Promise<{ tried: number; sent: number }> {
    if (!deps.isEnabled() || !deps.listCandidates || sweeping) return { tried: 0, sent: 0 };
    if (!deps.review.resolveConfig()) return { tried: 0, sent: 0 };
    sweeping = true;
    try {
      const now = deps.now?.() ?? new Date();
      const ids = await deps.listCandidates(
        new Date(now.getTime() - VRS_AI_AUTO_REVIEW_SWEEP_WINDOW_MS),
        VRS_AI_AUTO_REVIEW_SWEEP_BATCH,
      );
      let sent = 0;
      for (const id of ids) {
        try {
          const outcome = await sendNow(id, "sweeper");
          if (outcome.kind === "sent") sent++;
        } catch (error) {
          console.error(`[vrs-ai-auto-review] sweep of submission ${id} failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      return { tried: ids.length, sent };
    } finally {
      sweeping = false;
    }
  }

  function startSweeper(intervalMs = VRS_AI_AUTO_REVIEW_SWEEP_MS): ReturnType<typeof setInterval> {
    const timer = setInterval(() => {
      void sweep().catch((error) => {
        console.error(`[vrs-ai-auto-review] sweep failed: ${error instanceof Error ? error.message : String(error)}`);
      });
    }, intervalMs);
    timer.unref?.();
    return timer;
  }

  return { schedule, scheduleById, sendNow, sweep, startSweeper };
}

export type VrsAiAutoReview = ReturnType<typeof createVrsAiAutoReview>;

// True when VRS AI's result for `callIds` may close the ticket without an
// Express claim or Stage 1 approval: the flag is on and the ticket was sent
// to VRS AI with hold_for_review and VRS AI reported it held for THAT call
// (the "[VRS AI review] Sent ... as call <id> (state pending_approval)" note
// without "did not report it as held", or a bridge row in state "reviewing"
// carrying that call id). A call VRS AI did not hold (an older VRS AI that
// dialed straight away) never qualifies: nobody approved it.
export async function isVrsAiHeldReviewTicket(
  deps: {
    isEnabled(): boolean;
    getNotes(submissionId: number): Promise<readonly { body: string }[]>;
  },
  input: {
    submissionId: number;
    callIds: readonly (string | null | undefined)[];
    bridge?: { submissionId: number; providerCallId?: string | null; state: string } | null;
  },
): Promise<boolean> {
  if (!deps.isEnabled()) return false;
  const callIds = new Set(input.callIds.filter((id): id is string => typeof id === "string" && id.length > 0));
  if (callIds.size === 0) return false;
  const bridge = input.bridge;
  if (
    bridge &&
    bridge.submissionId === input.submissionId &&
    bridge.providerCallId &&
    callIds.has(bridge.providerCallId) &&
    bridge.state === VRS_AI_REVIEW_BRIDGE_STATE
  ) {
    return true;
  }
  const notes = await deps.getNotes(input.submissionId);
  return notes.some((note) => {
    const body = note.body ?? "";
    if (!body.startsWith(VRS_AI_REVIEW_SENT_NOTE_PREFIX)) return false;
    if (body.includes("did not report it as held")) return false;
    const callId = body.slice(VRS_AI_REVIEW_SENT_NOTE_PREFIX.length).split(" ")[0];
    return callIds.has(callId) && body.includes("(state pending_approval)");
  });
}
