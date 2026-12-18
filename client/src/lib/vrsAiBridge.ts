import { isVrsAiWarrantyType } from "@shared/warranty";

export interface VrsAiBridgeStatus {
  callId: string;
  contractVersion: "v5" | "v8" | "v9";
  state: string;
  providerCallId: string | null;
  dispatchError: string | null;
  failureReason: string | null;
  retryable: boolean | null;
  dispatchedAt: string | Date | null;
  // "app" when a technician filed the ticket directly in VRS Express (no
  // SASHA). Absent on older responses; treat that as SASHA.
  origin?: "sasha" | "app";
  reviewContext?: {
    service_order: string;
    reason_for_call: string;
    tech_id: string;
    tech_phone: string;
    tech_name: string;
    parts: Array<{
      part_id: string;
      part_description: string;
      sell_price: number;
      part_function: string;
    }>;
    customer_name: string;
    customer_address: string;
    service_address: string;
    brand: string;
    model_number: string;
    serial_number: string;
    appliance_type: string;
    // Omitted on app-origin tickets where the tech left the age blank.
    appliance_age?: number;
    labor_amount: number;
    tax_amount: number;
    part_price: number;
    appliance_location: string;
    failure_cause: string;
    tech_recommendation: string;
    repair_replace_rationale: string;
    appliance_grade?: string;
    appliance_color?: string;
    contract_number?: string;
    cta_no?: string;
    district_number?: string;
    purchase_year?: number | "TBD" | "N/A" | "";
    symptom?: string;
    partner_id?: string;
    // SASHA contract V11: the client company id (decides the partner) and the
    // plan id. A number or null is kept as SASHA sent it.
    b2b_client_id?: string | number | null;
    proc_id?: string | number | null;
    appliance_photos?: string[];
    comments?: Array<{
      tech_id: string;
      work_item: string;
      text: string;
      timestamp: string;
    }>;
  };
}

// callsEnabled: GET /api/config vrsAiCallsEnabled. Off, a bridge ticket is
// approved like any other (manual authorization).
// sendsWithoutBridge: a listed user's AHS / First American ticket with no
// bridge row that will be sent anyway (canSendToVrsAiWithoutBridge, ticked).
export function getVrsAiApprovalCopy(
  bridge: VrsAiBridgeStatus | null | undefined,
  callsEnabled: boolean,
  sendsWithoutBridge = false,
): {
  button: string;
  confirmTitle: string;
  confirmAction: string;
} {
  if ((bridge && callsEnabled) || sendsWithoutBridge) {
    return {
      button: "Approve & Send to VRS AI",
      confirmTitle: "Approve & Send to VRS AI",
      confirmAction: "Approve, Send & Notify",
    };
  }

  return {
    button: "Approve Submission",
    confirmTitle: "Approve Submission",
    confirmAction: "Approve Submission & Notify",
  };
}

// Stage 1 "Use Local AI (beta)" (server/vrs-local-ai.ts). Shown only on the
// "Approve & Send to VRS AI" confirm step, only to users the server allows
// (VRS_LOCAL_AI_USERS). Default off and reset each time; leaving it off sends
// exactly today's request.
export function shouldOfferLocalAi(options: {
  action: string | null | undefined;
  sendsToVrsAi: boolean;
  allowed: boolean;
}): boolean {
  return options.action === "approve_submission" && options.sendsToVrsAi && options.allowed;
}

// Adds useLocalAi: true to the /process body only when offered and ticked.
export function applyLocalAiChoice(
  body: Record<string, unknown>,
  options: { offered: boolean; checked: boolean },
): Record<string, unknown> {
  if (options.offered && options.checked) body.useLocalAi = true;
  return body;
}

// "Send to VRS AI" on an AHS / First American authorization ticket with no
// bridge row (server/vrs-stage-one-direct.ts): listed users only
// (VRS_LOCAL_AI_USERS), only while VRS AI calls are on.
export function canSendToVrsAiWithoutBridge(options: {
  callsEnabled: boolean;
  hasBridge: boolean;
  allowed: boolean;
  warrantyType: string | null | undefined;
  requestType: string | null | undefined;
}): boolean {
  return (
    options.callsEnabled &&
    !options.hasBridge &&
    options.allowed &&
    options.requestType === "authorization" &&
    isVrsAiWarrantyType(options.warrantyType)
  );
}

// Both Stage 1 choices for the /process body; nothing is added unless the
// choice was offered and ticked.
export function applyStageOneVrsAiChoices(
  body: Record<string, unknown>,
  options: {
    offerSendWithoutBridge: boolean;
    sendWithoutBridge: boolean;
    offerLocalAi: boolean;
    useLocalAi: boolean;
  },
): Record<string, unknown> {
  if (options.offerSendWithoutBridge && options.sendWithoutBridge) body.sendToVrsAi = true;
  return applyLocalAiChoice(body, { offered: options.offerLocalAi, checked: options.useLocalAi });
}
