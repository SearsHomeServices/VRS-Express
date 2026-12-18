import fs from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { STAGE_ONE_DIRECT_NOTE_PREFIX, sendStageOneWithoutBridge } from "../server/vrs-stage-one-direct";
import { decideVrsStageOneBridge } from "../server/vrs-stage-one-bridge";
import {
  applyStageOneVrsAiChoices,
  canSendToVrsAiWithoutBridge,
  getVrsAiApprovalCopy,
} from "../client/src/lib/vrsAiBridge";

const CONFIG = {
  baseUrl: "https://vrs-ai.example",
  apiKey: "test-key",
  callbackUrl: "https://vrs-express.example/api/integrations/vrs-ai/v1/webhook",
  callbackSecret: "a-callback-secret-long-enough",
};

// A technician AHS ticket with no bridge row and no saved AHS details.
const ahsTicket = {
  id: 901,
  technicianId: 7,
  racId: "jdoe",
  serviceOrder: "8175-13538277",
  districtCode: "8175",
  applianceType: "laundry",
  applianceKind: "washer",
  requestType: "authorization",
  warrantyType: "american_home_shield",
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
  procId: null,
  clientNm: null,
  ahsDetails: null,
  createdAt: new Date("2026-12-18T15:00:00.000Z"),
} as any;

const ACTOR = { id: 3, role: "vrs_agent", loginId: "HJABARK" };

function makeDeps(sendResult: unknown = { kind: "accepted", callId: "vrs_77", state: "queued", duplicate: false, rawState: "queued" }) {
  const notes: string[] = [];
  const recordAcceptedReviewCall = vi.fn(async () => ({ kind: "recorded" as const, record: {} as any }));
  const deps = {
    resolveConfig: () => CONFIG,
    getUser: async () => ({ name: "Jane Doe", racId: "jdoe" }),
    send: vi.fn(async () => sendResult) as any,
    store: {
      getBySubmissionId: vi.fn(async () => undefined),
      markDispatching: vi.fn(async () => true),
      markAccepted: vi.fn(async () => undefined),
      markDispatchFailed: vi.fn(async () => undefined),
      recordAcceptedReviewCall,
    },
    createNote: vi.fn(async (n: { body: string }) => { notes.push(n.body); }),
  };
  return { deps, notes, recordAcceptedReviewCall };
}

describe("sendStageOneWithoutBridge", () => {
  it("sends without hold_for_review, links the call to the ticket and notes it", async () => {
    const { deps, notes, recordAcceptedReviewCall } = makeDeps();
    const result = await sendStageOneWithoutBridge(deps as any, ahsTicket, ACTOR);
    expect(result).toEqual({ kind: "direct_accepted", callId: "vrs_77", state: "queued" });

    const sent = deps.send.mock.calls[0][0];
    expect(sent).toMatchObject({ ...CONFIG, skipSourceParse: true, includeErrorDetail: true });
    expect(sent).not.toHaveProperty("extraFields");
    expect(sent.payload).not.toHaveProperty("hold_for_review");
    expect(sent.payload).toMatchObject({ service_order: "13538277", partner_id: "AHS", reason_for_call: "authorization" });

    expect(recordAcceptedReviewCall).toHaveBeenCalledTimes(1);
    const [intake, providerCallId, state] = recordAcceptedReviewCall.mock.calls[0] as unknown as [any, string, string];
    expect(intake.submissionId).toBe(901);
    expect(providerCallId).toBe("vrs_77");
    expect(state).toBe("queued");

    expect(notes).toHaveLength(1);
    expect(notes[0].startsWith(`${STAGE_ONE_DIRECT_NOTE_PREFIX}HJABARK as call vrs_77 (state queued).`)).toBe(true);
    expect(notes[0]).toContain("Not on the ticket:");
  });

  it("carries the Local AI fields when given", async () => {
    const { deps } = makeDeps();
    await sendStageOneWithoutBridge(deps as any, ahsTicket, ACTOR, {
      extraFields: { ai_engine: "local", ai_engine_requested_by: "HJABARK" },
    });
    expect(deps.send.mock.calls[0][0].extraFields).toEqual({ ai_engine: "local", ai_engine_requested_by: "HJABARK" });
  });

  it("works for First American too", async () => {
    const { deps } = makeDeps();
    const result = await sendStageOneWithoutBridge(deps as any, { ...ahsTicket, warrantyType: "first_american" }, ACTOR);
    expect(result.kind).toBe("direct_accepted");
    expect(deps.send.mock.calls[0][0].payload.partner_id).toBe("FIRST_AMERICAN");
  });

  it("leaves other tickets alone", async () => {
    for (const ticket of [
      { ...ahsTicket, warrantyType: "sears_protect" },
      { ...ahsTicket, requestType: "parts_nla" },
    ]) {
      const { deps } = makeDeps();
      expect(await sendStageOneWithoutBridge(deps as any, ticket, ACTOR)).toEqual({ kind: "not_applicable" });
      expect(deps.send).not.toHaveBeenCalled();
    }
  });

  it("refuses without approving when VRS AI is not configured", async () => {
    const { deps } = makeDeps();
    deps.resolveConfig = () => undefined as any;
    const result = await sendStageOneWithoutBridge(deps as any, ahsTicket, ACTOR);
    expect(result).toMatchObject({ kind: "http_error", status: 503, code: "VRS_AI_NOT_CONFIGURED" });
    expect(deps.send).not.toHaveBeenCalled();
  });

  it("shows VRS AI's refusal and records nothing", async () => {
    const { deps, notes, recordAcceptedReviewCall } = makeDeps({
      kind: "failed",
      status: 422,
      message: "VRS AI refused: missing appliance_age",
      code: "MISSING_APPLIANCE_AGE",
    });
    const result = await sendStageOneWithoutBridge(deps as any, ahsTicket, ACTOR);
    expect(result).toMatchObject({ kind: "http_error", status: 422, code: "VRS_AI_DISPATCH_FAILED" });
    expect((result as any).message).toContain("missing appliance_age");
    expect((result as any).message).toContain("untick");
    expect(recordAcceptedReviewCall).not.toHaveBeenCalled();
    expect(notes).toHaveLength(0);
  });

  it("maps outages and rate limits", async () => {
    const outage = makeDeps({ kind: "failed", status: 503, message: "down" });
    expect(await sendStageOneWithoutBridge(outage.deps as any, ahsTicket, ACTOR)).toMatchObject({ status: 502 });
    const limited = makeDeps({ kind: "rate_limited", retryAfterSeconds: 30, message: "slow down" });
    expect(await sendStageOneWithoutBridge(limited.deps as any, ahsTicket, ACTOR)).toMatchObject({ status: 429, code: "VRS_AI_RATE_LIMITED" });
  });

  it("does not approve over a call VRS AI already has", async () => {
    const { deps, recordAcceptedReviewCall } = makeDeps({
      kind: "accepted", callId: "vrs_12", state: "queued", duplicate: true, rawState: "pending_approval",
    });
    const result = await sendStageOneWithoutBridge(deps as any, ahsTicket, ACTOR);
    expect(result).toMatchObject({ kind: "http_error", status: 409, code: "VRS_AI_ALREADY_SENT" });
    expect((result as any).message).toContain("vrs_12");
    expect(recordAcceptedReviewCall).not.toHaveBeenCalled();
  });

  it("still succeeds when linking the call fails, and says so in the note", async () => {
    const { deps, notes } = makeDeps();
    deps.store.recordAcceptedReviewCall = vi.fn(async () => { throw new Error("db"); }) as any;
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await sendStageOneWithoutBridge(deps as any, ahsTicket, ACTOR);
    errorSpy.mockRestore();
    expect(result.kind).toBe("direct_accepted");
    expect(notes[0]).toContain("not linked to this ticket (failed)");
  });
});

describe("Stage 1 gate with sendWithoutBridge", () => {
  function gateOptions(bridge: unknown, sendWithoutBridge?: () => Promise<any>, callsEnabled = true) {
    return {
      submissionId: 901,
      store: {
        getBySubmissionId: vi.fn(async () => bridge),
        markDispatching: vi.fn(),
        markAccepted: vi.fn(),
        markDispatchFailed: vi.fn(),
      },
      resolveConfig: () => CONFIG,
      createClient: () => ({ authorize: vi.fn() }),
      dispatch: vi.fn(async () => ({ kind: "already_dispatched", providerCallId: "x", state: "queued" })),
      isCallsEnabled: () => callsEnabled,
      ...(sendWithoutBridge ? { sendWithoutBridge } : {}),
    } as any;
  }

  it("uses it only for a ticket with no bridge row", async () => {
    const direct = vi.fn(async () => ({ kind: "direct_accepted", callId: "vrs_1", state: "queued" }));
    expect(await decideVrsStageOneBridge(gateOptions(undefined, direct))).toEqual({ kind: "direct_accepted", callId: "vrs_1", state: "queued" });
    expect(direct).toHaveBeenCalledTimes(1);

    const withBridge = vi.fn();
    const options = gateOptions({ id: 1, providerCallId: null }, withBridge);
    await decideVrsStageOneBridge(options);
    expect(withBridge).not.toHaveBeenCalled();
    expect(options.dispatch).toHaveBeenCalled();
  });

  it("never runs while VRS AI calls are off", async () => {
    const direct = vi.fn();
    expect(await decideVrsStageOneBridge(gateOptions(undefined, direct, false))).toEqual({ kind: "not_applicable" });
    expect(direct).not.toHaveBeenCalled();
  });

  it("is today's flow when not given", async () => {
    expect(await decideVrsStageOneBridge(gateOptions(undefined))).toEqual({ kind: "not_applicable" });
  });
});

describe("Stage 1 dialog choices", () => {
  const base = {
    callsEnabled: true,
    hasBridge: false,
    allowed: true,
    warrantyType: "american_home_shield",
    requestType: "authorization",
  };

  it("offers Send to VRS AI only to allowed users on AHS / FA tickets with no bridge row", () => {
    expect(canSendToVrsAiWithoutBridge(base)).toBe(true);
    expect(canSendToVrsAiWithoutBridge({ ...base, warrantyType: "first_american" })).toBe(true);
    expect(canSendToVrsAiWithoutBridge({ ...base, allowed: false })).toBe(false);
    expect(canSendToVrsAiWithoutBridge({ ...base, hasBridge: true })).toBe(false);
    expect(canSendToVrsAiWithoutBridge({ ...base, callsEnabled: false })).toBe(false);
    expect(canSendToVrsAiWithoutBridge({ ...base, warrantyType: "sears_protect" })).toBe(false);
    expect(canSendToVrsAiWithoutBridge({ ...base, requestType: "parts_nla" })).toBe(false);
  });

  it("puts only the offered and ticked choices in the body", () => {
    const all = { offerSendWithoutBridge: true, sendWithoutBridge: true, offerLocalAi: true, useLocalAi: true };
    expect(applyStageOneVrsAiChoices({}, all)).toEqual({ sendToVrsAi: true, useLocalAi: true });
    expect(applyStageOneVrsAiChoices({}, { ...all, sendWithoutBridge: false })).toEqual({ useLocalAi: true });
    expect(applyStageOneVrsAiChoices({}, { ...all, offerSendWithoutBridge: false, offerLocalAi: false })).toEqual({});
  });

  it("labels the approve as a VRS AI send when it will be one", () => {
    expect(getVrsAiApprovalCopy(null, true).button).toBe("Approve Submission");
    expect(getVrsAiApprovalCopy(null, true, true).button).toBe("Approve & Send to VRS AI");
    expect(getVrsAiApprovalCopy({} as any, true).button).toBe("Approve & Send to VRS AI");
  });
});

describe("wiring", () => {
  const routes = fs.readFileSync("server/routes.ts", "utf8");
  const dashboard = fs.readFileSync("client/src/pages/agent-dashboard.tsx", "utf8");

  it("the route sends without a bridge row only for a listed user who left it ticked", () => {
    expect(routes).toContain("sendToVrsAi: z.boolean().optional(),");
    expect(routes).toContain('const sendsWithoutBridge = action === "approve_submission" && sendToVrsAi === true && isLocalAiUser(stageOneLoginId);');
    expect(routes).toMatch(/sendWithoutBridge: sendsWithoutBridge\s+\? async \(\) => \{\s+const direct = await sendStageOneWithoutBridge\(/);
  });

  it("the dialog shows Send to VRS AI on by default and resets it on open", () => {
    expect(dashboard).toContain("{offerSendWithoutBridge && (");
    expect(dashboard).toContain('data-testid="checkbox-send-to-vrs-ai"');
    expect(dashboard).toMatch(/if \(confirmOpen\) \{\s+setUseLocalAi\(false\);\s+setSendToVrsAiWithoutBridge\(true\);\s+\}/);
  });
});
