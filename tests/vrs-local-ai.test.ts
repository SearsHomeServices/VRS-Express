import fs from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  LOCAL_AI_ACTIVITY_EVENT,
  LOCAL_AI_NOTE_PREFIX,
  buildLocalAiNote,
  isLocalAiUser,
  parseLocalAiUsers,
  recordLocalAiRequest,
  resolveLocalAiEngineFields,
} from "../server/vrs-local-ai";
import { sendVrsAuthorizeRequest } from "../server/vrs-sasha-contract";
import { applyLocalAiChoice, shouldOfferLocalAi } from "../client/src/lib/vrsAiBridge";
import { validV9AuthorizePayload } from "./fixtures/vrs-authorize-payloads";

const LISTED = { VRS_LOCAL_AI_USERS: "HJABARK" };

describe("VRS_LOCAL_AI_USERS", () => {
  it("lets nobody in when unset or blank", () => {
    expect(parseLocalAiUsers({}).size).toBe(0);
    expect(isLocalAiUser("HJABARK", {})).toBe(false);
    expect(isLocalAiUser("HJABARK", { VRS_LOCAL_AI_USERS: "" })).toBe(false);
    expect(isLocalAiUser("HJABARK", { VRS_LOCAL_AI_USERS: " , ," })).toBe(false);
  });

  it("matches login IDs case-insensitively from a comma-separated list", () => {
    expect(isLocalAiUser("hjabark", LISTED)).toBe(true);
    expect(isLocalAiUser(" HJabark ", LISTED)).toBe(true);
    const env = { VRS_LOCAL_AI_USERS: "hjabark, OTHER1 ,x2" };
    expect(isLocalAiUser("other1", env)).toBe(true);
    expect(isLocalAiUser("X2", env)).toBe(true);
  });

  it("refuses other users and missing login IDs", () => {
    expect(isLocalAiUser("EBONELL", LISTED)).toBe(false);
    expect(isLocalAiUser("HJABAR", LISTED)).toBe(false);
    expect(isLocalAiUser(null, LISTED)).toBe(false);
    expect(isLocalAiUser(undefined, LISTED)).toBe(false);
    expect(isLocalAiUser("", LISTED)).toBe(false);
  });
});

describe("resolveLocalAiEngineFields (server enforcement)", () => {
  it("adds ai_engine and the requester for a listed user who ticked the box", () => {
    expect(resolveLocalAiEngineFields({ requested: true, loginId: "HJABARK", env: LISTED })).toEqual({
      ai_engine: "local",
      ai_engine_requested_by: "HJABARK",
    });
  });

  it("ignores the flag for users not on the list", () => {
    expect(resolveLocalAiEngineFields({ requested: true, loginId: "EBONELL", env: LISTED })).toBeUndefined();
    expect(resolveLocalAiEngineFields({ requested: true, loginId: "HJABARK", env: {} })).toBeUndefined();
    expect(resolveLocalAiEngineFields({ requested: true, loginId: null, env: LISTED })).toBeUndefined();
  });

  it("needs a literal true", () => {
    for (const requested of [undefined, false, "true", 1, {}]) {
      expect(resolveLocalAiEngineFields({ requested, loginId: "HJABARK", env: LISTED })).toBeUndefined();
    }
  });

  it("caps the requester at 80 characters", () => {
    const long = "A".repeat(120);
    const fields = resolveLocalAiEngineFields({ requested: true, loginId: long, env: { VRS_LOCAL_AI_USERS: long } });
    expect(fields?.ai_engine_requested_by).toHaveLength(80);
  });
});

describe("/vrs/authorize body", () => {
  async function send(extraFields?: Record<string, unknown>) {
    let sentBody: Record<string, unknown> | undefined;
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      sentBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(JSON.stringify({ call_id: "vrs_42", state: "queued" }), {
        status: 202,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;
    const result = await sendVrsAuthorizeRequest({
      baseUrl: "https://vrs-dev.stage.nextgen.shs.com",
      apiKey: "test-api-key",
      callbackUrl: "https://vrs-express-dev.example.com/api/integrations/vrs-ai/v1/webhook",
      callbackSecret: "express-callback-secret-at-least-32-characters",
      payload: validV9AuthorizePayload,
      fetchImpl,
      ...(extraFields ? { extraFields } : {}),
    });
    return { result, sentBody: sentBody! };
  }

  it("carries ai_engine and ai_engine_requested_by when Local AI is requested", async () => {
    const fields = resolveLocalAiEngineFields({ requested: true, loginId: "HJABARK", env: LISTED })!;
    const { result, sentBody } = await send({ ...fields });
    expect(result).toMatchObject({ kind: "accepted", callId: "vrs_42" });
    expect(sentBody.ai_engine).toBe("local");
    expect(sentBody.ai_engine_requested_by).toBe("HJABARK");
    // Everything else is today's request.
    const { ai_engine: _e, ai_engine_requested_by: _r, ...rest } = sentBody;
    const { sentBody: plain } = await send();
    expect(rest).toEqual(plain);
  });

  it("is unchanged when Local AI is not requested", async () => {
    const { sentBody } = await send();
    expect(sentBody).not.toHaveProperty("ai_engine");
    expect(sentBody).not.toHaveProperty("ai_engine_requested_by");
    expect(Object.keys(sentBody).sort()).toEqual(
      [...Object.keys(validV9AuthorizePayload), "callback_url", "callback_secret"]
        .filter((key, index, all) => all.indexOf(key) === index)
        .sort(),
    );
  });
});

describe("tracking marker", () => {
  it("writes a staff-only note and an activity event", async () => {
    const createNote = vi.fn(async () => ({}));
    const logActivity = vi.fn(async () => undefined);
    await recordLocalAiRequest({ createNote, logActivity }, {
      submissionId: 7,
      authorId: 3,
      authorRole: "vrs_agent",
      requestedBy: "HJABARK",
      callId: "vrs_42",
    });
    expect(createNote).toHaveBeenCalledWith({
      submissionId: 7,
      authorId: 3,
      authorRole: "vrs_agent",
      visibility: "staff_only",
      body: "[VRS AI] Local AI requested by HJABARK for VRS AI call vrs_42.",
    });
    expect(logActivity).toHaveBeenCalledWith(3, LOCAL_AI_ACTIVITY_EVENT, { submissionId: 7, callId: "vrs_42" });
    expect(buildLocalAiNote("HJABARK", "vrs_42").startsWith(LOCAL_AI_NOTE_PREFIX)).toBe(true);
  });

  it("never throws when a write fails", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const logActivity = vi.fn(async () => undefined);
    await expect(recordLocalAiRequest({
      createNote: async () => { throw new Error("db down"); },
      logActivity,
    }, { submissionId: 1, authorId: 2, authorRole: "admin", requestedBy: "HJABARK", callId: "vrs_1" })).resolves.toBeUndefined();
    expect(logActivity).toHaveBeenCalled();
    errorSpy.mockRestore();
  });
});

describe("Stage 1 confirm dialog choice", () => {
  it("is offered only on Approve & Send to VRS AI, for allowed users", () => {
    expect(shouldOfferLocalAi({ action: "approve_submission", sendsToVrsAi: true, allowed: true })).toBe(true);
    expect(shouldOfferLocalAi({ action: "approve_submission", sendsToVrsAi: true, allowed: false })).toBe(false);
    expect(shouldOfferLocalAi({ action: "approve_submission", sendsToVrsAi: false, allowed: true })).toBe(false);
    for (const action of ["approve", "reject", "invalid", null, undefined]) {
      expect(shouldOfferLocalAi({ action, sendsToVrsAi: true, allowed: true })).toBe(false);
    }
  });

  it("adds useLocalAi only when offered and ticked", () => {
    expect(applyLocalAiChoice({ action: "approve_submission" }, { offered: true, checked: true })).toEqual({
      action: "approve_submission",
      useLocalAi: true,
    });
    expect(applyLocalAiChoice({ action: "approve_submission" }, { offered: true, checked: false })).toEqual({ action: "approve_submission" });
    expect(applyLocalAiChoice({ action: "approve_submission" }, { offered: false, checked: true })).toEqual({ action: "approve_submission" });
  });
});

describe("wiring", () => {
  const routes = fs.readFileSync("server/routes.ts", "utf8");
  const dashboard = fs.readFileSync("client/src/pages/agent-dashboard.tsx", "utf8");

  it("the process route accepts useLocalAi and resolves it against the session user's login ID", () => {
    expect(routes).toContain("useLocalAi: z.boolean().optional(),");
    expect(routes).toMatch(/const stageOneLoginId = action === "approve_submission" && \(useLocalAi === true \|\| sendToVrsAi === true\)\s+\? \(await storage\.getUser\(authReq\.user!\.id\)\)\?\.racId \?\? undefined/);
    expect(routes).toContain("? resolveLocalAiEngineFields({ requested: useLocalAi, loginId: stageOneLoginId })");
  });

  it("only the Stage 1 send gets extraFields, and only with resolved fields", () => {
    // The bridge send and the no-bridge send (sendStageOneWithoutBridge).
    expect(routes.match(/extraFields: \{ \.\.\.localAiFields \}/g)).toHaveLength(2);
    expect(routes).toContain("...(localAiFields ? { extraFields: { ...localAiFields } } : {}),");
    expect(routes).toMatch(/\/\/ change, best-effort, never blocks the approve\)\.\s+if \(localAiFields && localAiCallId\) \{\s+await recordLocalAiRequest\(/);
  });

  it("the access check is staff-only and uses the server list", () => {
    expect(routes).toContain('app.get("/api/vrs-ai/local-ai-access", authenticateToken, requireRole("vrs_agent", "admin"),');
    expect(routes).toContain("return res.json({ allowed: isLocalAiUser(user?.racId) });");
  });

  it("the dialog shows the checkbox only when offered and resets it on open", () => {
    expect(dashboard).toContain("{offerLocalAi && (");
    expect(dashboard).toContain('data-testid="checkbox-use-local-ai"');
    expect(dashboard).toMatch(/if \(confirmOpen\) \{\s+setUseLocalAi\(false\);/);
    expect(dashboard).toMatch(/applyStageOneVrsAiChoices\(body, \{[\s\S]*?offerLocalAi,\s+useLocalAi,\s+\}\);/);
  });
});
