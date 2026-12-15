import {
  VRS_AI_PARTNER_IDS,
  WARRANTY_PROVIDER_LABELS,
  resolveSashaPartner,
  type VrsAiWarrantyType,
} from "@shared/warranty";
import { vrsAiTicketAuthCode } from "@shared/fa-auth-code";
import { hasApplianceAge } from "@shared/fa-appliance-age";
import { VrsCallbackError } from "./vrs-callback-safety";
import type {
  VrsAiAuthorizeResult,
  VrsAuthorizeRequest,
  VrsAuthorizeV8Request,
  VrsWebhookEvent,
} from "./vrs-sasha-contract";
import {
  getVrsAuthorizeContractVersion,
  safeParseVrsAuthorizeRequest,
  safeParseVrsAppOriginOutboundRequest,
} from "./vrs-sasha-contract";

export type VrsExpressApplianceDivision =
  | "cooking"
  | "dishwasher"
  | "microwave"
  | "laundry"
  | "refrigeration"
  | "hvac"
  | "all_other";

export function mapVrsApplianceType(
  applianceType: string,
): VrsExpressApplianceDivision {
  const value = applianceType.toLowerCase();
  if (/dishwasher/.test(value)) return "dishwasher";
  if (/(washer|dryer|laundry)/.test(value)) return "laundry";
  if (/(refrigerator|fridge|freezer|ice maker)/.test(value)) {
    return "refrigeration";
  }
  if (/microwave/.test(value)) return "microwave";
  if (/(range|oven|cooktop|stove)/.test(value)) return "cooking";
  if (/(air conditioner|furnace|heat pump|hvac)/.test(value)) return "hvac";
  return "all_other";
}

/**
 * V11 ids for the outbound VRS AI body: both keys always present, as strings,
 * exactly as SASHA sent them ("" when SASHA omitted them or sent null).
 */
export function sashaV11IdsForVrsAi(payload: Record<string, unknown>): {
  b2b_client_id: string;
  proc_id: string;
} {
  const asString = (value: unknown) =>
    value === undefined || value === null ? "" : String(value);
  return {
    b2b_client_id: asString(payload.b2b_client_id),
    proc_id: asString(payload.proc_id),
  };
}

export function mapVrsPayloadToSubmission(
  payload: VrsAuthorizeRequest,
  districtCode: string,
  operational?: VrsSubmissionOperationalValues,
): {
  serviceOrder: string;
  applianceType: VrsExpressApplianceDivision;
  requestType: "authorization";
  warrantyType: VrsAiWarrantyType;
  warrantyProvider: string;
  issueDescription: string;
  estimateAmount: string;
  partNumbers: string;
  phone: string;
} {
  if (!/^\d{4}$/.test(districtCode)) {
    throw new Error("Technician district must be exactly four digits");
  }
  // AHS or First American (resolveSashaPartner, as at intake, which rejects
  // any other partner before mapping). Never AHS by default.
  const partner = resolveSashaPartner(payload);
  if (!partner.ok) {
    throw new Error(`Unsupported VRS partner: ${partner.reason}`);
  }
  const warrantyType = partner.warrantyType;

  const rationale = payload.repair_replace_rationale.trim();
  const symptom = "symptom" in payload ? payload.symptom.trim() : "";
  const comment = payload.comments
    ?.find((entry) => entry.text.trim().length > 0)
    ?.text.trim() ?? "";
  const issueDescription = rationale ||
    (symptom && symptom !== "N/A" ? symptom : "") ||
    comment ||
    (payload.failure_cause !== "other" ? payload.failure_cause : "") ||
    "Authorization review requested";
  const resolvedPhone = operational?.technicianPhone?.trim();
  const phone = payload.tech_phone === "N/A"
    ? resolvedPhone && resolvedPhone !== "N/A"
      ? resolvedPhone
      : ""
    : payload.tech_phone;

  return {
    serviceOrder: `${districtCode}-${payload.service_order}`,
    applianceType: mapVrsApplianceType(payload.appliance_type),
    requestType: "authorization" as const,
    warrantyType,
    warrantyProvider: WARRANTY_PROVIDER_LABELS[warrantyType],
    issueDescription,
    estimateAmount: (
      payload.labor_amount +
      payload.tax_amount +
      payload.part_price
    ).toFixed(2),
    partNumbers: JSON.stringify(payload.parts.map((part) => part.part_id)),
    phone,
  };
}

export interface VrsSubmissionOperationalValues {
  technicianPhone?: string | null;
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown
  ? Omit<T, Extract<keyof T, K>>
  : never;

export type VrsStoredAuthorizeRequest = DistributiveOmit<
  VrsAuthorizeRequest,
  "callback_secret"
>;

export type VrsBridgeReviewContext = DistributiveOmit<
  VrsAuthorizeRequest,
  "callback_url" | "callback_secret"
>;

export function projectVrsBridgeIntake(
  payload: VrsAuthorizeRequest,
  districtCode: string,
  operational?: VrsSubmissionOperationalValues,
): {
  operationalPhone: string;
  requestPayload: VrsStoredAuthorizeRequest;
  submissionBody: ReturnType<typeof mapVrsPayloadToSubmission>;
} {
  const submissionBody = mapVrsPayloadToSubmission(
    payload,
    districtCode,
    operational,
  );
  const { callback_secret: _callbackSecret, ...requestPayload } = payload;
  return {
    operationalPhone: submissionBody.phone,
    requestPayload: requestPayload as VrsStoredAuthorizeRequest,
    submissionBody,
  };
}

export function projectVrsBridgeReviewContext(
  payload:
    | VrsAuthorizeRequest
    | VrsStoredAuthorizeRequest,
): VrsBridgeReviewContext {
  const {
    callback_url: _callbackUrl,
    ...reviewContext
  } = payload;
  const {
    callback_secret: _callbackSecret,
    ...safeReviewContext
  } = reviewContext as VrsAuthorizeRequest;
  return safeReviewContext as VrsBridgeReviewContext;
}

export interface VrsAuthorizeEnrichment {
  techPhone?: string | null;
  techName?: string | null;
  appliancePhotos?: string[] | null;
}

export function buildVrsAuthorizeEnrichmentCandidates(input: {
  submissionPhone?: string | null;
  technicianName?: string | null;
  submissionPhotos?: string | null;
}): VrsAuthorizeEnrichment {
  let appliancePhotos: string[] = [];
  if (input.submissionPhotos) {
    try {
      const parsed = JSON.parse(input.submissionPhotos) as unknown;
      if (Array.isArray(parsed)) {
        appliancePhotos = parsed.filter(
          (value): value is string => typeof value === "string",
        );
      } else if (parsed && typeof parsed === "object") {
        appliancePhotos = Object.values(parsed)
          .flatMap((value) => Array.isArray(value) ? value : [])
          .filter((value): value is string => typeof value === "string");
      }
    } catch {
      appliancePhotos = [];
    }
  }
  return {
    techPhone: input.submissionPhone,
    techName: input.technicianName,
    appliancePhotos,
  };
}

const E164_PHONE = /^\+[1-9]\d{7,14}$/;

function isDispatchablePhotoUrl(value: string): boolean {
  if (value !== value.trim()) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      url.username === "" &&
      url.password === "" &&
      url.hostname.length > 0 &&
      url.hash === "" &&
      url.pathname !== "/objects" &&
      !url.pathname.startsWith("/objects/");
  } catch {
    return false;
  }
}

export async function resolveVrsPhotoUrls(
  candidates: readonly string[],
  signObjectPhotoUrl?: (objectPath: string) => Promise<string>,
): Promise<{ urls: string[]; signedObjectPhoto: boolean }> {
  const urls: string[] = [];
  const seen = new Set<string>();
  let signedObjectPhoto = false;

  for (const candidate of candidates) {
    let resolvedCandidate = candidate;
    if (
      candidate === candidate.trim() &&
      candidate.startsWith("/objects/")
    ) {
      if (!signObjectPhotoUrl) {
        throw new Error("VRS Express object photo signing is not configured");
      }
      resolvedCandidate = await signObjectPhotoUrl(candidate);
      if (!isDispatchablePhotoUrl(resolvedCandidate)) {
        throw new Error(
          "VRS Express object photo signing returned an invalid URL",
        );
      }
      signedObjectPhoto = true;
    }
    if (
      isDispatchablePhotoUrl(resolvedCandidate) &&
      !seen.has(resolvedCandidate)
    ) {
      seen.add(resolvedCandidate);
      urls.push(resolvedCandidate);
    }
    if (urls.length === 10) break;
  }

  return { urls, signedObjectPhoto };
}

export function enrichVrsAuthorizeForDispatch(
  payload: VrsAuthorizeRequest,
  enrichment: VrsAuthorizeEnrichment,
): VrsAuthorizeRequest {
  if (getVrsAuthorizeContractVersion(payload) === "v5") return payload;

  const enriched = { ...payload } as VrsAuthorizeV8Request;
  if (
    enriched.tech_phone === "N/A" &&
    typeof enrichment.techPhone === "string" &&
    E164_PHONE.test(enrichment.techPhone)
  ) {
    enriched.tech_phone = enrichment.techPhone;
  }
  if (
    enriched.tech_name === "" &&
    typeof enrichment.techName === "string" &&
    enrichment.techName.trim().length > 0 &&
    enrichment.techName.length <= 255
  ) {
    enriched.tech_name = enrichment.techName;
  }
  if (
    enriched.appliance_photos.length === 0 &&
    Array.isArray(enrichment.appliancePhotos)
  ) {
    enriched.appliance_photos = enrichment.appliancePhotos
      .filter(isDispatchablePhotoUrl)
      .slice(0, 10);
  }

  return enriched;
}

export interface VrsBridgeRecord {
  id: number;
  submissionId: number;
  createdAt?: Date;
  callId: string;
  providerCallId?: string | null;
  state: string;
  dispatchError?: string | null;
  dispatchedAt?: Date | null;
  requestPayload: VrsStoredAuthorizeRequest;
  callbackUrl?: string;
  callbackSecretCipher?: string;
  callbackSecretIv?: string;
  callbackSecretAuthTag?: string;
  callbackSecretSalt?: string;
  webhookEventId?: string | null;
}

// App-originated bridge rows (technician tickets enrolled at creation, see
// vrs-app-enroll.ts) have no upstream partner: SASHA never saw them. They
// store an empty callback URL and no usable secret, so dispatch revalidates
// without the SASHA callback pin and results are applied locally only.
export const VRS_APP_ORIGIN_CALLBACK_URL = "";

export function isAppOriginVrsBridgeRecord(
  record: Pick<VrsBridgeRecord, "callbackUrl">,
): boolean {
  return record.callbackUrl === VRS_APP_ORIGIN_CALLBACK_URL;
}

export interface VrsBridgeStore {
  claimWebhookForwarding?(id:number,eventId:string):Promise<{kind:"claimed";claimedAt:Date}|{kind:"duplicate"|"in_progress"|"superseded"}>;
  withWebhookApplicationLock?<T>(id:number,work:()=>Promise<T>):Promise<T>;
  getBySubmissionId(submissionId: number): Promise<VrsBridgeRecord | undefined>;
  getByProviderCallId(
    providerCallId: string,
  ): Promise<VrsBridgeRecord | undefined>;
  markDispatching(id: number): Promise<boolean>;
  markAccepted(
    id: number,
    providerCallId: string,
    state: string,
  ): Promise<void>;
  markDispatchFailed(id: number, message: string): Promise<void>;
  beginWebhookEvent(
    id: number,
    event: VrsWebhookEvent,
  ): Promise<
    | { kind: "claimed"; alreadyApplied: boolean }
    | { kind: "duplicate" }
    | { kind: "in_progress" }
  >;
  markWebhookApplied(
    id: number,
    eventId: string,
    event: VrsWebhookEvent,
  ): Promise<void>;
  markWebhookForwarded(
    id: number,
    eventId: string,
    result: { delivered: boolean; attempts: number; status?: number },
    claimedAt?: Date,
  ): Promise<void>;
  markWebhookFailed(
    id: number,
    eventId: string,
    message: string,
    claimedAt?: Date,
  ): Promise<void>;
}

export interface VrsAiClient {
  authorize(options: {
    payload: VrsAuthorizeRequest;
    // Set (true) only for app-origin rows; pass it through to
    // sendVrsAuthorizeRequest so the relaxed app-origin V9 rules apply.
    appOrigin?: boolean;
  }): Promise<VrsAiAuthorizeResult>;
}

export type DispatchVrsAiResult =
  | { kind: "not_applicable" }
  | {
      kind: "already_dispatched";
      providerCallId: string;
      state: string;
    }
  | {
      kind: "accepted";
      providerCallId: string;
      state: string;
      duplicate: boolean;
    }
  | {
      kind: "failed";
      status?: number;
      message: string;
      // VRS AI's refusal code (sendVrsAuthorizeRequest), when it named one.
      code?: string;
      // True when Express itself refused to send (stored request failed
      // revalidation, unsupported partner, missing appliance age): nothing
      // reached VRS AI and retrying the same row cannot succeed.
      refused?: boolean;
    }
  | { kind: "busy" };

// A local refusal: the stored request cannot be sent as it is.
class VrsDispatchRefusal extends Error {}

export async function dispatchVrsAiForSubmission(options: {
  submissionId: number;
  store: Pick<
    VrsBridgeStore,
    | "getBySubmissionId"
    | "markDispatching"
    | "markAccepted"
    | "markDispatchFailed"
  >;
  client: VrsAiClient;
  callbackUrl: string;
  callbackSecret: string;
  enrichment?: VrsAuthorizeEnrichment;
  signObjectPhotoUrl?: (objectPath: string) => Promise<string>;
  // "Send to VRS AI for review" (hold_for_review, server/vrs-ai-review.ts):
  // VRS AI holds the ticket for a dashboard operator, who fills in a missing
  // appliance age before approving, so the local appliance-age gate is
  // skipped. Every other check still applies. Unset everywhere else.
  holdForReview?: boolean;
}): Promise<DispatchVrsAiResult> {
  const record = await options.store.getBySubmissionId(options.submissionId);
  if (!record) return { kind: "not_applicable" };

  if (record.providerCallId) {
    return {
      kind: "already_dispatched",
      providerCallId: record.providerCallId,
      state: record.state,
    };
  }

  if (!(await options.store.markDispatching(record.id))) {
    return { kind: "busy" };
  }

  let result: VrsAiAuthorizeResult;
  try {
    const sourcePayload = {
      ...record.requestPayload,
      callback_secret: "stored-callback-secret-redacted",
    } as VrsAuthorizeRequest;
    const sourceVersion = getVrsAuthorizeContractVersion(sourcePayload);
    let enrichment = options.enrichment ?? {};
    if (
      sourceVersion !== "v5" &&
      (sourcePayload as VrsAuthorizeV8Request).appliance_photos.length === 0 &&
      Array.isArray(enrichment.appliancePhotos)
    ) {
      const resolvedPhotos = await resolveVrsPhotoUrls(
        enrichment.appliancePhotos,
        options.signObjectPhotoUrl,
      );
      enrichment = { ...enrichment, appliancePhotos: resolvedPhotos.urls };
    }
    const enrichedPayload = enrichVrsAuthorizeForDispatch(
      sourcePayload,
      enrichment,
    );
    const appOrigin = isAppOriginVrsBridgeRecord(record);
    const revalidated = appOrigin
      ? safeParseVrsAppOriginOutboundRequest({
        ...enrichedPayload,
        callback_url: options.callbackUrl,
      })
      : safeParseVrsAuthorizeRequest(enrichedPayload);
    if (!revalidated.success || revalidated.version !== sourceVersion) {
      const fields = revalidated.success
        ? "contract version"
        : revalidated.error.issues
          .map((issue) => issue.path.join(".") || "body")
          .join(", ");
      throw new VrsDispatchRefusal(
        `Stored VRS ${sourceVersion.toUpperCase()} payload failed revalidation: ${fields}`,
      );
    }
    // VRS AI resolves partner_id by exact registry key with no aliases and
    // falls back to AHS for anything it doesn't know, so SASHA's own spelling
    // ("FA", "First American Home Buyers") is never sent: always the exact
    // key, AHS or FIRST_AMERICAN, from resolveSashaPartner (as at intake).
    // Any other partner fails here without a call: intake already rejects
    // them, and a row stored before this rule (e.g. partner_id "N/A") is
    // refused too.
    const partner = resolveSashaPartner(
      enrichedPayload as { partner_id?: unknown; proc_id?: unknown; b2b_client_id?: unknown },
    );
    if (!partner.ok) {
      throw new VrsDispatchRefusal(`Not sent to VRS AI: ${partner.reason}`);
    }
    const partnerWarranty = partner.warrantyType;
    // Every call to VRS AI carries an appliance age. SASHA sends 0 when it
    // has none and app tickets may have none; the VRS agent picks it at
    // Stage 1 (saving the correction), then sends again.
    if (
      !options.holdForReview &&
      !hasApplianceAge((enrichedPayload as { appliance_age?: unknown }).appliance_age)
    ) {
      throw new VrsDispatchRefusal(
        "Not sent to VRS AI: appliance age is missing. Pick the appliance age, save, and send again.",
      );
    }
    // V11: b2b_client_id and proc_id go to VRS AI as SASHA sent them, as
    // strings, always present on V9 ("" when SASHA omitted them). VRS AI
    // routes on them; partner_id above is unchanged.
    const v11Ids = sourceVersion === "v9"
      ? sashaV11IdsForVrsAi(enrichedPayload as Record<string, unknown>)
      : {};
    const payload = {
      ...enrichedPayload,
      ...v11Ids,
      partner_id: VRS_AI_PARTNER_IDS[partnerWarranty],
      callback_url: options.callbackUrl,
      callback_secret: options.callbackSecret,
    } as VrsAuthorizeRequest;
    result = await options.client.authorize(
      appOrigin ? { payload, appOrigin: true } : { payload },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await options.store.markDispatchFailed(record.id, message);
    // A schema parse in sendVrsAuthorizeRequest is a local refusal too.
    const refused = error instanceof VrsDispatchRefusal ||
      (error instanceof Error && error.name === "ZodError");
    return refused ? { kind: "failed", message, refused: true } : { kind: "failed", message };
  }

  if (result.kind === "accepted") {
    await options.store.markAccepted(
      record.id,
      result.callId,
      result.state,
    );
    return {
      kind: "accepted",
      providerCallId: result.callId,
      state: result.state,
      duplicate: result.duplicate,
    };
  }

  const failure =
    result.kind === "rate_limited"
      ? {
          kind: "failed" as const,
          status: 429,
          message: result.message,
        }
      : result;
  await options.store.markDispatchFailed(record.id, failure.message);
  return failure;
}

export type VrsAiSubmissionDecision =
  | {
      kind: "process";
      body: {
        action: "approve" | "reject";
        authCode?: string;
        rejectionReasons?: string[];
        agentNotes: string;
        technicianMessage?: string;
      };
    }
  | { kind: "status_only" };

/**
 * Human-readable audit summary persisted on the ticket by the signed Bridge
 * callback. Optional call metadata is included only when it was actually
 * supplied by VRS AI.
 */
export function buildVrsAiWebhookAgentNotes(event: VrsWebhookEvent): string {
  if (event.state === "approved") {
    const parts = [
      `VRS AI approved $${event.authorizedAmount.toFixed(2)} (auth ${event.authNumber}, event ${event.eventId}, call ${event.callId}).`,
    ];
    if (event.partId) {
      parts.push(
        event.partDescription
          ? `Part ${event.partId}: ${event.partDescription}.`
          : `Part ${event.partId}.`,
      );
    } else if (event.partDescription) {
      parts.push(`Part: ${event.partDescription}.`);
    }
    if (event.techId) parts.push(`Tech ${event.techId}.`);
    if (typeof event.durationSec === "number") {
      parts.push(`Call duration ${event.durationSec}s.`);
    }
    if (event.recordingUrl) parts.push(`Recording: ${event.recordingUrl}`);
    return parts.join(" ");
  }

  if (event.state === "partial") {
    const parts = [
      `VRS AI partially approved $${event.authorizedAmount.toFixed(2)} of $${event.requestedAmount.toFixed(2)} (auth ${event.authNumber}, event ${event.eventId}, call ${event.callId}).`,
    ];
    if (event.denyReason) parts.push(`Outcome detail: ${event.denyReason}`);
    if (typeof event.durationSec === "number") {
      parts.push(`Call duration ${event.durationSec}s.`);
    }
    if (event.recordingUrl) parts.push(`Recording: ${event.recordingUrl}`);
    return parts.join(" ");
  }

  if (event.state === "denied") {
    const parts = [
      `VRS AI denied authorization (event ${event.eventId}, call ${event.callId}).`,
      `Reason: ${event.denyReason}`,
    ];
    if (typeof event.durationSec === "number") {
      parts.push(`Call duration ${event.durationSec}s.`);
    }
    if (event.recordingUrl) parts.push(`Recording: ${event.recordingUrl}`);
    return parts.join(" ");
  }

  return "";
}

// partner: who VRS AI called, for the technician's message ("AHS" or
// "First American", vrsAiPartnerName). First American approvals get the VRS
// format code FA + MMDD (Eastern, from the event's own occurredAt so a retried
// delivery maps to the same code) + VRS + AI; every other partner keeps VRS
// AI's authNumber, which the agent notes carry either way.
export function mapVrsAiWebhookToSubmissionDecision(
  event: VrsWebhookEvent,
  partner = "AHS",
): VrsAiSubmissionDecision {
  if (event.state === "approved") {
    return {
      kind: "process",
      body: {
        action: "approve",
        authCode: vrsAiTicketAuthCode({ warrantyProvider: partner }, event),
        agentNotes: buildVrsAiWebhookAgentNotes(event),
      },
    };
  }

  if (event.state === "partial") {
    const detail = `${partner} partially authorized $${event.authorizedAmount.toFixed(2)} of $${event.requestedAmount.toFixed(2)}.${event.denyReason ? ` ${event.denyReason}` : ""}`;
    return {
      kind: "process",
      body: {
        action: "approve",
        authCode: vrsAiTicketAuthCode({ warrantyProvider: partner }, event),
        agentNotes: buildVrsAiWebhookAgentNotes(event),
        technicianMessage: detail,
      },
    };
  }

  if (event.state === "denied") {
    return {
      kind: "process",
      body: {
        action: "reject",
        rejectionReasons: [event.denyReason],
        agentNotes: buildVrsAiWebhookAgentNotes(event),
      },
    };
  }

  return { kind: "status_only" };
}

export async function processVrsAiWebhookEvent(options: {
  event: VrsWebhookEvent;
  store: Pick<
    VrsBridgeStore,
    | "getByProviderCallId"
    | "beginWebhookEvent"
    | "markWebhookApplied"
    | "markWebhookForwarded"
    | "markWebhookFailed"
    | "withWebhookApplicationLock"
    | "claimWebhookForwarding"
  >;
  decryptCallbackSecret(encrypted: {
    cipher: string;
    iv: string;
    authTag: string;
    salt: string;
  }): string;
  applyResult(
    submissionId: number,
    event: VrsWebhookEvent,
  ): Promise<void>;
  forward(options: {
    callbackUrl: string;
    callbackSecret: string;
    event: VrsWebhookEvent;
  }): Promise<{ delivered: boolean; attempts: number; status?: number }>;
}): Promise<"processed" | "duplicate"> {
  const record = await options.store.getByProviderCallId(
    options.event.callId,
  );
  if (!record) {
    throw new VrsCallbackError("CALL_NOT_FOUND", `Unknown VRS AI call id: ${options.event.callId}`, 404);
  }
  if (
    record.requestPayload?.service_order &&
    record.requestPayload.service_order !== options.event.soNo
  ) {
    throw new VrsCallbackError("CALL_ORDER_MISMATCH",
      `VRS AI callback service order ${options.event.soNo} does not match bridge request ${record.requestPayload.service_order}`,
    );
  }

  const apply = async (): Promise<boolean> => {
    const claim = await options.store.beginWebhookEvent(record.id,options.event);
    if (claim.kind === "duplicate") return true;
    if (claim.kind === "in_progress") throw new VrsCallbackError("EVENT_IN_PROGRESS", `VRS AI event ${options.event.eventId} is already processing`);
    try {
      if (!claim.alreadyApplied) {
        await options.applyResult(record.submissionId,options.event);
        await options.store.markWebhookApplied(record.id,options.event.eventId,options.event);
      }
      return false;
    } catch(error) {
      await options.store.markWebhookFailed(record.id,options.event.eventId,error instanceof Error?error.message:String(error));
      throw error;
    }
  };
  // Lock only local application, not the potentially slow upstream HTTP retry.
  const duplicate = options.store.withWebhookApplicationLock
    ? await options.store.withWebhookApplicationLock(record.id,apply)
    : await apply();
  if (duplicate) return "duplicate";
  // Delivery has its own durable claim. Contention is not a failed delivery.
  const forwarding = options.store.claimWebhookForwarding ? await options.store.claimWebhookForwarding(record.id,options.event.eventId) : {kind:"claimed" as const,claimedAt:undefined};
  if (forwarding.kind === "duplicate" || forwarding.kind === "superseded") return "duplicate";
  if (forwarding.kind === "in_progress") throw new VrsCallbackError("EVENT_IN_PROGRESS", "Upstream delivery is already in progress. Retry the same event shortly.");
  const forwardingClaimedAt = "claimedAt" in forwarding ? forwarding.claimedAt : undefined;
  let deliveryRecorded = false;
  try {
    // No upstream partner for app-originated rows: record the event as
    // complete (zero delivery attempts) so retries dedupe like a forward.
    const delivery = isAppOriginVrsBridgeRecord(record)
      ? { delivered: true, attempts: 0 }
      : await options.forward({
        callbackUrl: record.callbackUrl ?? "",
        callbackSecret: options.decryptCallbackSecret({
          cipher: record.callbackSecretCipher ?? "",
          iv: record.callbackSecretIv ?? "",
          authTag: record.callbackSecretAuthTag ?? "",
          salt: record.callbackSecretSalt ?? "",
        }),
        event: {
          ...upstreamVrsWebhookEvent(options.event),
          callId: record.callId,
        },
      });
    if (forwardingClaimedAt) await options.store.markWebhookForwarded(record.id,options.event.eventId,delivery,forwardingClaimedAt);
    else await options.store.markWebhookForwarded(record.id,options.event.eventId,delivery);
    deliveryRecorded = true;
    if (!delivery.delivered) {
      throw new Error("Unable to forward VRS AI result to SASHA");
    }
    return "processed";
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!deliveryRecorded) await options.store.markWebhookFailed(
      record.id,
      options.event.eventId,
      message,
      forwardingClaimedAt,
    );
    throw error;
  }
}

export function upstreamVrsWebhookEvent(event: VrsWebhookEvent): VrsWebhookEvent {
  if (event.state !== "approved") return event;
  const {partId: _part,techId: _tech,partDescription: _description,...upstream} = event;
  return upstream;
}
