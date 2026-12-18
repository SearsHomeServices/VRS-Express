## Open — Send to VRS AI for review (2026-12-10)
- [x] Button + `/api/submissions/:id/vrs-ai-review` behind `VRS_AI_REVIEW_BUTTON_ENABLED` (branch feat/send-to-vrs-ai-review, local only).
- [ ] Enable only after VRS AI deploys `hold_for_review` (ai-agent-vrs fix/vrs-review-1209); check a held call shows in the VRS AI dashboard queue.
- [ ] Merge into the Replit workspace (may hold newer Replit Agent commits than sears/feat/ahs-tech-form-few).
- [ ] Non-bridge tickets: VRS AI's result never comes back to Express (webhook 404s the unknown call id); decide if it should.

## Open — Local AI at Stage 1 (2026-12-18)
- [x] Optional "Use Local AI (beta)" checkbox, `VRS_LOCAL_AI_USERS`, server re-check, tracking note + activity event (branch feat/local-ai-stage1).
- [ ] Set `VRS_LOCAL_AI_USERS=HJABARK` in Replit Secrets after the merge; republish.
- [ ] Confirm VRS AI feat/local-ai-from-express is live before HJABARK uses it (an older VRS AI ignores `ai_engine`).
- [ ] Optional: a "Local AI" tag on the ticket card (today the staff note shows it).
- [x] "Send to VRS AI" for listed users on AHS/FA tickets with no bridge row (server/vrs-stage-one-direct.ts).
- [ ] Watch HJABARK's first no-bridge sends: VRS AI gets only what the ticket has (no saved AHS details), so check refusals and call quality.

## Open — Stage 1 editor reports (2026-11-12)
- [x] Technicians' failure-cause list (6) with mechanical-failure and infestation; FA "15 - 30 years".
- [ ] VRS AI (Enzo's OK): add `_FAILURE_CAUSE_MAP` wording for mechanical-failure and infestation (router.py:344) so the agent doesn't speak the raw code.
- [ ] Tell SASHA the two new failure_cause values exist if they want to send them.
- [x] Failure cause dropdown in the SASHA request editor.
- [ ] "Save twice" for appliance age: ask what the first click shows (nothing / toast but value resets / error / 0), which box, which bucket, which device. Not reproduced in tests.
- [x] FA age: "1 - 2 years" (no 0), 0 shows the placeholder, dispatch refuses a request without an age (2026-11-12).
- [ ] Stage 1 details editor (app tickets) has no "age required" hint yet; the dispatch error tells the agent. Add one if agents trip on it.
- [ ] Optional: dropdowns for appliance grade (entry/mid/top/N/A) and repair or replace in the SASHA editor; same contract-enum problem as failure cause.
- [ ] 1099 contractor intake (`POST /vrs/authorize/contractor`, `VRS_SASHA_1099_API_KEY`) parked uncommitted in worktree agent-a1a406f75243e575c; open items: contractor techs in `technicians`, photo host allowlist, their webhook host.
- [ ] VRS AI side (Enzo's OK needed): stale `blocked_no_age` rows never cleared (jobs 778/781); dashboard→agent write proxy key mismatch blocks "H-approved".

## Open — FA code / NLA follow-ups (2026-11-06)
- [ ] NLA "MORE INFO NEEDED" SMS (`server/sms.ts` ~724) still sends a resubmit link; resubmit now blocks NLA. Decide whether agents should stop sending it.
- [ ] Non-critical tests tech-appliance-details-form / -submit / -agent: ~26 failures already at 11bceef locally; check on Replit.

## Open — SASHA call asks (2026-11-06)
- [ ] Per-part `quantity` (optional integer, V11-style additive key); agree whether `sell_price` is unit or line total. VRS Express must accept the key first (V5/V8 parts schemas, app-origin shape, client type, review panel, editor), and VRS AI too.
- [ ] Appliance age as a required technician field in SASHA (FA buckets or whole years) as a new key, keeping SIS `appliance_age`; send "N/A" or omit instead of `0` when unknown.
- [ ] Ask the VRS AI session whether its FA flow maps `appliance_age` to FA's buckets itself and treats 0 as unknown.

## Open — VRS AI calls off (2026-11-05)
- [x] Switch `VRS_AI_CALLS_ENABLED` (default off): Stage 1 manual for every ticket, no "Send to VRS AI" button, no tech-ticket enrollment (no AHS draft, no Stage 1 AHS editor; tech form unchanged).
- [ ] Ask Enzo whether SASHA should keep sending requests (`sashaVRSAgentByGlobal`). Today intake still accepts them and they become manual tickets, but SASHA's status polling stays `pending_review` because nothing updates the vrs_ai_calls row.
- [ ] Bridge tickets already dispatched (queued / in progress at VRS AI) when ElevenLabs stopped: check for any stuck in Stage 1 in PROD and approve or reject them manually.
- [x] V11 pass-through applied (2026-11-06): ids accepted and forwarded to VRS AI. The rest of the stash (routing/refusal on the ids) is not applied; drop or revisit.
- [x] Strict partner resolution (2026-11-06): no AHS default; b2b_client_id decides when present.
- [ ] Before turning `VRS_AI_CALLS_ENABLED` back on: approve or reject by hand any Stage 1 bridge ticket stored with partner_id "N/A" (DEV had one on 2026-11-06), or dispatch refuses it.
- [ ] Confirm SASHA's exact First American `partner_id` text (thirdPartyName); without V11 ids only AHS / American Home Shield / FA / First American / FIRST_AMERICAN / First American Home Buyers are accepted.
- [ ] Optional (VRS AI side, Enzo's call): revoke VRS AI's unused `VRS_API_KEY_SASHA`.
- [ ] SASHA turns on `VRS_CONTRACT_V11_IDS_ENABLED` only after this is published.

## Open — SASHA partner ids (2026-11-04)
- [x] Missing / `N/A` partner_id is rejected at intake (2026-11-06, strict partner resolution).
- [ ] Sears Protect / Assurant from SASHA are rejected (422). If they should land in VRS Express for the calculator (no call), that is the deferred Sears-from-SASHA work.

## Open — repair / replace calculator, Sears Protect (2026-10-28)

- [x] Port the calculator (legacy + Forward Repair Cost) and its service-order prefill; built-in panel in the Calculator tab behind `REPAIR_REPLACE_CALCULATOR_ENABLED` (DEV on).
- [ ] Run `npx tsx scripts/diagnostics/ahs-prefill-check.mts DDDD-SSSSSSSS` on a Sears Protect order in Replit: section 7 must show the order, TechHub (NPSXTFS) and parts statements answering without a Snowflake role.
- [ ] Decide whether Forward Repair Cost (policy `illustrative-v1`, not approved) stays visible to agents, and who approves real thresholds.
- [ ] Turn `REPAIR_REPLACE_CALCULATOR_ENABLED` on in production only after agents compare it with the Streamlit calculator on real tickets.
- [ ] Sources still missing (same as the Python handoff): replacement cost (beyond the legacy reference prices), visit history / unresolved / failed attempts (WOM work order), 12-month repeat history, backorder days, contract spend (HSSOM).
- [x] Sears Protect tech form asks grade, color, location, part function and appliance age; the calculator uses the age and grade (2026-10-28).
- [x] Calculator: WOM visits/labor/trip, 12-month history, NPSXTPN labor lines, CC_LAB_NET trip fallback, servicer type; admins get Service Order History (2026-10-28).
- [ ] Run the diagnostic in Replit after Sharyl's OrderLookup grant (2026-10-29): section 8 must show `token: ok`, an `HSSOMOrderLookupService` grant, Order Lookup `found`, and whether the body has any calculator keys (jobCode/labor/trip/visit); WOM work-orders grant still to request from HSSOM for VRS.
- [ ] Run the diagnostic on 7108-14335276 in Replit: sections 7 (history statement, part types) and 9 (WOM: is a token configured, does the HSSOM token reach the work-orders gateway, which key holds the labor price).
- [ ] WOM in DEV needs `WOM_WORK_ORDER_URL`, `WOM_TENANT_ID` and a PROD token (`WOM_BEARER_TOKEN`, or PROD HSSOM credentials) in Replit Secrets; DEV's HSSOM credentials are QA.
- [ ] Still no source: replacement cost beyond the reference prices, backorder days, contract spend, repair hours.
- [ ] Find out why 8035-14326835 filled only appliance and age: read the `[repair-replace] SO=... techhub_rows= part_rows=` log line and run the diagnostic's section 7 in Replit.
- [ ] Confirm what `AP_PCHS_DATE` / `SL_DT` hold on a Sears PA (Assurant) order: 8035-14326835 gave 0.36 years, likely the agreement's date, not the appliance's.
- [ ] Local `node_modules` lacks `jsdom` (in package.json/lock): run `npm install` so the jsdom UI test files start.

## Open — Stage 1 AHS editor (2026-10-23)

- [x] Stage 1 editor shows the ticket's appliance type (2026-10-26).
- [ ] DEV prefill flags are on: confirm on a real AHS order that Snowflake
      returns `found` (brand + parts) and what HSSOM QA returns. The server log
      line `[ahs-prefill] submit ... snowflake=<status> hssom=<status>` says.
- [x] CTA_NO / PSV_ITM_MDL_NO / PSV_MDS_SRL_NO confirmed present with values on a live AHS order (2026-10-26); kept as Snowflake-first.
- [x] Appliance Location on the tech form (2026-10-26).
- [ ] Production HSSOM Order Lookup access for VRS Express (prod client
      code/secret for hssom-api-gateway.shs-core.com): fills dispatch,
      customer, model, serial, purchase date. To request from HSSOM.
- [ ] Pull one live WOM work order and check whether labor (`LabourJobCodes`)
      and tax (`TaxRates`) exist at authorization time before using them.

- [x] Editor, refresh and save in the agent's Stage 1 card (`feat/ahs-mgr-review`).
- [ ] Server: add `"parts"` to `AHS_PREFILL_FIELDS`, or `ahsDetailsDraftSchema`
      (and `parseStoredAhsDetailsDraft`) rejects a draft that names it.
- [ ] Server: on save, keep server-only `purchaseYear` from the stored draft
      (the client never sends it) and compute `prefilledFields` itself.
- [ ] Server: enrollment from the PATCH must accept a claimed (`pending`)
      ticket; `isAppVrsAiEnrollEligible` only accepts `queued`.
- [ ] Decide whether a changed appliance kind in the editor also updates the
      ticket's division (`applianceType`).
- [ ] Once the tech-form removal merges, delete the now-unused tech-side parts
      of `ahs-details-fields.tsx` (`AhsDetailsCard`, prefill helpers).

## Open — technician AHS → VRS AI enrollment (2026-10-08)

- [ ] `TECH_APPLIANCE_DETAILS_ENABLED` is on in DEV only. Turn it on in
      production deliberately when the tech form change is approved.
- [ ] Tech appliance details reach the AHS draft only while
      `VRS_AI_APP_ENROLL_ENABLED` is on; otherwise they are only stored and
      shown. Revisit if production enables the fields before enrollment.

- [x] Move AHS details to the VRS manager at Stage 1: server draft at submit,
      PATCH save + enroll, refresh (2026-10-23, branch `feat/ahs-mgr-server`).
- [ ] Before enabling the prefill flag, confirm NPSXTPN parts on a real AHS order:
      which status codes to exclude (only X/V today), whether labor lines
      (`SVC_PRT_TYP_CD = 'L'`) should be skipped, and that PRT_SEL_PRC_AM is the
      price AHS expects.

- [x] Enroll new queued AHS authorization tickets from the app or external API
      in the VRS AI bridge, behind `VRS_AI_APP_ENROLL_ENABLED` (default off).
- [x] Replace the placeholder payload with real fields entered by the tech
      (2026-10-16, `shared/ahs-details.ts`).
- [ ] Before enabling: confirm VRS AI is fine with quantity carried in
      `part_description` (price multiplied out), failure reasons in `comments`,
      `tech_recommendation` from the tech (2026-10-22) and `purchase_year`
      derived from age or "".
- [ ] Confirm the division mapping with VRS ops: Trash Compactor → Dishwasher,
      Free Standing Ice Maker → Refrigeration, Garbage Disposal → All Other.
- [ ] Before enabling: confirm VRS AI does not also post app-origin results
      straight to SASHA (its pinned `VRS_SASHA_CALLBACK_URL`). SASHA has no
      record of these calls.
- [ ] Enable in DEV (`VRS_AI_APP_ENROLL_ENABLED=true` in `[userenv.development]`),
      submit a test AHS ticket, check the `[vrs-app-enroll]` log and the Pilot
      view, then approve Stage 1 and confirm the VRS AI 202.
- [x] Prefill dispatch number/brand/model/serial from Snowflake
      `IH_SERVICEORDER_FULLDETAIL_TBL` (2026-10-22, flag
      `AHS_SERVICE_ORDER_PREFILL_ENABLED`, default off). Form trimmed to the
      few fields VRS AI needs from the tech.
- [ ] BEFORE enabling the prefill flag, run as the VRS Express Snowflake user
      (SVC_SCA_AUTO / SCIENTIST): `SELECT COLUMN_NAME, DATA_TYPE FROM
      PRD_DB2.INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA='HS_PERM_TBLS' AND
      TABLE_NAME='IH_SERVICEORDER_FULLDETAIL_TBL' AND COLUMN_NAME IN
      ('CTA_NO','PSV_ITM_MDL_NO','PSV_MDS_SRL_NO','MDL_NO','SRL_NO','SVC_UN_NO');`
      If the names differ, edit `AHS_PREFILL_UNVERIFIED_COLUMNS` only. Compare
      the part of CTA_NO before "/" with a real AHS dispatch number. Check for
      duplicate (SVC_UN_NO, SO_NO) rows, since the query uses LIMIT 1 with no
      ORDER BY. Time it on the prod warehouse (deadline is 5s).
- [x] Customer name and address from the HSSOM Order Lookup (2026-10-22,
      flag `AHS_HSSOM_CUSTOMER_PREFILL_ENABLED`, default off).
- [ ] HSSOM QA credentials for client code `VRS` were provided on 2026-10-22.
      Run a token claims check (allowed services in `auth.components[].uris`) to
      confirm the token includes `/v1/api/HSSOMOrderLookupService/**`. Put
      `HSSOM_CLIENT_CODE`, `HSSOM_CLIENT_SECRET` and `HSSOM_CLIENT_ID` in Replit
      Secrets only, never in `.replit`.
- [ ] Tell HSSOM that both spec docs embed live credentials (a D&G Basic
      credential in the auth screenshot, and a long-lived WBOT bearer token in
      the Send Message doc's embedded Postman collection). Ask them to rotate both.
- [ ] BEFORE enabling the HSSOM prefill, ask HSSOM (HSSOM-QUESTIONS@SEARSHC.COM):
      grant the VRS Express client OrderLookup method access (or reuse the
      Send Message client from the HSSOM handoff); provide the gateway Order
      Lookup base URL (working host `hssom-api-gateway.shs-core.com`) and auth
      URL; confirm the registered `clientId` header value (ai-agent-mcp sends
      WBOT); confirm the no-data response (404 vs ResponseCode "02"); provide
      a safe test order. Then verify `thirdParty.contractNumber` against a real
      AHS dispatch number and check the name casing.
- [ ] Assigned-tech check on /api/tech/ahs-prefill: no SO→tech mapping in the
      repo (LST_ATP_TECH_ID_NO meaning unverified).
- [ ] ProcID/warranty lookup (`snowflake.ts` ~:326) still filters on SO_NO
      only, and SO numbers repeat across units. Add the SVC_UN_NO filter.
- [ ] A Stage 1 dispatch failure (VRS AI down) returns 502 and blocks approval
      with no manual fallback (`vrs-stage-one-bridge.ts`). Fix before prod enable.
- [ ] Reviewer panel shows only on claimed tickets; the Pilot closed review
      does not show the AHS details section yet.
- [ ] Ask VRS AI to read `part_function` (dropped at context.py:100-105) and
      `appliance_color`, or stop collecting them.
- [ ] 1099 providers and the external v1 API have no AHS details, so their AHS
      tickets are not enrolled.

## Open — weekly executive summary (2026-09-11)

- [ ] BLOCKING BEFORE FIRST SEND: confirm `notifications@shs.com` is a verified
      Sender Identity (or that shs.com is an authenticated domain) on the
      SendGrid account behind `SENDGRID_API_KEY`. If it is not, SendGrid returns
      403 and nothing is delivered. `POST /api/admin/reports/exec-summary/run`
      with `{"dryRun": false}` surfaces the exact cause.
- [ ] Align the email's content with what Meghna Saraf actually asked for. The
      current section set (governing thought, 3 KPIs, MECE stage table, top
      rejection reasons, top districts, turnaround) was chosen from what VRS
      Express measures, NOT from her request — her message could not be located
      in Teams via search or the Graph connector on 2026-09-11.
- [ ] No admin UI yet for the exec summary. List / preview / run / recipients
      are API-only. Add a card to the admin dashboard next to the existing
      weekly-report controls.
- [ ] `msUntilNextWednesday4pmET` duplicates the DST-safe scheduler math in
      `weekly-tech-report.ts` (`msUntilNextWednesday5pmET`). Deliberately not
      refactored — the 5 PM report is live and unrelated to this change. Extract
      a shared `msUntilNextWeeklyEt(dow, hour)` when one of them next changes.
- [x] Agent notes after an AI close — implemented 2026-09-11 (server RBAC +
      `submission-notes-thread.tsx` on the agent dashboard).

# Tasks

## In Progress
- [ ] **DB-level verification of the call-result close route** (2026-09-08) — `POST /api/integrations/vrs-ai/v1/call-result` is unit-tested (21/21) and typechecks/bundles, but the DB-backed `loadTicketCandidates` / `closeTicket` wiring has never executed against a real database. Next step: on DEV, set the day's RGC code, take a ticket to `pending` with an assigned agent for an 8-digit SO, then POST the payload with the `VRS_SASHA_API_KEY` header and confirm the ticket goes `completed` with `auth_code` set and one technician SMS.
- [ ] **Decide whether the call-result route should also accept non-approved states** (2026-09-08) — it currently accepts `state: "approved"` only and 400s on `denied` / `partial` / `failed` / `requires_info`, since "close the ticket" has no obvious meaning for those. If VRS AI will post them here, decide per-state behavior rather than letting them fall into the approve path.
- [ ] **Tyler action required**: run `npm run db:push` against the production-bound `DATABASE_URL` to apply `intake_forms` + `agent_external_credentials` tables before deploying the calculator + intake form release. Until then, the new claim-gate will surface "Failed to claim" for vrs_agent role users (admins bypass and continue to work). **NOTE**: the Stage 3 reordering follow-up (2026-04-26) needs NO additional db:push — it reuses existing columns only.
- [ ] **Tyler action required**: review `COMMITS.md` and run the suggested commits 1–12 in sequence on the feature branch (commits 9–12 are the Stage 3 reordering).
- [ ] **Follow-up — incomplete branches in field map**: `docs/intake_form_field_map.md` has the SPHW / SHW / SRW / ISP branches flagged INCOMPLETE pending another verbatim walk. The fieldset will render only the fields we DO know for those branches; missing required fields will be added in a follow-up PR.
- [ ] **Follow-up — Smartsheet success-page detection**: the new modal attestation checkbox is honor-system because Smartsheet's hosted form is cross-origin. If Todd Pennington enables Smartsheet's redirect-URL feature (already on the Phase 2 deferred list), we can replace the checkbox with a real success signal.

## Blocked
- Phase 2 calculator auto-login — pending decision between (a) get calc owner to add `?token=` param, (b) build VRS-distributed Chrome extension, (c) fork the Replit. Needs an external conversation first.
- Phase 2 Smartsheet redirect-URL completion — needs Todd Pennington to flip a setting in form properties.
- Phase 3 direct Smartsheet API row-write — original proposal path; needs API token from Todd Pennington.

## Done
- [x] **VRS AI call-result ticket close route** (2026-09-08) — new `POST /api/integrations/vrs-ai/v1/call-result` accepts the approval payload with `partId` / `partDescription` / `techId` and closes the corresponding ticket via the existing approve path. New `server/vrs-ai-call-result.ts` + `tests/vrs-ai-call-result.test.ts` (21 tests), one new bounded storage query, wiring in `routes.ts`. Signed `/webhook` partner route untouched. ADR-016.
- [x] **Added `scripts/seed-test-ticket-from-prod.mjs`** (2026-05-20) — One-shot seeder that copies a real prod SO into dev as a queued ticket so SHSAI returns real customer history during testing.
- [x] **SHSAI Service Order History restored on new Sears-hosted host** (2026-05-20) — Telluride UAT 403 hide from 2026-05-09 (`307f514`) reverted now that prod SHSAI is live. Base URL swapped to `shsai-routing-assist.prod.nextgen.shs.com`; tab + auto-fetch + refresh button + banner all restored in `agent-dashboard.tsx`. End-to-end probe verified the new host accepts the same request shape and streams SSE responses identically. ADR-015 captures the migration rationale.
- [x] **Round 4 — completed-SO submission block + prior media comparison** (2026-05-06) — fixed `hasActiveSubmissionForServiceOrder` so completed (approved) tickets no longer block fresh submissions on the same SO#; added "Media on Previous Submission" card to agent dashboard so agents can compare prior photos/video/voice against the resubmission.
- [x] **Round 3 — prior submission's issue description on resubmissions** (2026-05-06) — Tyler clarified Hamed's complaint was specifically about the original issue description not being visible when reviewing a resubmission. Extended priorRejection memo + added "Description on Previous Submission" panel inline under the current description.
- [x] **Round 2 audit catches** (2026-05-06) — tech-resubmit page now shows categorical reasons + technicianMessage (not just stage1RejectionReason); admin export "Today" preset ET-anchored; CSV/XLSX export filename uses ET date.
- [x] **Hamed pilot feedback fixes** (2026-05-06) — RGC daily-code lookup now keys on ET (`getEtDateString` in `shared/business-hours.ts`) instead of UTC, so agents working past 8 PM EDT no longer hit "No RGC code has been set for today." Six call sites swapped (5 in `server/routes.ts`, 1 in `client/src/pages/admin-dashboard.tsx`). Agent's Stage 1 + NLA review cards now show an inline "Previous Rejection" panel (rejection reasons + Message-Sent-to-Technician + reviewer + timestamp) for resubmissions, sourced from existing `/api/submissions/:id/history` data via a new `priorRejection` `useMemo`. No schema, no API, no db:push needed. ADR-013 + ADR-014 capture rationale.
- [x] **Executed Calculator + Intake Form plan** (2026-04-26) — all 7 tasks (T0–T6) plus T7 docs. D1=a, D2=a, D3=b, D4=GO. See `CHANGELOG.md [Unreleased] → Added — Calculator + Smartsheet Intake Form (2026-04-26)` and `COMMITS.md` for the per-task commit messages and file lists.
- [x] Drafted Calculator + Intake Form plan (2026-04-25). Verified Smartsheet pre-fill + iframe behavior live via Playwright. Plan covers Phase 1 (this PR), Phase 2 (deferred auto-login + redirect URL), Phase 3 (proposal's API path).
- [x] Task 2 — pilot-feedback-fixes (implemented 2026-04-23)
- [x] Task 3 — pilot-feedback-fixes (implemented 2026-04-23)
- [x] Task 4 — pilot-feedback-fixes (implemented 2026-04-23)
- [x] Pre-submit review dialog (Kenneth Hokanson field feedback) — implemented 2026-04-23
- [x] Task 1 (per-file upload failure UI + retry) — implemented in `client/src/pages/tech-submit.tsx` (2026-04-23)
- [x] Show rejection reason on tech history list cards — previously only a red badge, no reason text; tech had to drill into each ticket to see why it was rejected (2026-04-16)
- [x] Fix resubmit form silent failure for AHS / First American rejected tickets — schema only allowed `sears_protect`, so Zod silently blocked submit on the day AHS was enabled (2026-04-16)
- [x] Fix iPhone photo upload HEIC MIME type filtering (2026-04-16)
- [x] Add client-side upload diagnostics logging (2026-04-16)
- [x] Fix real-time notifications for agents in "working" status (2026-04-16)
- [x] Fix real-time notifications for admins/super_admins (2026-04-16)
- [x] Add notification subscriptions to admin dashboard (2026-04-16)
- [x] Enable AHS and First American warranty submissions (2026-04-16)
- [x] Split NLA parts entry into NLA and Available Parts sections (2026-04-16)
- [ ] Run updated diagnostic in Replit; confirm Order Lookup JSON key paths for ORDER_DETAILS (tripCharge, jobCodes chargeAmount, monetaryDetails, attempts, merchandise.history), then wire them into the calculator prefill (source "hssom") ahead of/alongside WOM.
- [ ] Verify the SOM calculator values on a real ticket (diagnostic section 8 "calculator from SOM"): is attemptCount inclusive of today's visit; are SP-covered job codes $0 (then labor needs a cost source); part status codes match NPSXTPN (X/V/R inactive, I/F received).
- [ ] Ask HSSOM to remove HSSOMUpdateService / HSSOMUpdateOrderService grants from VRS (read-only use).
- [x] Diagnostic on 7995-14335804: SOM `costPrice` is per unit (x quantity); localCost is the unit sell price
- [x] Prefill the legacy calculator's Sell price from SOM `price`
- [ ] Confirm on 8228-14169759 which job code gave labor $129 (Labor badge tooltip) and that 9xxxx are never repair labor
- [ ] Check an AHS order in the diagnostic: serviceContractId=yes now, and the dispatch number matches the Snowflake one
- [x] FA partner_id confirmed with the VRS AI agent-service: `FIRST_AMERICAN` (FA is live on the phone path there)
- [ ] Run one FA ticket end to end in DEV (submit, Stage 1 save, Approve & Send, staging VRS AI call, result back)
- [x] SASHA-origin FA calls accepted (vrsAiWarrantyFromPartnerId)
- [ ] On a real FA order, run the diagnostic: does the service contract ID (CTA_NO / SOM thirdPartyInfo.contractNumber) have FA's own 622xxxxxx-N format? If not, find where FA's number lives before go-live
- [ ] Confirm SASHA's exact partner_id for First American (accepting FA / First American / FIRST_AMERICAN for now)
- [ ] Sears Protect (SPHW / SP / PA) from SASHA: accept, never dispatch, send the agent's decision back to SASHA (needs SASHA's partner ids and result format)
- [ ] Ask Enzo: dispatch enrichment fills a missing tech phone/name and attaches photos on SASHA requests. Keep, or stop it under the 'trust SASHA as sent' rule?
- [ ] Run tests/vrs-ai-bridge-ui.test.ts where jsdom is installed (could not install locally; npm registry unreachable)
- [x] Auto-send AHS/FA authorization tickets to VRS AI held for review (VRS_AI_AUTO_REVIEW_ENABLED, off)
- [x] call-result accepts `state: "denied"` for tickets VRS AI held for review
- [ ] DEV run with VRS_AI_AUTO_REVIEW_ENABLED=true: tech AHS ticket -> VRS AI dashboard -> operator approve -> call-result closes the queued Express ticket
- [ ] call-result does not update the bridge row state (stays `reviewing`, an active state): a later SASHA intake for the same order would read as a duplicate. Mark the row terminal on a direct close
- [ ] Ask VRS AI: does an operator's part change in the dashboard reach call-result `partId`? A part not on the Express ticket fails PART_MISMATCH (kept for safety)
