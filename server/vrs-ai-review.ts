// "Send to VRS AI for review" — any ticket, behind VRS_AI_REVIEW_BUTTON_ENABLED.
//
//   GET  /api/submissions/:id/vrs-ai-review   button state (enabled / sent)
//   POST /api/submissions/:id/vrs-ai-review   send the ticket, held for review
//
// The ticket goes to VRS AI's POST /vrs/authorize with hold_for_review: true
// and review_source: "vrs_express". VRS AI stores it as pending_approval and
// does NOT dial: an operator approves (dials) or rejects it in the VRS AI
// dashboard. Nothing here touches the Stage 1 "Approve & Send to VRS AI" flow.
//
// Two paths, no schema change:
//   - The ticket has an undispatched bridge row (SASHA, or an AHS/FA ticket
//     enrolled at Stage 1): the existing dispatchVrsAiForSubmission sends the
//     stored request, so its validation, partner rules and photo signing all
//     apply, and the row records the VRS AI call id with state "reviewing".
//     VRS AI's result webhook then lands on that row as usual.
//   - No bridge row (any other ticket): a best-effort request is built from
//     the ticket and sent as-is; VRS AI validates it and a 422 is shown to the
//     user. The call id is kept in a staff-only note (no new columns). VRS
//     AI's result for such a ticket is reviewed in the VRS AI dashboard; the
//     Express webhook answers 404 for its call id and VRS AI does not retry.
//
// Automatic sends (server/vrs-ai-auto-review.ts, VRS_AI_AUTO_REVIEW_ENABLED)
// use the same function with recordBridgeRow: on the direct path the call id
// VRS AI accepted is then also recorded on an app-origin bridge row (AHS /
// First American authorization tickets only), so VRS AI's results route to
// the ticket. Held sends skip the local appliance-age gate: the VRS AI
// operator fills the age in before approving.
//
// Staff only. Notes and logs carry ids, states and field names, never values.
import { randomUUID } from "crypto";
import type { Express, RequestHandler } from "express";
import type { Submission } from "@shared/schema";
import { VRS_AI_PARTNER_IDS, WARRANTY_PROVIDER_LABELS, isVrsAiWarrantyType, type WarrantyType } from "@shared/warranty";
import type { AuthenticatedRequest } from "./middleware/auth";
import { buildAppVrsAuthorizePayload, toE164UsPhone } from "./vrs-app-enroll";
import {
  buildVrsAuthorizeEnrichmentCandidates,
  dispatchVrsAiForSubmission,
  resolveVrsPhotoUrls,
  type VrsAiClient,
  type VrsBridgeStore,
} from "./vrs-sasha-queue";
import type { sendVrsAuthorizeRequest, VrsAuthorizeRequest } from "./vrs-sasha-contract";
import type { VrsStageOneBridgeConfig } from "./vrs-stage-one-bridge";
import type { NewVrsBridgeIntake, RecordAcceptedReviewCallResult } from "./vrs-sasha-store";
import { VRS_APP_ORIGIN_CALLBACK_URL, type VrsStoredAuthorizeRequest } from "./vrs-sasha-queue";

export const VRS_AI_REVIEW_ROLES = ["vrs_agent", "admin", "super_admin"] as const;
export const VRS_AI_REVIEW_SOURCE = "vrs_express";
export const VRS_AI_REVIEW_NOTE_PREFIX = "[VRS AI review]";
export const VRS_AI_REVIEW_HOLD_FIELDS = {
  hold_for_review: true,
  review_source: VRS_AI_REVIEW_SOURCE,
} as const;
// Bridge state recorded for a ticket VRS AI is holding for review. Already an
// active bridge state (ACTIVE_VRS_BRIDGE_STATES), so no new values.
export const VRS_AI_REVIEW_BRIDGE_STATE = "reviewing";

// Fields VRS AI uses on a partner call. Reported (names only) when blank so
// the user knows what the VRS AI operator will have to fill in.
const REVIEW_FIELDS_WORTH_HAVING = [
  "brand",
  "model_number",
  "serial_number",
  "appliance_age",
  "parts",
  "labor_amount",
  "customer_name",
  "service_address",
  "cta_no",
  "failure_cause",
] as const;

export interface VrsAiReviewStatus {
  enabled: boolean;
  sent: boolean;
  callId: string | null;
  state: string | null;
  via: "bridge" | "direct" | null;
}

export type ReviewSubmission = Pick<
  Submission,
  | "id"
  | "technicianId"
  | "racId"
  | "serviceOrder"
  | "districtCode"
  | "applianceType"
  | "applianceKind"
  | "requestType"
  | "warrantyType"
  | "warrantyProvider"
  | "issueDescription"
  | "estimateAmount"
  | "partNumbers"
  | "photos"
  | "phone"
  | "phoneOverride"
  | "technicianLdapId"
  | "ticketStatus"
  | "stage1Status"
  | "submissionApproved"
  | "procId"
  | "clientNm"
  | "ahsDetails"
  | "createdAt"
>;

export interface VrsAiReviewDeps {
  authenticateToken: RequestHandler;
  requireRole: (...roles: string[]) => RequestHandler;
  isEnabled(): boolean;
  getSubmission(id: number): Promise<ReviewSubmission | undefined>;
  getUser(id: number): Promise<{ name?: string | null; racId?: string | null } | undefined>;
  store: Pick<VrsBridgeStore, "getBySubmissionId" | "markDispatching" | "markAccepted" | "markDispatchFailed"> & {
    // Direct path with recordBridgeRow (server/vrs-sasha-store.ts).
    recordAcceptedReviewCall?(
      input: NewVrsBridgeIntake,
      providerCallId: string,
      state: string,
    ): Promise<RecordAcceptedReviewCallResult>;
  };
  resolveConfig(): VrsStageOneBridgeConfig | undefined;
  send: typeof sendVrsAuthorizeRequest;
  signObjectPhotoUrl?: (objectPath: string) => Promise<string>;
  getNotes(submissionId: number): Promise<readonly { body: string }[]>;
  createNote(note: {
    submissionId: number;
    authorId: number;
    authorRole: string;
    visibility: "staff_only";
    body: string;
  }): Promise<unknown>;
  // The manual POST route: record the accepted call on a bridge row too
  // (VRS_AI_AUTO_REVIEW_ENABLED). Omitted: never.
  recordBridgeRow?(): boolean;
}

export type VrsAiReviewSendResult =
  | {
      kind: "sent";
      callId: string;
      state: string;
      held: boolean;
      duplicate: boolean;
      via: "bridge" | "direct";
      missingFields: string[];
      // Direct path with recordBridgeRow: what happened to the bridge row.
      bridgeRow?: RecordAcceptedReviewCallResult["kind"] | "failed" | "skipped";
    }
  | {
      kind: "error";
      status: number;
      code: string;
      message: string;
      callId?: string;
      missingFields?: string[];
      // True when the same send may succeed later unchanged (VRS AI 429 /
      // 5xx / timeout / network, not configured, dispatch already running).
      // False for refusals: a VRS AI 4xx or a local refusal.
      retryable?: boolean;
      // VRS AI's refusal code (top-level code/error), when it named one.
      refusalCode?: string;
    };

// Retryable when nothing says VRS AI (or Express) refused the request itself.
export function isRetryableVrsAiFailure(failure: { status?: number; refused?: boolean }): boolean {
  if (failure.refused) return false;
  if (failure.status === undefined) return true; // timeout / network
  return failure.status === 429 || failure.status >= 500;
}

const NOTE_CALL_RE = /call (\S+) \(state (\w+)\)/;
// Written when VRS AI accepted the ticket; the auto-review refusal note
// ("[VRS AI review] Not sent: ...") never matches it.
export const VRS_AI_REVIEW_SENT_NOTE_PREFIX = `${VRS_AI_REVIEW_NOTE_PREFIX} Sent to VRS AI for review as call `;

function writeReviewNote(
  deps: Pick<VrsAiReviewDeps, "createNote">,
  note: Parameters<VrsAiReviewDeps["createNote"]>[0],
): Promise<void> {
  return deps.createNote(note).then(
    () => undefined,
    (error) => {
      console.error(
        `[vrs-ai-review] note for submission ${note.submissionId} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    },
  );
}

function parseJsonArray(value: string | null | undefined): unknown[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function isBlank(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === "number") return false;
  const s = String(value).trim().toUpperCase();
  return s === "" || s === "N/A" || s === "TBD" || s === "UNKNOWN";
}

export function missingReviewFields(payload: Record<string, unknown>): string[] {
  return REVIEW_FIELDS_WORTH_HAVING.filter((field) => {
    if (field === "cta_no") return isBlank(payload.cta_no) && isBlank(payload.contract_number);
    return isBlank(payload[field]);
  });
}

// Best-effort /vrs/authorize body for a ticket with no bridge row. Uses the
// AHS/FA app-origin builder when the ticket's AHS details are complete,
// otherwise whatever the ticket itself carries. Never throws; VRS AI decides.
export function buildVrsAiReviewPayload(
  submission: ReviewSubmission,
  technician: { name?: string | null; racId?: string | null } | undefined,
): Record<string, unknown> {
  const built = buildAppVrsAuthorizePayload(submission, technician ?? {});
  if (built.ok) {
    const { callback_url: _callbackUrl, ...payload } = built.payload as unknown as Record<string, unknown>;
    return payload;
  }

  const serviceOrder =
    /^(?:\d{4}-)?(\d{8})$/.exec(submission.serviceOrder.trim())?.[1] ?? submission.serviceOrder.trim();
  const warranty = submission.warrantyType as WarrantyType | null;
  const partnerId = isVrsAiWarrantyType(warranty) ? VRS_AI_PARTNER_IDS[warranty] : "";
  const partnerName =
    (warranty && WARRANTY_PROVIDER_LABELS[warranty]) || submission.warrantyProvider || submission.clientNm || "";
  const techId = (submission.technicianLdapId || submission.racId || technician?.racId || "").trim();
  const rawPhone = submission.phoneOverride || submission.phone || "";
  const description = (submission.issueDescription || "").trim();
  const district = submission.districtCode && /^\d{4}$/.test(submission.districtCode)
    ? submission.districtCode
    : "N/A";
  const parts = parseJsonArray(submission.partNumbers)
    .filter((p): p is string => typeof p === "string" && p.trim() !== "")
    .map((partId) => ({ part_id: partId.trim(), part_description: "" }));

  return {
    service_order: serviceOrder,
    tech_id: techId,
    tech_phone: toE164UsPhone(rawPhone) ?? (rawPhone || "N/A"),
    tech_name: (technician?.name ?? "").trim(),
    reason_for_call: "authorization",
    partner_id: partnerId,
    partner_name: partnerName,
    // Express stores "not found" when the lookup missed; VRS AI would read it
    // as an unknown plan and refuse the partner, so send it blank instead.
    proc_id: /^\s*not found\s*$/i.test(submission.procId ?? "") ? "" : (submission.procId ?? "").trim(),
    appliance_type: submission.applianceKind || submission.applianceType || "",
    symptom: description,
    repair_replace_rationale: description,
    tech_comments: description,
    district_number: district,
    parts,
    ...(parts[0] ? { part_id: parts[0].part_id } : {}),
    ...(submission.estimateAmount ? { part_price: submission.estimateAmount } : {}),
    appliance_photos: [],
  };
}

async function reviewNoteCall(
  deps: Pick<VrsAiReviewDeps, "getNotes">,
  submissionId: number,
): Promise<{ callId: string; state: string } | null> {
  const notes = await deps.getNotes(submissionId);
  for (let i = notes.length - 1; i >= 0; i--) {
    const body = notes[i].body ?? "";
    if (!body.startsWith(VRS_AI_REVIEW_SENT_NOTE_PREFIX)) continue;
    const m = NOTE_CALL_RE.exec(body);
    if (m) return { callId: m[1], state: m[2] };
  }
  return null;
}

export async function getVrsAiReviewStatus(
  deps: Pick<VrsAiReviewDeps, "isEnabled" | "store" | "getNotes">,
  submissionId: number,
): Promise<VrsAiReviewStatus> {
  const enabled = deps.isEnabled();
  const bridge = await deps.store.getBySubmissionId(submissionId);
  if (bridge) {
    return {
      enabled,
      sent: !!bridge.providerCallId,
      callId: bridge.providerCallId ?? null,
      state: bridge.state,
      via: "bridge",
    };
  }
  const noted = await reviewNoteCall(deps, submissionId);
  return noted
    ? { enabled, sent: true, callId: noted.callId, state: noted.state, via: "direct" }
    : { enabled, sent: false, callId: null, state: null, via: null };
}

export async function sendSubmissionForVrsAiReview(
  deps: VrsAiReviewDeps,
  submission: ReviewSubmission,
  actor: { id: number; role: string },
  options?: {
    // Direct path: also record the accepted call on an app-origin bridge row
    // (AHS / First American authorization tickets only).
    recordBridgeRow?: boolean;
  },
): Promise<VrsAiReviewSendResult> {
  const config = deps.resolveConfig();
  if (!config) {
    return {
      kind: "error",
      status: 503,
      retryable: true,
      code: "VRS_AI_NOT_CONFIGURED",
      message:
        "VRS AI is not configured on this server (VRS_AI_BASE_URL, VRS_AI_API_KEY, VRS_AI_WEBHOOK_SECRET, callback URL; VRS_AI_PRODUCTION_ENABLED in production).",
    };
  }
  const technician = await deps.getUser(submission.technicianId);
  const bridge = await deps.store.getBySubmissionId(submission.id);

  if (bridge) {
    if (bridge.providerCallId) {
      return {
        kind: "error",
        status: 409,
        code: "VRS_AI_ALREADY_SENT",
        message: `This ticket is already with VRS AI as call ${bridge.providerCallId} (${bridge.state}).`,
        callId: bridge.providerCallId ?? null,
      };
    }
    const missingFields = missingReviewFields(bridge.requestPayload as unknown as Record<string, unknown>);
    let rawState: string | undefined;
    const client: VrsAiClient = {
      authorize: async ({ payload, appOrigin }) => {
        const result = await deps.send({
          ...config,
          payload,
          appOrigin,
          extraFields: { ...VRS_AI_REVIEW_HOLD_FIELDS },
          includeErrorDetail: true,
        });
        if (result.kind !== "accepted") return result;
        rawState = result.rawState;
        // A new call VRS AI is holding: record "reviewing" on the bridge row,
        // not the normalized "queued" (which reads as about to dial).
        return !result.duplicate && result.rawState === "pending_approval"
          ? { ...result, state: VRS_AI_REVIEW_BRIDGE_STATE }
          : result;
      },
    };
    const dispatch = await dispatchVrsAiForSubmission({
      submissionId: submission.id,
      store: deps.store,
      client,
      callbackUrl: config.callbackUrl,
      callbackSecret: config.callbackSecret,
      enrichment: buildVrsAuthorizeEnrichmentCandidates({
        submissionPhone: submission.phone,
        technicianName: technician?.name,
        submissionPhotos: submission.photos,
      }),
      signObjectPhotoUrl: deps.signObjectPhotoUrl,
      // VRS AI holds the ticket; its operator fills in a missing age.
      holdForReview: true,
    });
    switch (dispatch.kind) {
      case "accepted": {
        const held = rawState === "pending_approval";
        await writeReviewNote(deps, {
          submissionId: submission.id,
          authorId: actor.id,
          authorRole: actor.role,
          visibility: "staff_only",
          body: `${VRS_AI_REVIEW_SENT_NOTE_PREFIX}${dispatch.providerCallId} (state ${rawState ?? dispatch.state}).${held ? "" : " VRS AI did not report it as held."}`,
        });
        return {
          kind: "sent",
          callId: dispatch.providerCallId,
          state: rawState ?? dispatch.state,
          held,
          duplicate: dispatch.duplicate,
          via: "bridge",
          missingFields,
        };
      }
      case "already_dispatched":
        return {
          kind: "error",
          status: 409,
          code: "VRS_AI_ALREADY_SENT",
          message: `This ticket is already with VRS AI as call ${dispatch.providerCallId} (${dispatch.state}).`,
          callId: dispatch.providerCallId,
        };
      case "busy":
        return {
          kind: "error",
          status: 409,
          retryable: true,
          code: "VRS_AI_DISPATCH_IN_PROGRESS",
          message: "This ticket is already being sent to VRS AI. Wait a moment and refresh.",
        };
      case "failed":
        return {
          kind: "error",
          status: dispatch.status === 429 ? 429 : 502,
          code: "VRS_AI_DISPATCH_FAILED",
          message: dispatch.message,
          missingFields,
          retryable: isRetryableVrsAiFailure(dispatch),
          ...(dispatch.code ? { refusalCode: dispatch.code } : {}),
        };
      case "not_applicable":
        break; // row vanished between reads: fall through to the direct path
    }
  }

  const noted = await reviewNoteCall(deps, submission.id);
  if (noted) {
    return {
      kind: "error",
      status: 409,
      code: "VRS_AI_ALREADY_SENT",
      message: `This ticket was already sent to VRS AI for review as call ${noted.callId}.`,
      callId: noted.callId,
    };
  }

  const payload = buildVrsAiReviewPayload(submission, technician);
  const missingFields = missingReviewFields(payload);
  try {
    const candidates = buildVrsAuthorizeEnrichmentCandidates({ submissionPhotos: submission.photos }).appliancePhotos ?? [];
    if (candidates.length && isBlank(payload.appliance_photos)) {
      payload.appliance_photos = (await resolveVrsPhotoUrls(candidates, deps.signObjectPhotoUrl)).urls;
    }
  } catch {
    // Photos are optional for review; send without them.
  }
  let result: Awaited<ReturnType<VrsAiReviewDeps["send"]>>;
  try {
    result = await deps.send({
      ...config,
      payload: payload as unknown as VrsAuthorizeRequest,
      skipSourceParse: true,
      extraFields: { ...VRS_AI_REVIEW_HOLD_FIELDS },
      includeErrorDetail: true,
    });
  } catch (error) {
    // Only the base/callback URL checks throw; the config may be fixed.
    result = { kind: "failed", message: error instanceof Error ? error.message : String(error) };
  }
  if (result.kind === "accepted") {
    const state = result.rawState ?? result.state;
    const held = result.rawState === "pending_approval";
    const bridgeRow = options?.recordBridgeRow
      ? await recordDirectReviewCall(deps, submission, technician, payload, result.callId, held)
      : undefined;
    await writeReviewNote(deps, {
      submissionId: submission.id,
      authorId: actor.id,
      authorRole: actor.role,
      visibility: "staff_only",
      body: `${VRS_AI_REVIEW_SENT_NOTE_PREFIX}${result.callId} (state ${state}).${held ? "" : " VRS AI did not report it as held."}${missingFields.length ? ` Not on the ticket: ${missingFields.join(", ")}.` : ""}`,
    });
    return {
      kind: "sent",
      callId: result.callId,
      state,
      held,
      duplicate: result.duplicate,
      via: "direct",
      missingFields,
      ...(bridgeRow ? { bridgeRow } : {}),
    };
  }
  if (result.kind === "rate_limited") {
    return { kind: "error", status: 429, code: "VRS_AI_RATE_LIMITED", message: result.message, missingFields, retryable: true };
  }
  return {
    kind: "error",
    status: result.status === 422 || result.status === 400 ? 422 : 502,
    code: "VRS_AI_DISPATCH_FAILED",
    message: result.message,
    missingFields,
    retryable: isRetryableVrsAiFailure(result),
    ...(result.code ? { refusalCode: result.code } : {}),
  };
}

// Direct path, after VRS AI accepted: put the call id on an app-origin
// bridge row so VRS AI's results (call-result / webhook) find the ticket.
// Only AHS / First American authorization tickets, only when VRS AI held
// it. Never throws: the ticket is already with VRS AI either way.
async function recordDirectReviewCall(
  deps: Pick<VrsAiReviewDeps, "store">,
  submission: ReviewSubmission,
  technician: { name?: string | null; racId?: string | null } | undefined,
  payload: Record<string, unknown>,
  providerCallId: string,
  held: boolean,
): Promise<NonNullable<Extract<VrsAiReviewSendResult, { kind: "sent" }>["bridgeRow"]>> {
  if (!held) return "skipped";
  return recordDirectVrsAiCall(deps, submission, technician, payload, providerCallId, VRS_AI_REVIEW_BRIDGE_STATE);
}

// Puts a VRS AI call id accepted without a bridge row on a new app-origin
// bridge row (state as given) so VRS AI's results reach the ticket. Also
// used by the Stage 1 send without a bridge row (server/vrs-stage-one-direct.ts).
// AHS / First American authorization tickets only. Never throws.
export async function recordDirectVrsAiCall(
  deps: Pick<VrsAiReviewDeps, "store">,
  submission: ReviewSubmission,
  technician: { name?: string | null; racId?: string | null } | undefined,
  payload: Record<string, unknown>,
  providerCallId: string,
  state: string,
): Promise<NonNullable<Extract<VrsAiReviewSendResult, { kind: "sent" }>["bridgeRow"]>> {
  if (
    !deps.store.recordAcceptedReviewCall ||
    submission.requestType !== "authorization" ||
    !isVrsAiWarrantyType(submission.warrantyType)
  ) {
    return "skipped";
  }
  const text = (value: unknown, max: number) => (typeof value === "string" ? value : "").trim().slice(0, max);
  const intake: NewVrsBridgeIntake = {
    submissionId: submission.id,
    callId: `vrs_call_${randomUUID()}`,
    serviceOrder: text(payload.service_order, 20),
    techId: text(payload.tech_id, 50) || "unknown",
    techPhone: text(submission.phoneOverride || submission.phone, 20),
    techName: text(technician?.name, 255),
    requestPayload: {
      ...payload,
      callback_url: VRS_APP_ORIGIN_CALLBACK_URL,
    } as unknown as VrsStoredAuthorizeRequest,
    callbackUrl: VRS_APP_ORIGIN_CALLBACK_URL,
    callbackSecretCipher: "",
    callbackSecretIv: "",
    callbackSecretAuthTag: "",
    callbackSecretSalt: "",
  };
  try {
    const recorded = await deps.store.recordAcceptedReviewCall(intake, providerCallId, state);
    if (recorded.kind === "conflict") {
      console.warn(
        `[vrs-ai-review] submission ${submission.id}: VRS AI call ${providerCallId} not recorded; bridge row ${recorded.record.id} (submission ${recorded.record.submissionId}) conflicts`,
      );
    }
    return recorded.kind;
  } catch (error) {
    console.error(
      `[vrs-ai-review] submission ${submission.id}: recording VRS AI call ${providerCallId} failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    return "failed";
  }
}

export function registerVrsAiReviewApi(app: Express, deps: VrsAiReviewDeps): void {
  const guard = [deps.authenticateToken, deps.requireRole(...VRS_AI_REVIEW_ROLES)];

  app.get("/api/submissions/:id/vrs-ai-review", ...guard, async (req, res) => {
    const id = Number.parseInt(String(req.params.id), 10);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "Invalid submission ID" });
    if (!deps.isEnabled()) {
      return res.json({ enabled: false, sent: false, callId: null, state: null, via: null } satisfies VrsAiReviewStatus);
    }
    try {
      return res.json(await getVrsAiReviewStatus(deps, id));
    } catch (error) {
      console.error(`[vrs-ai-review] status failed for submission ${id}:`, error);
      return res.status(500).json({ error: "Could not read the VRS AI review status" });
    }
  });

  app.post("/api/submissions/:id/vrs-ai-review", ...guard, async (req, res) => {
    const id = Number.parseInt(String(req.params.id), 10);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "Invalid submission ID" });
    if (!deps.isEnabled()) {
      return res.status(404).json({ error: "Send to VRS AI for review is turned off.", code: "VRS_AI_REVIEW_DISABLED" });
    }
    try {
      const submission = await deps.getSubmission(id);
      if (!submission) return res.status(404).json({ error: "Submission not found" });
      const user = (req as AuthenticatedRequest).user!;
      const result = await sendSubmissionForVrsAiReview(deps, submission, { id: user.id, role: user.role }, {
        recordBridgeRow: deps.recordBridgeRow?.() ?? false,
      });
      console.log(`[vrs-ai-review] submission ${id}: ${result.kind === "sent" ? `sent call ${result.callId} state ${result.state} via ${result.via}` : `${result.code} (${result.status})`}`);
      if (result.kind === "sent") return res.status(202).json(result);
      return res.status(result.status).json({
        error: result.message,
        code: result.code,
        ...(result.callId ? { callId: result.callId } : {}),
        ...(result.missingFields?.length ? { missingFields: result.missingFields } : {}),
      });
    } catch (error) {
      console.error(`[vrs-ai-review] send failed for submission ${id}:`, error);
      return res.status(500).json({ error: "Could not send the ticket to VRS AI" });
    }
  });
}
