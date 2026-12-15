// Automatic "Send to VRS AI for review" (VRS_AI_AUTO_REVIEW_ENABLED):
// eligibility, fire-and-forget hook, idempotency, refusal notes, retry
// policy, and VRS AI results closing a held ticket without an Express claim
// or Stage 1 approval while every other ticket keeps the guard.
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  VRS_AI_AUTO_REVIEW_NOT_SENT_PREFIX,
  VRS_AI_AUTO_REVIEW_RETRY_DELAYS_MS,
  createVrsAiAutoReview,
  isVrsAiAutoReviewEligible,
  isVrsAiHeldReviewTicket,
  type VrsAiAutoReviewDeps,
} from "../server/vrs-ai-auto-review";
import {
  VRS_AI_REVIEW_SENT_NOTE_PREFIX,
  type VrsAiReviewDeps,
} from "../server/vrs-ai-review";
import { createVrsSashaIntake } from "../server/vrs-sasha-intake";
import { dispatchVrsAiForSubmission, type VrsBridgeRecord } from "../server/vrs-sasha-queue";
import { createVrsWebhookSignature, sendVrsAuthorizeRequest } from "../server/vrs-sasha-contract";
import { validateAutomatedApproval } from "../server/vrs-callback-safety";
import { createHandlerHarness, approvalFixture } from "./helpers/vrs-handler-harness";
import { validV9AuthorizePayload } from "./fixtures/vrs-authorize-payloads";

const CONFIG = {
  baseUrl: "https://vrs-ai.example",
  apiKey: "test-key",
  callbackUrl: "https://vrs-express.example/api/integrations/vrs-ai/v1/webhook",
  callbackSecret: "a-callback-secret-long-enough",
};

const ahsTicket = {
  id: 501,
  technicianId: 7,
  racId: "jdoe",
  serviceOrder: "8175-13538277",
  districtCode: "8175",
  applianceType: "laundry",
  applianceKind: "washer",
  requestType: "authorization",
  warrantyType: "american_home_shield",
  warrantyProvider: "American Home Shield",
  issueDescription: "Washer leaks from the pump.",
  estimateAmount: "189.50",
  partNumbers: JSON.stringify(["W10820048"]),
  photos: null,
  phone: "(214) 555-0199",
  phoneOverride: null,
  technicianLdapId: "jdoe",
  ticketStatus: "queued",
  stage1Status: "pending",
  submissionApproved: false,
  procId: null,
  clientNm: null,
  ahsDetails: null,
  createdAt: new Date("2026-12-09T15:00:00.000Z"),
} as any;

const HELD = { kind: "accepted", callId: "vrs_77", state: "queued", duplicate: false, rawState: "pending_approval" };

function makeAuto(options: {
  ticket?: any;
  send?: VrsAiReviewDeps["send"];
  bridge?: VrsBridgeRecord;
  enabled?: boolean;
  listCandidates?: VrsAiAutoReviewDeps["listCandidates"];
} = {}) {
  const notes: { body: string }[] = [];
  const sleeps: number[] = [];
  const store = {
    getBySubmissionId: vi.fn(async () => options.bridge),
    markDispatching: vi.fn(async () => true),
    markAccepted: vi.fn(async () => undefined),
    markDispatchFailed: vi.fn(async () => undefined),
    recordAcceptedReviewCall: vi.fn(async (input: any, providerCallId: string, state: string) => ({
      kind: "recorded" as const,
      record: { ...input, id: 9, providerCallId, state } as VrsBridgeRecord,
    })),
  };
  const review: VrsAiReviewDeps = {
    authenticateToken: (_req, _res, next) => next(),
    requireRole: () => (_req, _res, next) => next(),
    isEnabled: () => false, // the manual button flag is irrelevant here
    getSubmission: vi.fn(async () => options.ticket ?? ahsTicket),
    getUser: async () => ({ name: "Jane Doe", racId: "jdoe" }),
    store,
    resolveConfig: () => CONFIG,
    send: options.send ?? (vi.fn(async () => HELD) as any),
    getNotes: async () => notes,
    createNote: vi.fn(async (note) => { notes.push({ body: note.body }); }),
  };
  const auto = createVrsAiAutoReview({
    isEnabled: () => options.enabled ?? true,
    review,
    getSystemActor: async () => ({ id: 99, role: "vrs_agent" }),
    listCandidates: options.listCandidates,
    sleep: async (ms) => { sleeps.push(ms); },
    log: () => undefined,
  });
  return { auto, review, store, notes, sleeps };
}

describe("eligibility: AHS / First American authorization tickets only", () => {
  it.each([
    [{ warrantyType: "american_home_shield" }, true],
    [{ warrantyType: "first_american" }, true],
    [{ warrantyType: "first_american", ticketStatus: "pending" }, true],
    [{ warrantyType: "sears_protect" }, false],
    [{ warrantyType: "b2b" }, false],
    [{ requestType: "parts_nla" }, false],
    [{ requestType: "infestation_non_accessible" }, false],
    [{ ticketStatus: "completed" }, false],
    [{ ticketStatus: "rejected" }, false],
    [{ submissionApproved: true }, false],
  ])("%j -> %s", (change, expected) => {
    expect(isVrsAiAutoReviewEligible({ ...ahsTicket, ...change })).toBe(expected);
  });

  it("schedules nothing when the flag is off or the ticket is not eligible", () => {
    const off = makeAuto({ enabled: false });
    expect(off.auto.schedule(ahsTicket, "technician")).toBe(false);
    const sears = makeAuto();
    expect(sears.auto.schedule({ ...ahsTicket, warrantyType: "sears_protect" }, "technician")).toBe(false);
    expect(off.review.send).not.toHaveBeenCalled();
    expect(sears.review.send).not.toHaveBeenCalled();
  });
});

describe("hook is fire-and-forget", () => {
  it("returns before VRS AI answers and never throws to the caller", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const send = vi.fn(async () => { await gate; return HELD; }) as any;
    const { auto, review } = makeAuto({ send });
    const started = Date.now();
    expect(auto.schedule(ahsTicket, "technician")).toBe(true);
    expect(Date.now() - started).toBeLessThan(50);
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    release();
    await vi.waitFor(() => expect(review.createNote).toHaveBeenCalled());

    const broken = makeAuto({ send: vi.fn(async () => { throw new Error("boom"); }) as any });
    expect(() => broken.auto.schedule(ahsTicket, "technician")).not.toThrow();
  });
});

describe("sending and idempotency", () => {
  it("sends held for review and records the call on an app-origin bridge row", async () => {
    const { auto, review, store, notes } = makeAuto();
    const outcome = await auto.sendNow(ahsTicket.id, "technician");
    expect(outcome).toMatchObject({ kind: "sent", callId: "vrs_77", bridgeRow: "recorded" });
    const call = (review.send as any).mock.calls[0][0];
    expect(call.extraFields).toEqual({ hold_for_review: true, review_source: "vrs_express" });
    expect(store.recordAcceptedReviewCall).toHaveBeenCalledWith(
      expect.objectContaining({ submissionId: ahsTicket.id, serviceOrder: "13538277", callbackUrl: "", techId: "jdoe" }),
      "vrs_77",
      "reviewing",
    );
    expect(notes[0].body.startsWith(`${VRS_AI_REVIEW_SENT_NOTE_PREFIX}vrs_77 (state pending_approval)`)).toBe(true);
  });

  it("never sends the same ticket twice (in flight, then already sent)", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const send = vi.fn(async () => { await gate; return HELD; }) as any;
    const { auto } = makeAuto({ send });
    const first = auto.sendNow(ahsTicket.id, "technician");
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(await auto.sendNow(ahsTicket.id, "sweeper")).toMatchObject({ kind: "skipped", reason: "a send is already running" });
    release();
    await first;
    expect(await auto.sendNow(ahsTicket.id, "sweeper")).toMatchObject({ kind: "skipped" });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("does not resend a ticket whose bridge row VRS AI already has", async () => {
    const bridge = { id: 4, submissionId: ahsTicket.id, callId: "c", providerCallId: "vrs_12", state: "reviewing", requestPayload: {} } as any;
    const { auto, review } = makeAuto({ bridge });
    expect(await auto.sendNow(ahsTicket.id, "sweeper")).toMatchObject({ kind: "skipped", reason: expect.stringContaining("vrs_12") });
    expect(review.send).not.toHaveBeenCalled();
  });

  it("Stage 1 Approve & Send after an auto send does not resend", async () => {
    const authorize = vi.fn();
    const result = await dispatchVrsAiForSubmission({
      submissionId: ahsTicket.id,
      store: {
        getBySubmissionId: async () => ({ id: 9, submissionId: ahsTicket.id, callId: "c", providerCallId: "vrs_77", state: "reviewing", requestPayload: {} } as any),
        markDispatching: vi.fn(async () => true),
        markAccepted: vi.fn(),
        markDispatchFailed: vi.fn(),
      },
      client: { authorize },
      callbackUrl: CONFIG.callbackUrl,
      callbackSecret: CONFIG.callbackSecret,
    });
    expect(result).toEqual({ kind: "already_dispatched", providerCallId: "vrs_77", state: "reviewing" });
    expect(authorize).not.toHaveBeenCalled();
  });

  it("sweeps only when enabled, a small batch, one ticket at a time", async () => {
    const listCandidates = vi.fn(async () => [ahsTicket.id]);
    const { auto, review } = makeAuto({ listCandidates });
    expect(await auto.sweep()).toEqual({ tried: 1, sent: 1 });
    expect(listCandidates).toHaveBeenCalledWith(expect.any(Date), 10);
    expect((review.send as any).mock.calls).toHaveLength(1);
    const off = makeAuto({ enabled: false, listCandidates });
    expect(await off.auto.sweep()).toEqual({ tried: 0, sent: 0 });
  });
});

describe("SASHA intake hook", () => {
  it("calls onAccepted with the new ticket only after the bridge row is accepted", async () => {
    const onAccepted = vi.fn();
    const makeIntake = (duplicate: boolean) => createVrsSashaIntake({
      store: {
        findActiveByServiceOrder: async () => undefined,
        findLocallyAppliedRetryableFailedV8SubmissionsByServiceOrder: async () => [],
        createIntake: async (input) => duplicate
          ? { kind: "duplicate", record: { ...input, id: 1, state: "reviewing" } as any }
          : { kind: "accepted", record: { ...input, id: 1, state: "pending_review" } as any, createdAt: new Date() },
      },
      resolveTechnician: async () => ({ ldapId: validV9AuthorizePayload.tech_id, name: "Tina", phone: "+12145550199", district: "8175", isActive: true }),
      resolveTechUser: async () => ({ id: 5, name: "Tina", role: "technician" }),
      encryptCallbackSecret: () => ({ cipher: "c", iv: "i", authTag: "a", salt: "s" }),
      generateCallId: () => "vrs_call_1",
      createTicket: async () => ({ kind: "created", submissionId: 77 }),
      onAccepted,
    });
    expect((await makeIntake(false).receive(validV9AuthorizePayload as any)).kind).toBe("accepted");
    expect(onAccepted).toHaveBeenCalledWith(77);
    onAccepted.mockClear();
    expect((await makeIntake(true).receive(validV9AuthorizePayload as any)).kind).toBe("duplicate");
    expect(onAccepted).not.toHaveBeenCalled();
  });
});

describe("refusals", () => {
  it("writes one staff note per distinct reason and leaves the ticket alone", async () => {
    const send = vi.fn(async () => ({ kind: "failed", status: 422, code: "MISSING_PARTNER", message: "VRS AI refused the request with HTTP 422 (MISSING_PARTNER)" })) as any;
    const { auto, review, notes, sleeps, store } = makeAuto({ send });
    const outcome = await auto.sendNow(ahsTicket.id, "technician");
    expect(outcome).toMatchObject({ kind: "refused", noted: true, attempts: 1 });
    expect(sleeps).toEqual([]);
    expect(notes).toHaveLength(1);
    expect(notes[0].body.startsWith(VRS_AI_AUTO_REVIEW_NOT_SENT_PREFIX)).toBe(true);
    expect(notes[0].body).toContain("MISSING_PARTNER");
    expect(notes[0].body).toMatch(/; missing: .*brand/);
    expect(store.recordAcceptedReviewCall).not.toHaveBeenCalled();

    expect(await auto.sendNow(ahsTicket.id, "sweeper")).toMatchObject({ kind: "refused", noted: false });
    expect(notes).toHaveLength(1);
    expect((review.createNote as any).mock.calls).toHaveLength(1);
  });

  it("surfaces VRS AI's top-level code / error when the body has no message", async () => {
    const fetchImpl = (status: number, body: unknown) =>
      vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
    const coded = await sendVrsAuthorizeRequest({
      ...CONFIG, payload: {} as any, skipSourceParse: true, includeErrorDetail: true,
      fetchImpl: fetchImpl(422, { code: "MISSING_APPLIANCE_AGE" }),
    });
    expect(coded).toMatchObject({ kind: "failed", status: 422, code: "MISSING_APPLIANCE_AGE" });
    expect((coded as any).message).toBe("VRS AI refused the request with HTTP 422 (MISSING_APPLIANCE_AGE)");
    const errored = await sendVrsAuthorizeRequest({
      ...CONFIG, payload: {} as any, skipSourceParse: true,
      fetchImpl: fetchImpl(400, { error: "UNSUPPORTED_PARTNER" }),
    });
    expect(errored).toMatchObject({ kind: "failed", status: 400, code: "UNSUPPORTED_PARTNER" });
  });

  it("a local refusal on the bridge path is not retried", async () => {
    const { callback_secret: _s, ...stored } = validV9AuthorizePayload as any;
    const bridge = {
      id: 5, submissionId: ahsTicket.id, callId: "vrs_call_5", providerCallId: null, state: "pending_review",
      requestPayload: { ...stored, partner_id: "Sears Protect", b2b_client_id: "", proc_id: "" },
      callbackUrl: "https://sasha.example/callback",
    } as any;
    const { auto, review, notes, sleeps } = makeAuto({ bridge });
    expect(await auto.sendNow(ahsTicket.id, "sasha")).toMatchObject({ kind: "refused", attempts: 1 });
    expect(review.send).not.toHaveBeenCalled();
    expect(sleeps).toEqual([]);
    expect(notes[0].body).toContain("Not sent to VRS AI");
  });
});

describe("retry policy", () => {
  it("retries 429 / 5xx / timeout up to 3 times with backoff", async () => {
    const send = vi.fn()
      .mockResolvedValueOnce({ kind: "rate_limited", retryAfterSeconds: 5, message: "slow down" })
      .mockResolvedValueOnce({ kind: "failed", status: 503, message: "VRS AI request failed with HTTP 503" })
      .mockResolvedValueOnce({ kind: "failed", message: "The operation was aborted due to timeout" })
      .mockResolvedValueOnce(HELD) as any;
    const { auto, sleeps, notes } = makeAuto({ send });
    expect(await auto.sendNow(ahsTicket.id, "technician")).toMatchObject({ kind: "sent", attempts: 4 });
    expect(sleeps).toEqual([...VRS_AI_AUTO_REVIEW_RETRY_DELAYS_MS]);
    expect(notes.filter((n) => n.body.includes("Not sent"))).toHaveLength(0);
  });

  it("leaves a still-failing ticket to the sweeper with no refusal note", async () => {
    const send = vi.fn(async () => ({ kind: "failed", status: 502, message: "bad gateway" })) as any;
    const { auto, notes } = makeAuto({ send });
    expect(await auto.sendNow(ahsTicket.id, "technician")).toMatchObject({ kind: "retry_later", attempts: 4 });
    expect(send).toHaveBeenCalledTimes(4);
    expect(notes).toHaveLength(0);
  });

  it("does not retry a 4xx", async () => {
    const send = vi.fn(async () => ({ kind: "failed", status: 401, message: "unauthorized" })) as any;
    const { auto } = makeAuto({ send });
    expect(await auto.sendNow(ahsTicket.id, "technician")).toMatchObject({ kind: "refused", attempts: 1 });
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe("held sends skip the local appliance-age gate", () => {
  const { callback_secret: _s, ...stored } = validV9AuthorizePayload as any;
  const record = () => ({
    id: 6, submissionId: 1, callId: "vrs_call_6", providerCallId: null, state: "pending_review",
    requestPayload: { ...stored, appliance_age: 0 }, callbackUrl: "https://sasha.example/callback",
  } as any);
  const store = () => ({
    getBySubmissionId: async () => record(),
    markDispatching: vi.fn(async () => true),
    markAccepted: vi.fn(async () => undefined),
    markDispatchFailed: vi.fn(async () => undefined),
  });
  it("refuses an age-0 row for a normal dispatch but sends it held for review", async () => {
    const authorize = vi.fn(async () => ({ kind: "accepted" as const, callId: "vrs_1", state: "queued", duplicate: false }));
    const normal = await dispatchVrsAiForSubmission({ submissionId: 1, store: store(), client: { authorize }, ...{ callbackUrl: CONFIG.callbackUrl, callbackSecret: CONFIG.callbackSecret } });
    expect(normal).toMatchObject({ kind: "failed", refused: true, message: expect.stringContaining("appliance age") });
    expect(authorize).not.toHaveBeenCalled();
    const held = await dispatchVrsAiForSubmission({ submissionId: 1, store: store(), client: { authorize }, callbackUrl: CONFIG.callbackUrl, callbackSecret: CONFIG.callbackSecret, holdForReview: true });
    expect(held).toMatchObject({ kind: "accepted", providerCallId: "vrs_1" });
  });
});

describe("held-review marker", () => {
  const note = (body: string) => ({ getNotes: async () => [{ body }] });
  it("only for the held call, only with the flag on", async () => {
    const held = `${VRS_AI_REVIEW_SENT_NOTE_PREFIX}vrs_77 (state pending_approval).`;
    expect(await isVrsAiHeldReviewTicket({ isEnabled: () => true, ...note(held) }, { submissionId: 1, callIds: ["vrs_77"] })).toBe(true);
    expect(await isVrsAiHeldReviewTicket({ isEnabled: () => false, ...note(held) }, { submissionId: 1, callIds: ["vrs_77"] })).toBe(false);
    expect(await isVrsAiHeldReviewTicket({ isEnabled: () => true, ...note(held) }, { submissionId: 1, callIds: ["vrs_78"] })).toBe(false);
    const notHeld = `${VRS_AI_REVIEW_SENT_NOTE_PREFIX}vrs_77 (state dialing). VRS AI did not report it as held.`;
    expect(await isVrsAiHeldReviewTicket({ isEnabled: () => true, ...note(notHeld) }, { submissionId: 1, callIds: ["vrs_77"] })).toBe(false);
    const refused = `${VRS_AI_AUTO_REVIEW_NOT_SENT_PREFIX}vrs_77 (state pending_approval); missing: none`;
    expect(await isVrsAiHeldReviewTicket({ isEnabled: () => true, ...note(refused) }, { submissionId: 1, callIds: ["vrs_77"] })).toBe(false);
    expect(await isVrsAiHeldReviewTicket(
      { isEnabled: () => true, getNotes: async () => [] },
      { submissionId: 1, callIds: ["vrs_77"], bridge: { submissionId: 1, providerCallId: "vrs_77", state: "reviewing" } },
    )).toBe(true);
  });

  it("the exemption covers Stage 1 only; workflow and warranty checks remain", () => {
    const ticket = { serviceOrder: "0001-99090801", technicianLdapId: "TESTTECH", requestType: "authorization", warrantyProvider: "AHS", submissionApproved: false, stage1Status: "pending" };
    const event = { soNo: "99090801", techId: "TESTTECH", occurredAt: "2026-09-08T14:00:00Z" };
    expect(() => validateAutomatedApproval(ticket, event)).toThrow(/human must approve Stage 1/);
    expect(() => validateAutomatedApproval(ticket, event, { heldForReview: true })).not.toThrow();
    expect(() => validateAutomatedApproval({ ...ticket, warrantyProvider: "Sears Protect" }, event, { heldForReview: true })).toThrow(/external authorization workflow/);
    expect(() => validateAutomatedApproval({ ...ticket, requestType: "parts_nla" }, event, { heldForReview: true })).toThrow(/NLA/);
  });
});

describe("VRS AI results for an auto-sent, unclaimed ticket", () => {
  let oldKey: string | undefined;
  let oldWebhook: string | undefined;
  beforeEach(() => {
    oldKey = process.env.VRS_SASHA_API_KEY;
    oldWebhook = process.env.VRS_AI_WEBHOOK_SECRET;
    process.env.VRS_SASHA_API_KEY = "handler-test-key";
    process.env.VRS_AI_WEBHOOK_SECRET = "signed-handler-key";
  });
  afterEach(() => {
    if (oldKey === undefined) delete process.env.VRS_SASHA_API_KEY; else process.env.VRS_SASHA_API_KEY = oldKey;
    if (oldWebhook === undefined) delete process.env.VRS_AI_WEBHOOK_SECRET; else process.env.VRS_AI_WEBHOOK_SECRET = oldWebhook;
  });
  const unclaimed = {
    ticketStatus: "queued",
    assignedTo: null,
    claimedAt: null,
    stage1ReviewedBy: null,
    stage1ReviewedAt: null,
    reviewedBy: null,
    stage1Status: "pending",
    submissionApproved: false,
    agentNotes: null,
  };
  const postResult = (app: any, body: Record<string, unknown> = approvalFixture) =>
    request(app).post("/api/integrations/vrs-ai/v1/call-result").set("X-API-Key", "handler-test-key").send(body);

  it("call-result closes it with no claim and no Stage 1, as the system account", async () => {
    const f = createHandlerHarness(unclaimed, { heldReview: true, systemActorId: 99 });
    const res = await postResult(f.app);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ closed: true, ticket_status: "completed" });
    expect(f.row).toMatchObject({ ticketStatus: "completed", stage1Status: "approved", stage2Status: "approved", submissionApproved: true, authCode: "TEST-AUTH" });
    // Attributed to the reviewer of record (the system account here; the
    // harness's getUser answers id 8 for every id).
    expect(f.row.assignedTo).toBe(8);
    expect(f.updates).toHaveLength(1);
    expect(f.updates[0].snapshot).toMatchObject({ heldForReview: true });
    expect(f.sms).toHaveLength(1);
  });

  it("without a reviewer of record (no system account) nothing is applied", async () => {
    const f = createHandlerHarness(unclaimed, { heldReview: true });
    const res = await postResult(f.app);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("TICKET_CLOSE_FAILED");
    expect(f.updates).toHaveLength(0);
  });

  it("call-result rejects it back to the technician on a VRS AI decline", async () => {
    const f = createHandlerHarness(unclaimed, { heldReview: true, systemActorId: 99 });
    const { authNumber: _a, authorizedAmount: _b, ...rest } = approvalFixture as any;
    const res = await postResult(f.app, { ...rest, state: "denied", denyReason: "Not covered: cosmetic damage" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ closed: true, ticket_status: "rejected", auth_number: null });
    expect(f.row.ticketStatus).toBe("rejected");
    expect(f.row.stage1Status).toBe("rejected");
    expect(JSON.parse(f.row.rejectionReasons)).toEqual(["Not covered: cosmetic damage"]);
    expect(f.row.agentNotes).toContain("VRS AI denied authorization");
  });

  it("the signed webhook closes it too", async () => {
    const f = createHandlerHarness(unclaimed, { heldReview: true, systemActorId: 99 });
    const body = JSON.stringify(approvalFixture);
    const res = await request(f.app).post("/api/integrations/vrs-ai/v1/webhook")
      .set("Content-Type", "application/json")
      .set("X-VRS-Signature", createVrsWebhookSignature(body, "signed-handler-key"))
      .set("X-VRS-Event-Id", approvalFixture.eventId)
      .set("X-VRS-Timestamp", String(Date.now()))
      .send(body);
    expect(res.status).toBe(200);
    expect(f.row.ticketStatus).toBe("completed");
    expect(f.row.submissionApproved).toBe(true);
  });

  it("the guard still rejects an unclaimed ticket that was not auto-sent", async () => {
    const f = createHandlerHarness(unclaimed, { systemActorId: 99 });
    const res = await postResult(f.app);
    expect(res.status).toBe(409);
    expect(f.updates).toHaveLength(0);
    expect(f.sms).toHaveLength(0);
    expect(f.row.ticketStatus).toBe("queued");

    // Stage 1 approved elsewhere but still queued: not closable either.
    const g = createHandlerHarness({ ...unclaimed, stage1Status: "approved", submissionApproved: true, stage1ReviewedBy: 7 });
    const queued = await postResult(g.app);
    expect(queued.status).toBe(409);
    expect(queued.body.error).toBe("TICKET_NOT_CLOSABLE");
    expect(g.updates).toHaveLength(0);
  });

  it("a decline for a ticket that was not held is left for its operator", async () => {
    const f = createHandlerHarness({});
    const { authNumber: _a, authorizedAmount: _b, ...rest } = approvalFixture as any;
    const res = await postResult(f.app, { ...rest, state: "denied", denyReason: "Not covered" });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("DENIED_RESULT_NOT_APPLIED");
    expect(f.updates).toHaveLength(0);
  });
});
