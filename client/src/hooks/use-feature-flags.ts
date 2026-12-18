import { useQuery } from "@tanstack/react-query";

interface AppConfig {
  portal1099Enabled: boolean;
  techHubPhotosEnabled: boolean;
  vrsBridgePhotoProxyEnabled: boolean;
  vrsAiAppEnrollEnabled?: boolean;
  vrsAiCallsEnabled?: boolean;
  vrsAiReviewButtonEnabled?: boolean;
  ahsServiceOrderPrefill?: boolean;
  ahsHssomCustomerPrefill?: boolean;
  techApplianceDetailsEnabled?: boolean;
  repairReplaceCalculatorEnabled?: boolean;
}

// Runtime feature flags sourced from GET /api/config. Defaults to disabled
// while loading so feature-flagged UI never flashes before confirmation.
export function useAppConfig() {
  return useQuery<AppConfig>({
    queryKey: ["/api/config"],
    staleTime: 5 * 60 * 1000,
  });
}

export function usePortal1099Enabled(): boolean {
  const { data } = useAppConfig();
  return data?.portal1099Enabled ?? false;
}

export function useVrsBridgePhotoProxyEnabled(): boolean {
  const { data } = useAppConfig();
  return data?.vrsBridgePhotoProxyEnabled ?? false;
}

// AHS details section on the tech submit/resubmit forms + VRS AI enrollment
// of those tickets (server VRS_AI_APP_ENROLL_ENABLED).
export function useVrsAiAppEnrollEnabled(): boolean {
  const { data } = useAppConfig();
  return data?.vrsAiAppEnrollEnabled ?? false;
}

// Stage 1 approval sends bridge tickets to VRS AI (server
// VRS_AI_CALLS_ENABLED). Off: the manual authorization flow for every ticket.
export function useVrsAiCallsEnabled(): boolean {
  const { data } = useAppConfig();
  return data?.vrsAiCallsEnabled ?? false;
}

// "Send to VRS AI for review" button on any ticket (server
// VRS_AI_REVIEW_BUTTON_ENABLED).
export function useVrsAiReviewButtonEnabled(): boolean {
  const { data } = useAppConfig();
  return data?.vrsAiReviewButtonEnabled ?? false;
}

// Built-in repair / replace calculator on Sears Protect tickets (server
// REPAIR_REPLACE_CALCULATOR_ENABLED); off keeps the Streamlit iframe.
export function useRepairReplaceCalculatorEnabled(): boolean {
  const { data } = useAppConfig();
  return data?.repairReplaceCalculatorEnabled ?? false;
}

// Every runtime flag, each false until /api/config confirms it.
export function useFeatureFlags() {
  const { data } = useAppConfig();
  return {
    portal1099Enabled: data?.portal1099Enabled ?? false,
    techHubPhotosEnabled: data?.techHubPhotosEnabled ?? false,
    vrsBridgePhotoProxyEnabled: data?.vrsBridgePhotoProxyEnabled ?? false,
    vrsAiAppEnrollEnabled: data?.vrsAiAppEnrollEnabled ?? false,
    vrsAiCallsEnabled: data?.vrsAiCallsEnabled ?? false,
    // AHS form reads brand/model/serial from GET /api/tech/ahs-prefill
    // (server AHS_SERVICE_ORDER_PREFILL_ENABLED).
    ahsServiceOrderPrefill: data?.ahsServiceOrderPrefill ?? false,
    // Customer name/address from the HSSOM Order Lookup, filled on the
    // server only (server AHS_HSSOM_CUSTOMER_PREFILL_ENABLED).
    ahsHssomCustomerPrefill: data?.ahsHssomCustomerPrefill ?? false,
    // Grade / color / part function on AHS and First American tech tickets
    // (server TECH_APPLIANCE_DETAILS_ENABLED).
    techApplianceDetailsEnabled: data?.techApplianceDetailsEnabled ?? false,
    repairReplaceCalculatorEnabled: data?.repairReplaceCalculatorEnabled ?? false,
  };
}

// Stage 1 "Use Local AI (beta)": true only when the server lists this user in
// VRS_LOCAL_AI_USERS (GET /api/vrs-ai/local-ai-access). False while loading,
// on error, and for everyone else. The server re-checks on approve.
export function useLocalAiAccess(enabled: boolean): boolean {
  const { data } = useQuery<{ allowed: boolean }>({
    queryKey: ["/api/vrs-ai/local-ai-access"],
    staleTime: 5 * 60 * 1000,
    enabled,
    retry: false,
  });
  return enabled && data?.allowed === true;
}
