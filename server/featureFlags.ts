// Feature flags for environment-gated functionality.
//
// 1099 Provider Portal: default ON in development, OFF in production. To enable
// the portal in production, set the `ENABLE_1099_PORTAL` env var to "true" in
// the production environment and republish. Set it to "false" to force it off
// anywhere (including dev).
export function is1099PortalEnabled(): boolean {
  const v = process.env.ENABLE_1099_PORTAL;
  if (v === "true") return true;
  if (v === "false") return false;
  return process.env.NODE_ENV !== "production";
}

// TechHub parts photos (read-only Snowflake lookup + CDN proxy). Default OFF
// everywhere — the feature depends on production Snowflake credentials and an
// external CDN (parts-images-pr-us-east-2 / d1kq8vno1fudyz.cloudfront.net) that
// are only present/reachable in the deployed environment.
//
// TEMPORARILY FORCE-DISABLED: the feature is hidden across the whole app while
// the photo-source / network-access question is being worked out. This hard
// `return false` overrides the env var so it stays off even if
// `ENABLE_TECHHUB_PHOTOS=true` is still set in production. To re-enable, restore
// the original body (`return process.env.ENABLE_TECHHUB_PHOTOS === "true";`) and
// republish with `ENABLE_TECHHUB_PHOTOS=true`.
export function isTechHubPhotosEnabled(): boolean {
  return false;
}

// SHSAI Bridge photo proxy (dev and production). This intentionally has no
// environment fallback: missing, whitespace, malformed, or false values all
// remain off. Source hosts are limited to the two Sasha hosts in
// vrs-bridge-photo-proxy.ts, and ticket access checks still apply.
export function isVrsBridgePhotoProxyEnabled(): boolean {
  return process.env.VRS_BRIDGE_PHOTO_PROXY_ENABLED === "true";
}

// Technician-submitted AHS authorization tickets → VRS AI bridge enrollment
// (server/vrs-app-enroll.ts). Default OFF everywhere; only the exact value
// "true" enables it. When on, each new queued AHS authorization ticket from
// the app gets a vrs_ai_calls row at creation, so it moves to the VRS AI
// Pilot view and Stage 1 approval sends it to VRS AI. Also shows the AHS
// details section (shared/ahs-details.ts) on the tech submit/resubmit forms;
// tickets without those details are never enrolled.
export function isVrsAiAppEnrollEnabled(): boolean {
  return process.env.VRS_AI_APP_ENROLL_ENABLED === "true" && isVrsAiCallsEnabled();
}

// VRS AI authorization calls (the ElevenLabs voice agent). Default OFF
// everywhere; only the exact value "true" enables it. Off since 2026-11-05
// (ElevenLabs API ended): Stage 1 "Approve Submission" never sends a ticket to
// VRS AI, so AHS / First American tickets (SASHA ones included) use the
// manual flow — the agent obtains the authorization code and enters it at
// Stage 2. Also turns off technician-ticket enrollment
// (isVrsAiAppEnrollEnabled): no AHS draft at submit and no Stage 1 AHS
// details editor. The tech form's own fields are unchanged.
// SASHA intake is unaffected. Set VRS_AI_CALLS_ENABLED=true to restore.
export function isVrsAiCallsEnabled(): boolean {
  return process.env.VRS_AI_CALLS_ENABLED === "true";
}

// AHS service-order prefill from Snowflake (server/ahs-prefill.ts). Default
// OFF everywhere; only the exact value "true" enables it. When on, the AHS
// draft (POST /api/submissions, Stage 1 refresh) gets the dispatch number,
// brand, model and serial (IH_SERVICEORDER_FULLDETAIL_TBL) and the parts on
// the order (NPSXTPN).
export function isAhsServiceOrderPrefillEnabled(): boolean {
  return process.env.AHS_SERVICE_ORDER_PREFILL_ENABLED === "true";
}

// AHS prefill from the HSSOM Order Lookup API
// (server/services/hssom-order-lookup.ts): customer name and address, plus
// the dispatch number and appliance fields Snowflake lacks. Default OFF
// everywhere; only the
// exact value "true" enables it. Also needs HSSOM_ORDER_LOOKUP_URL,
// HSSOM_AUTH_URL, HSSOM_CLIENT_CODE, HSSOM_CLIENT_SECRET and HSSOM_CLIENT_ID;
// without them every lookup returns "unavailable" and no request is made.
export function isAhsHssomCustomerPrefillEnabled(): boolean {
  return process.env.AHS_HSSOM_CUSTOMER_PREFILL_ENABLED === "true";
}

// Appliance grade, color and part function on the tech form for AHS and
// First American authorization tickets (shared/tech-appliance-details.ts).
export function isTechApplianceDetailsEnabled(): boolean {
  return process.env.TECH_APPLIANCE_DETAILS_ENABLED === "true";
}

// The built-in repair / replace calculator on Sears Protect tickets
// (shared/repair-replace.ts, server/repair-replace-api.ts) in place of the
// Streamlit iframe. Default OFF; only the exact value "true" enables it.
export function isRepairReplaceCalculatorEnabled(): boolean {
  return process.env.REPAIR_REPLACE_CALCULATOR_ENABLED === "true";
}

// Product category from the WOM (ServicePower) work order API through the
// HSSOM gateway, for the tech form's Appliance Type (server/services/wom-work-order.ts).
export function isWomProductLookupEnabled(): boolean {
  return process.env.WOM_PRODUCT_LOOKUP_ENABLED === "true";
}

// "Send to VRS AI for review" button on any ticket (server/vrs-ai-review.ts).
// Default OFF everywhere; only the exact value "true" enables it. Sends the
// ticket to VRS AI with hold_for_review so it waits in the VRS AI dashboard
// for an operator instead of dialing. Independent of VRS_AI_CALLS_ENABLED.
// Still needs the bridge settings (VRS_AI_BASE_URL, VRS_AI_API_KEY,
// VRS_AI_WEBHOOK_SECRET, callback URL; VRS_AI_PRODUCTION_ENABLED in prod).
// Turn on only after VRS AI honors hold_for_review: an older VRS AI ignores
// the field and dials straight away.
export function isVrsAiReviewButtonEnabled(): boolean {
  return process.env.VRS_AI_REVIEW_BUTTON_ENABLED === "true";
}

// Automatic "Send to VRS AI for review" (server/vrs-ai-auto-review.ts).
// Default OFF everywhere; only the exact value "true" enables it. Every new
// AHS / First American authorization ticket (technician, external API,
// resubmission, SASHA intake) is sent to VRS AI's POST /vrs/authorize with
// hold_for_review, so it waits in the VRS AI dashboard operator queue; the
// operator's approval there places the call. VRS AI's result then closes the
// Express ticket without an Express claim or Stage 1 approval (the human
// approval happened in VRS AI). Tickets stay in the Express queue meanwhile.
// Needs the bridge settings (VRS_AI_BASE_URL, VRS_AI_API_KEY,
// VRS_AI_WEBHOOK_SECRET, callback URL; VRS_AI_PRODUCTION_ENABLED in prod).
// Independent of VRS_AI_REVIEW_BUTTON_ENABLED (the manual button).
export function isVrsAiAutoReviewEnabled(): boolean {
  return process.env.VRS_AI_AUTO_REVIEW_ENABLED === "true";
}
