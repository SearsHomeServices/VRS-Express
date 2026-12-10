import { describe, expect, it, vi } from "vitest";
import {
  VRS_AI_REVIEW_NOTE_PREFIX,
  buildVrsAiReviewPayload,
  getVrsAiReviewStatus,
  missingReviewFields,
  sendSubmissionForVrsAiReview,
  type VrsAiReviewDeps,
} from "../server/vrs-ai-review";
import { buildAppVrsAuthorizePayload } from "../server/vrs-app-enroll";
import { sendVrsAuthorizeRequest } from "../server/vrs-sasha-contract";
import type { VrsBridgeRecord } from "../server/vrs-sasha-queue";
import type { AhsDetails } from "../shared/ahs-details";

const CONFIG = {
  baseUrl: "https://vrs-ai.example",
  apiKey: "test-key",
  callbackUrl: "https://vrs-express.example/api/integrations/vrs-ai/v1/webhook",
  callbackSecret: "a-callback-secret-long-enough",
};

const ahsDetails: AhsDetails = {
  contractNumber: "AHS-778812",
  customerName: "Maria Gonzalez",
  customerAddress: "742 Evergreen Terrace, Hagerstown, MD 21740",
  applianceKind: "washer",
  brand: "Whirlpool",
  modelNumber: "WTW5000DW1",
  serialNumber: "C31290822",
  applianceAge: 4,
  applianceLocation: "Laundry room",
  applianceGrade: "mid",
  applianceColor: "White",
  failureCause: "normal-wear",
  techRecommendation: "repair",
  laborAmount: 120,
  taxAmount: 15.6,
  parts: [{
    partNumber: "WPW10503278",
    quantity: 1,
    description: "Electronic control board",
    unitPrice: 245,
    partFunction: "Controls wash cycle timing",
    failureReason: "Relay failed",
  }],
};

// A Sears Protect ticket: no bridge row, no AHS details.
const searsTicket = {
  id: 900,
  technicianId: 7,
  racId: "jdoe",
  serviceOrder: "8175-13538277",
  districtCode: "8175",
  applianceType: "laundry",
  applianceKind: "washer",
  requestType: "authorization",
  warrantyType: "sears_protect",
  warrantyProvider: null,
  issueDescription: "Washer leaks from the pump.",
  estimateAmount: "189.50",
  partNumbers: JSON.stringify(["W10820048"]),
  photos: null,
  phone: "(214) 555-0199",
  phoneOverride: null,
  technicianLdapId: "jdoe",
  ticketStatus: "pending",
  stage1Status: "pending",
  submissionApproved: false,
  procId: "SP123",
  clientNm: "Sears Protect",
  ahsDetails: null,
  createdAt: new Date("2026-12-09T15:00:00.000Z"),
} as any;

const ahsTicket = {
  ...searsTicket,
  id: 901,
  warrantyType: "american_home_shield",
  procId: null,
  clientNm: null,
  ahsDetails: JSON.stringify(ahsDetails),
};

function fakeFetch(status: number, body: unknown) {
  return vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
}

function makeDeps(over: Partial<VrsAiReviewDeps> = {}, bridge?: VrsBridgeRecord) {
  const notes: { body: string }[] = [];
  const store = {
    getBySubmissionId: vi.fn(async () => bridge),
    markDispatching: vi.fn(async () => true),
    markAccepted: vi.fn(async () => undefined),
    markDispatchFailed: vi.fn(async () => undefined),
  };
  const deps: VrsAiReviewDeps = {
    authenticateToken: (_req, _res, next) => next(),
    requireRole: () => (_req, _res, next) => next(),
    isEnabled: () => true,
    getSubmission: async () => searsTicket,
    getUser: async () => ({ name: "Jane Doe", racId: "jdoe" }),
    store,
    resolveConfig: () => CONFIG,
    send: vi.fn(async () => ({ kind: "accepted", callId: "vrs_77", state: "queued", duplicate: false, rawState: "pending_approval" })) as any,
    getNotes: async () => notes,
    createNote: vi.fn(async (n) => { notes.push({ body: n.body }); }),
    ...over,
  };
  return { deps, store, notes };
}

describe("sendVrsAuthorizeRequest review options", () => {
  it("merges hold fields after validation and returns VRS AI's raw state", async () => {
    const fetchImpl = fakeFetch(202, { call_id: "vrs_5", state: "pending_approval" });
    const result = await sendVrsAuthorizeRequest({
      ...CONFIG,
      payload: { service_order: "13538277", tech_id: "jdoe", tech_phone: "+12145550199" } as any,
      skipSourceParse: true,
      extraFields: { hold_for_review: true, review_source: "vrs_express" },
      fetchImpl,
    });
    expect(result).toMatchObject({ kind: "accepted", callId: "vrs_5", rawState: "pending_approval" });
    const sent = JSON.parse((fetchImpl as any).mock.calls[0][1].body);
    expect(sent).toMatchObject({
      hold_for_review: true,
      review_source: "vrs_express",
      callback_url: CONFIG.callbackUrl,
      callback_secret: CONFIG.callbackSecret,
    });
  });

  it("puts FastAPI detail in the message only when asked", async () => {
    const detail = [{ loc: ["body", "tech_phone"], msg: "Field required" }];
    const withDetail = await sendVrsAuthorizeRequest({
      ...CONFIG, payload: {} as any, skipSourceParse: true, includeErrorDetail: true,
      fetchImpl: fakeFetch(422, { detail }),
    });
    expect(withDetail).toMatchObject({ kind: "failed", status: 422 });
    expect((withDetail as any).message).toContain("tech_phone: Field required");
    const without = await sendVrsAuthorizeRequest({
      ...CONFIG, payload: {} as any, skipSourceParse: true, fetchImpl: fakeFetch(422, { detail }),
    });
    expect((without as any).message).toBe("VRS AI request failed with HTTP 422");
  });
});

describe("buildVrsAiReviewPayload", () => {
  it("builds a best-effort request for a ticket with no AHS details", () => {
    const payload = buildVrsAiReviewPayload(searsTicket, { name: "Jane Doe" });
    expect(payload).toMatchObject({
      service_order: "13538277",
      tech_id: "jdoe",
      tech_phone: "+12145550199",
      tech_name: "Jane Doe",
      partner_id: "",
      proc_id: "SP123",
      district_number: "8175",
      part_id: "W10820048",
      part_price: "189.50",
    });
    expect(missingReviewFields(payload)).toEqual(expect.arrayContaining(["brand", "model_number", "customer_name"]));
  });

  it("drops a \"not found\" plan id so VRS AI can route on partner_id", () => {
    const payload = buildVrsAiReviewPayload(
      { ...searsTicket, warrantyType: "first_american", procId: "not found" },
      { name: "Jane Doe" },
    );
    expect(payload).toMatchObject({ partner_id: "FIRST_AMERICAN", proc_id: "" });
  });

  it("uses the full AHS request when the ticket's AHS details are complete", () => {
    const payload = buildVrsAiReviewPayload(ahsTicket, { name: "Jane Doe" });
    expect(payload).toMatchObject({ partner_id: "AHS", brand: "Whirlpool", cta_no: "AHS-778812" });
    expect(payload).not.toHaveProperty("callback_url");
    expect(missingReviewFields(payload)).toEqual([]);
  });
});

describe("sendSubmissionForVrsAiReview — no bridge row", () => {
  it("sends with hold_for_review and records the call in a staff note", async () => {
    const { deps, notes } = makeDeps();
    const result = await sendSubmissionForVrsAiReview(deps, searsTicket, { id: 3, role: "vrs_agent" });
    expect(result).toMatchObject({ kind: "sent", callId: "vrs_77", state: "pending_approval", held: true, via: "direct" });
    const call = (deps.send as any).mock.calls[0][0];
    expect(call).toMatchObject({ skipSourceParse: true, includeErrorDetail: true, extraFields: { hold_for_review: true, review_source: "vrs_express" } });
    expect(notes[0].body.startsWith(VRS_AI_REVIEW_NOTE_PREFIX)).toBe(true);
    expect(await getVrsAiReviewStatus(deps, searsTicket.id)).toMatchObject({ sent: true, callId: "vrs_77", via: "direct" });

    const again = await sendSubmissionForVrsAiReview(deps, searsTicket, { id: 3, role: "vrs_agent" });
    expect(again).toMatchObject({ kind: "error", status: 409, code: "VRS_AI_ALREADY_SENT" });
    expect((deps.send as any).mock.calls).toHaveLength(1);
  });

  it("surfaces a VRS AI 422 with the fields the ticket lacks", async () => {
    const { deps, notes } = makeDeps({
      send: vi.fn(async () => ({ kind: "failed", status: 422, message: "VRS AI request failed with HTTP 422: tech_phone: Field required" })) as any,
    });
    const result = await sendSubmissionForVrsAiReview(deps, searsTicket, { id: 3, role: "vrs_agent" });
    expect(result).toMatchObject({ kind: "error", status: 422, code: "VRS_AI_DISPATCH_FAILED" });
    expect((result as any).message).toContain("tech_phone");
    expect((result as any).missingFields).toContain("brand");
    expect(notes).toHaveLength(0);
  });

  it("refuses with 503 when VRS AI is not configured", async () => {
    const { deps } = makeDeps({ resolveConfig: () => undefined });
    const result = await sendSubmissionForVrsAiReview(deps, searsTicket, { id: 3, role: "vrs_agent" });
    expect(result).toMatchObject({ kind: "error", status: 503, code: "VRS_AI_NOT_CONFIGURED" });
  });
});

describe("sendSubmissionForVrsAiReview — bridge row", () => {
  const built = buildAppVrsAuthorizePayload(ahsTicket, { name: "Jane Doe", racId: "jdoe" });
  if (!built.ok) throw new Error(built.reason);
  const bridge = {
    id: 44,
    submissionId: ahsTicket.id,
    createdAt: new Date(),
    callId: "vrs_call_x",
    providerCallId: null,
    state: "pending_review",
    dispatchError: null,
    dispatchedAt: null,
    requestPayload: built.payload,
    callbackUrl: "",
    callbackSecretCipher: "",
    callbackSecretIv: "",
    callbackSecretAuthTag: "",
    callbackSecretSalt: "",
    webhookEventId: null,
  } as unknown as VrsBridgeRecord;

  it("dispatches the stored request held for review and records state reviewing", async () => {
    const { deps, store } = makeDeps({}, bridge);
    const result = await sendSubmissionForVrsAiReview(deps, ahsTicket, { id: 3, role: "vrs_agent" });
    expect(result).toMatchObject({ kind: "sent", callId: "vrs_77", held: true, via: "bridge" });
    expect(store.markAccepted).toHaveBeenCalledWith(44, "vrs_77", "reviewing");
    const call = (deps.send as any).mock.calls[0][0];
    expect(call.extraFields).toEqual({ hold_for_review: true, review_source: "vrs_express" });
    expect(call.skipSourceParse).toBeUndefined();
    expect(call.payload.partner_id).toBe("AHS");
  });

  it("keeps VRS AI's state when it did not hold the call", async () => {
    const { deps, store } = makeDeps({
      send: vi.fn(async () => ({ kind: "accepted", callId: "vrs_78", state: "queued", duplicate: false, rawState: "queued" })) as any,
    }, bridge);
    const result = await sendSubmissionForVrsAiReview(deps, ahsTicket, { id: 3, role: "vrs_agent" });
    expect(result).toMatchObject({ kind: "sent", held: false });
    expect(store.markAccepted).toHaveBeenCalledWith(44, "vrs_78", "queued");
  });

  it("does not resend a ticket VRS AI already has", async () => {
    const { deps } = makeDeps({}, { ...bridge, providerCallId: "vrs_12", state: "dialing" } as VrsBridgeRecord);
    const result = await sendSubmissionForVrsAiReview(deps, ahsTicket, { id: 3, role: "vrs_agent" });
    expect(result).toMatchObject({ kind: "error", status: 409, callId: "vrs_12" });
    expect(deps.send).not.toHaveBeenCalled();
  });
});
