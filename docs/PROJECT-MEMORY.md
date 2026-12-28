## 2026-12-28 Authenticated Admin cash-report repair

- Real owner Admin sign-in exposed a report error: section-loader invokes qgLoadAdminCash(undefined), overriding the date-aware initial load and sending an empty RPC body. Existing Production admin_cash_report requires p_from/p_to, so PostgREST reports the no-parameter function missing. No backend migration is needed.
- Default the actual cash loader to the selected day or Bangkok today; fence responses by request version, current active Admin, route and connected host. Added isolated execution tests for absent/selected/explicit dates, empty data, late responses and account changes. The default-date regression explains the observed live failure; do not replace the existing report or financial model.
- Additional authenticated reads: Promote queue empty; applicant face, ID front/back, licence, insurance and vehicle images all loaded. Same-state work-bundle OFF save completed; Production readback remains bundle=false and express=true. No funds or order states changed by these browser checks.

## 2026-12-28 Admin order classification, readback and verified QA exclusion

- Continued from main c57ded94 with Production only. Reproduced wrong Ride/Express history filters: stored orders use order_type=service and fulfillment_vertical=ride/express; previous UI queried impossible order_type values. Fixed operational history to use the authoritative vertical. The main order center now includes POS, filters Delivery/POS/Express/Ride on the server with keyset paging, labels each category and separates Rider fees from merchant GP. Order detail now renders existing RPC item rows and discards results after an Admin account switch.
- Ride pricing UI explicitly describes the existing whole-trip long-distance rule and whole-baht rounding; Express describes excess-distance-only and two-decimal rounding. No price, formula, service flag, order or financial balance changed. Successful Ride/Express policy saves and public-license reviews clear read caches before reload. Account rejection now requires and persists a reason with actor/time in existing metadata/audit; account mutation rechecks the acting Admin after the asynchronous account read.
- Production readback: Express remains enabled/configured, 25 baht/2 km/+5, long threshold 10/rate 5, Rider fee 10%. Private public-license queue has zero submissions; authenticated direct table SELECT is denied. All discovered public Admin/review RPCs deny anonymous EXECUTE. Evidence bucket is private; its SELECT policy limits to owner or active Admin. Existing user suspension cascade forces Rider offline/unavailable. All current POS rows have zero GP. Dispatch cron is active every 5 seconds. These checks do not certify all authenticated role/dispatch/financial journeys.
- Confirmed only account 49999fb4-7bda-49fc-a0b1-c53e8bd0b2d4 as QA using test_account=true on both users and rider_profiles (not its display name). Under owner section 4 authorization, locked both records, checked no active jobs, recorded original rows and authorization in existing audit_logs, then used existing users.status suspension/cascade. Readback: user/profile suspended, online/available false, one historical order preserved, rideAccessAuthorized=true preserved; one maintenance audit event with null user_id (no impersonated Admin). No order status was changed.
- Account named “ไรเดอร์ทดสอบ” has no test_account evidence and remains active/online with its existing owner-authorized Ride access. Do not quarantine based on its name. All three registered Riders have active user and profile rows; there is no pending Rider account to approve. Shop pending counts include incomplete drafts, needs_changes and archived records; do not fabricate applications or migrate accounts.
- Focused actual DOM tests passed for changed order paging/filtering, item rendering, account-switch fencing, Ride/Express saves and cache invalidation, plus affected Admin section/interface/realtime/login tests. These are isolated tests. After secure owner sign-in, live Admin session restoration passed on reload. Deployed order center shows 26 actual historical rows; POS filter returns 8 zero-GP bills, Ride history returns 6 jobs, and order detail renders existing items. Credit balances/entries, unified empty approval queue, three Rider statuses, vehicle/expiry queues, Dispatch (zero active offers; 100 historical results), system queue health, banners and support conversation all loaded through actual Admin authentication. Six applicant images (face/front and back ID/licence/insurance/vehicle) completed with positive naturalWidth; no images were copied or published. Public-license queue loaded successfully but is empty; no document was approved. Saver same-state OFF save was invoked through the live UI without opening another service; verify flag remains false. No real funds grant, announcement or device action was performed. Pages run 52215408107 SUCCESS for 9b50b463; live HTML/operations/passenger JS bytes matched the changed files. Local WebKit boot test could not start because the browser executable is absent; actual Chrome checks are separately recorded, not a substituted WebKit pass. Existing APK/AAB remain valid; no rebuild required.

## 2026-12-28 Restored missing public-driving-licence document workflow

- Applied Production migration 20261228021418_restore_public_license_review_plumbing after checking the existing status function digest and missing objects. Restored private submission storage, Rider submit/status plumbing, Admin queue and review RPCs from the existing source with scoped compatibility corrections.
- Extended the existing document-expiry CHECKs for public_driver_license, preserving all other keys/vehicle constraints. Private submission table has RLS and no direct anon/authenticated access. Evidence must exist in the existing private qg-evidence bucket under the authenticated Rider's own path.
- Session and active-role guards protect submit/read/review; reviews lock Rider/submission rows and audit the result. Only pending evidence can be approved. No unavailable requeue function is called and no accepted order is altered.
- Existing owner-authorized Ride eligibility is preserved (owner function digest bd56194f817bab2a7fbcd87e83c8e612 unchanged). Document validity is separate; reviewing evidence does not grant or revoke owner authorization.
- Verification: three public RPCs exist, anon execute denied, direct authenticated table SELECT denied, RLS enabled, all three unauthenticated calls rejected. Zero submissions/expiry rows before and after. No actual Rider review performed, no fake evidence or orders created. Authenticated positive document upload/review has not been exercised.
- Server-only change uses existing Admin callers; no APK rebuild required. Signed release assets remain available; Play upload and actual device journeys remain unverified/blocked as previously recorded.

## 2026-12-28 Restored Admin work-bundle availability save

- Owner requests Admin opening/closing of work bundles. Existing live Admin HTML already has qg-feature-bundle/qg-save-saver and qgSaveSaverAvailability, but Production lacked public.queuego_admin_set_saver_enabled(boolean), so its save RPC could not work.
- Applied migration 20261228020335_restore_admin_saver_availability_rpc: restored ONLY the existing scoped RPC from 20261015004228, adding current live-session verification and locking the active Admin row. Did not rerun the historical default-OFF seed or change any current feature flag, order, payout or cash state.
- RPC preserves the existing rule table and audit trail, serializes toggles, handles same-state saves without duplicate rules, removes conflicting future schedules only when Admin explicitly saves, and requires active Admin plus explicit boolean. Anon execute denied; authenticated may call but server verifies Admin.
- Readback confirms the RPC exists and feature.route_bundle remains false. An unauthorized call was rejected with no rule count or flag change. Public live Admin HTML was checked and already calls this RPC. No new APK or UI rebuild is necessary. Authenticated positive toggle through the UI was not performed; do not claim real dispatch acceptance from this scoped fix.

## 2026-12-28 Admin-adjustable Express and passenger distance pricing

- Owner wants Admin-adjustable distance breakpoint/rate for BOTH Express and passenger Ride; do not assert a legal tariff without confirming the applicable law. Preserve current live prices until an Admin explicitly saves new values.
- Ride already has the two long-distance fields in admin/passenger-ride.js and guarded queuego_admin_configure_ride. Its current Production config is enabled=true, base25/included2/per_km5/min25/threshold5/long-rate10/platform15. The existing Ride whole-trip long-distance calculation is unchanged.
- Applied narrow Production migration 20261228015625_express_admin_distance_tiers atomically. Source guard digests were checked first; the initial transaction with a DO test syntax error rolled back and the corrected transaction succeeded. Captured original function definitions for rollback before rollout. No order, payment, balance or existing pricing rows changed.
- Express config now exposes long_distance_threshold_km and long_distance_per_km, with default breakpoint10 and long-rate equal to existing per_km (currently5), preserving prior prices. The actual quote RPC adds the long rate only for distance above the breakpoint. New queuego_admin_configure_express uses the same live-session/active-Admin authorization, seven numeric bounds, credit prerequisite, append-only rules and audit mechanism as Ride; anon execute denied. Existing quote/order amounts are not recalculated.
- Readback: Express enabled=true/configured=true,25/2km,+5/km,threshold10,long-rate5,Rider fee10. The prior owner-directed Express enable remains active. Tested the actual deployed fare expression read from pg_get_functiondef, with a local config value (not persisted) of long-rate10:2km25,9.99km64.95,10km65,10.01km65.10,12km85; legacy-rate5 gives12km75. Unauthorized configuration attempt created no rule rows. These are server formula/auth checks, not authenticated real-order acceptance.
- Admin UI adds a second Express settings panel next to the existing Ride panel, with independent service/pricing save RPCs, owner/session checks and error handling. Admin index script version is bumped. JavaScript syntax passed. Pages run 52206010902 build/deploy SUCCESS for f57ad19c8f6645bd1aedfbb1f7e327175f54cbd3; fetched live Admin JS matches source and live HTML references the new 20261228-distance-tiers script URL. Admin authenticated save through the UI was not exercised; server authorization denial and deployed formula checks passed. Do not rebuild existing APK/AAB or repeat unchanged suites for these server-driven settings. Android uses authoritative server quotes, so this change does not require rebuilding the six already delivered binaries.

## 2026-12-27 Signed Production file delivery COMPLETE; Play upload still blocked

- Actual compiled Main source: 8291e6e9967d791fa504b2dc57813877bf35565a. Build 52099221344 completed assembleRelease and bundleRelease for all three apps and the 16 KB APK gate, retaining raw six artifact 17971833400. Its final verifier failed only because Android build-tools prints "V2 Signer:" instead of "Signer #1"; logs show the correct existing certificate. Corrected the parser against observed output. Do not rebuild these files to recheck that parser.
- Verification/repackaging run 52100296014 SUCCESS: reused the existing six binaries without compilation, verified APK/AAB signatures against the existing certificate, Production DEX and absence of retired Testing, non-debuggable package/version metadata, bundletool validation and 16 KB AAB alignment, and identical Rider offline APK/asset-pack payloads. All apps versionName 1.0.0, versionCode 20261227. Device acceptance and Play history remain unverified.
- Public delivery run 52101172472 SUCCESS. Release https://github.com/chatchairins-source/QueuGo/releases/tag/production-files-8291e6e9967d is published (draft=false, prerelease=true), with APK 3, AAB 3, combined six-file ZIP and BUILD-STATUS.json; all assets uploaded. ZIP bytes 1954900327, SHA256 c2052e96fba3c891fd5d7acb2e0ed397d38eeca91840c4bfccd7224658822dc7. Direct ZIP: https://github.com/chatchairins-source/QueuGo/releases/download/production-files-8291e6e9967d/QueueGo-Production-Release-All-Apps.zip
- Publication tag points to the publication Main head eadfcf2926de6797fb3cc5f8bf65e518dd465943; compiled source 8291e6e9967d791fa504b2dc57813877bf35565a and verification source 2ee1a67b8c8a5d3c746a5ed4001652ed5e767862 remain explicit in metadata/notes. Historical-tag publication run 52100751779 failed HTTP403; current-head tag succeeded without adding workflow-write access.
- Play Console: the only available signed-in Google account still opens developer signup, including after account selection. No Play upload, developer account creation/payment, physical acceptance or service go-live occurred. No Production database/schema/config change or Testing migration was performed in this release work. Express activation remains outside these artifact proofs; do not claim runtime readiness from the files.
- Owner superseded physical-device/ADB evidence as a precondition for artifact creation; preserve that instruction. Deliver these public files without asking for screenshots or repeating passed app suites. Resume only Play access/upload or specific new fixes; retain all existing passed backup/GP/account/credit evidence.

## 2026-12-27 Owner-directed signed artifact build before device acceptance

- Owner explicitly supersedes physical-device evidence as a prerequisite to APK/AAB creation; actual testing follows Play installation. Added a manually dispatched Production signed-files workflow and a dedicated build-input validator. Existing full public-launch certification remains unchanged; no device acceptance, Play version history or upload is claimed by this artifact-only path. Production signing is pinned to the existing verified certificate from readiness run 51885033298. No new signing key or backend.
- Artifact workflow compiles main Release APKs first, then Release AABs, verifies signatures/non-debuggable package metadata/Production DEX/16 KB APK packaging and preserves all six files plus the requested ZIP. Nationwide offline DATA may be reused from successful producer 52074362890 only with unchanged asset inputs and verified artifact/part/whole-file hashes; provenance retains the original source rather than claiming current-source runtime acceptance. No old application code is copied. Python compile, workflow parse and shell syntax passed locally; actual hosted build is pending at this entry.
- Browser GitHub session is authenticated. Play Console currently redirects the signed-in account to developer signup, so uploading and reading existing Play version history are blocked. Version 1.0.0/code 20261227 are build candidates; Play compatibility remains unverified. No Production data/schema/config or Testing migration changed.

## 2026-12-27 Release test recovery and historical filename rollback

- Main source 239fbadb8672aa3c21c2cd3fd2b655c451a63402 before this memory-only entry. The 16 new Express migrations remain aligned byte-for-byte with actual Production versions, no additional Production migration/order/financial mutation. A wider historical 62-file digest-based rename (commit 2b0a904aefab354adc6be8c9162e700187996356) broke a source test's explicit migration path; it was reversed in 239fbadb8672aa3c21c2cd3fd2b655c451a63402, preserving those historical source paths and SQL bytes. Do not infer historical parity is fixed. Previous ledger/source comparison remains 416/303 with 248 Production-only, 135 source-only and 92 shared digest mismatches after rollback.
- RC 52069708153 failed a stale readiness test expecting the old Backup Restore step label. Corrected in ddc629464251d5dd92625f38fffab16acab34798; focused readiness 68 checks passed. RC 52070212715 then failed a second stale attestation test. Corrected tests/native-release-certification.cjs and tests/private-backup-attestation.cjs in 8142d2455387e2823cace4b8b6bbfe4f65f450e8; focused certification 72 checks and private repository fixture 21 checks passed. RC 52070783107 found the historical rename path failure, prompting rollback. Current automatic CI on 239fbadb8672aa3c21c2cd3fd2b655c451a63402: RC 52070891574 and Native Pilot 52070891614 in progress/queued at this entry; chat retention 52070891577 and Rider claim isolated 52070891593 succeeded, others still running. Inspect actual results, repair only failed affected checks; do not repeat prior passes merely for SHA.
- Owner has real Android devices/testers but no computer/ADB. The current canonical physical evidence capture requires ADB physical device metadata and authenticated role actions; no such evidence exists. Do not invent it, substitute screenshots/emulator, or remove the gate. Signed Production APK/AAB/ZIP are absent. Express remains disabled pending real Production role journeys, finance and 600-second observation. No build or migration runs in background aside from the named CI runs at the time of this entry.
- Next: inspect CI failures; arrange supported ADB workstation or other trustworthy physical evidence capture with owner, reconcile historical migration source without breaking references, collect actual device and authorized Production journey evidence, certify Play version maxima/signing fingerprint, then produce the signed APKs and AABs together from one Main source. Previously closed restore/retention, Rider transfer, GP and credit proofs remain closed.

## 2026-12-27 Express source parity and release gate handoff

- Main source ddc629464251d5dd92625f38fffab16acab34798 (before this memory-only commit). Production pkypiqhlrmzocysgeqew Express forward migrations remain installed as recorded below, configuration enabled=false; no Express orders or synthetic Production data. Source-only commit d398685fe0ec908e3b66ae455426c7fbeb0b21c0 renamed the 16 new Express migration files to their actual append-only Production ledger versions 20261227044858 through 20261227063314, preserving SQL bytes; timeout helper source removes its trailing newline to match the SQL Editor ledger statement. No migration was rerun and no old ledger entry was edited.
- The targeted Customer/Rider Express Web checks passed 34/25/16 on fd250af3ac8350e244d839eb83371aa91da5bba0. Its RC run 52069708153 failed only at stale release-readiness assertion expecting the former restore step title; the attested restore gate itself is unchanged. Updated the assertion to the actual attested step name in ddc629464251d5dd92625f38fffab16acab34798; focused readiness test passed 68 checks. Latest exact-source RC run 52070212715 was in progress and Native Pilot run 52070212695 queued at handoff. The older Native Pilot run 52069708165 was cancelled by subsequent source pushes. Check these runs before repeating anything.
- Read-only Production SQL digest comparison against current Main source found ledger=416, source=303, shared digest mismatches=92, Production-only versions=248, source-only versions=135. This is long-standing historical drift beyond the 16 new aligned Express files. Do not rewrite, fake, or delete Production history to satisfy certification; reconcile source and ledger with review. Release certification remains blocked by this parity gate and missing real physical Android three-role, two-device voice/background and authenticated Express financial/600-second journey evidence. Signed Production APK/AAB/ZIP have not been created. Production Express stays disabled. No build, migration, or autonomous task is running as a consequence of this handoff; the two CI runs above may still be running and must be checked.
- Next: inspect only latest failing CI if any; obtain secure access to real Android role sessions and the required private physical evidence bundle; perform real authorized Production checkout/dispatch/claim/photo/cash/timeout journeys without SQL status manipulation; reconcile historical migration history carefully; certify signer/Play version maxima; build all three signed release APKs and AABs from one Main commit. Preserve the previously closed backup/restore, Rider account/docs/approval, GP/POS and credit evidence.

## 2026-12-27 Production Express forward composition — current handoff

- Main source through 4bfd0182ba137cd274b7d3c50fe4ff722b21076b. Production pkypiqhlrmzocysgeqew has the narrow Express forward migrations applied, not the historical all-in-one Express migration: shape 20261227044858/044937; zero merchant GP 045306; idempotent request 045406; action/photo 045520; action receipt 045543; cash custody 045626; write guard 050846; Rider preference 050935; dispatcher 051139; claim 051224; cash timeout guard 051358; private timeout helper 053000; existing dispatcher hook 063112; selected-offer RLS 063148; guarded fulfillment vertical 063314. The original 5-second cron remains active, with 60 successes in the observed five-minute window after the hook; helper denies authenticated EXECUTE. The helper was installed through the authenticated Production SQL Editor with an atomic append-only ledger entry matching Main source because migration connector confirmations repeatedly expired; no backup/restore repeat, fake order or financial data mutation.
- Verified catalog request, action, photo, timeout, selected-offer policy, GP zero branch and validated shape/null constraints. Pricing readback 25 THB first 2 km, +5/km, Rider fee 10%; feature flag remains disabled. Production has zero Express orders. This is schema/catalog and cron evidence, not a real authenticated Customer/Rider completion or 600-second cancellation proof. Do not enable Express before those journeys and financial guards pass. The superseded malformed timeout composite source was deleted from Main; only the split helper/hook sources apply.
- The SQL Editor tab showed success for the helper transaction and ledger version 20261227053000; the hook then applied with the migration connector. Source-only Express completion cash order correction and isolated test below are not Production journey evidence. No signed APK/AAB/ZIP or running build exists. Release certification still requires exact-HEAD Native Pilot, private physical Android role/voice/background evidence, Play version maxima and signing fingerprint. Preserve passed backup, GP, account, timeout and credit evidence; do not fabricate device evidence or substitute Debug.
- Customer/Rider Express pending request/photo retry storage is being changed from localStorage to per-tab sessionStorage in the next exact-head source commit, with focused affected Web tests. Next after that: actual authorized role/device journeys on Production, financial ownership and 600s checks with real account data, migration/source reconciliation, then release certification and signed APK/AAB from same Main source. No permission or secret should be requested in chat.

## 2026-12-27 Production Express shape hardening — latest handoff

- Owner clarified: use the existing Production database for work; no isolated mock database as acceptance evidence. Production pkypiqhlrmzocysgeqew received forward migrations queuego_express_shape_guard version 20261227044858 (Main source commit 11b16595cea0ec6f4adc017995eaa5189123aa30) and queuego_express_shape_not_null version 20261227044937 (Main source commit 60c485cfd33417fb807f8d4517f49668100ee265). Both applied successfully. Readback confirms both constraints VALID, one active-customer Express unique index, and original fulfillment vertical constraint still excludes Express. No Express order, payment, credit, or feature flag was changed; no synthetic order was inserted.
- The second guard closes PostgreSQL CHECK UNKNOWN/NULL escape in the first constraint. These are preparatory real Production protections, not an activated request/dispatch flow. Actual current catalog still lacks queuego_request_express, qg_private.express_order_action, and qg_private.claim_rider_order; dispatcher digest remains 0c3b585bbf0a1dba41b6eb6dbf84bfe3 and cash order guard digest 363564db06a048ac302486fe5059790b. Complete narrow composition against current Production before changing the vertical allowlist or enabling Express. Do not use the old full Express migration.
- Historical isolated test noted below is source regression only and must not be presented as Production acceptance. Signed Production APK/AAB/ZIP and real role/device evidence remain absent. No build or deployment is running in background.

## 2026-12-27 Express completion source correction — handoff

- Corrected the dormant Express Phase 1 action source so it completes the parent order and delivery before marking cash paid. The deployed cash payment guard requires a completed parent order for Rider capture. All writes remain in one PostgreSQL transaction, so capture failure rolls the order and delivery updates back. Focused `node tests/express.cjs` passed 31 checks after installing locked npm dependencies, including a negative cash-capture control. Test commit f9a8f47dff816ae9aac17c6688e8df0545d5105f. This test uses the old isolated fixture and does not prove composition with the current Production cash guards.
- This is a source correction only. Do not deploy the historical Express migration as a whole: Production has newer dispatcher, claim, timeout and credit functions. Express remains disabled; no Production schema, orders, balances or payments were changed. The forward migration and real role/device acceptance remain open. No signed APK, AAB or ZIP was created and no build is running in the background.
- Source base at start: b72dc174d873bffeb2c2ce0a69e028a342c0df5c; Express source correction on Main: b75812364a4ac4a6558c28533a43891a9640a50b. Next: compare exact current Production function bodies and compose a narrow forward migration with actual cash order/delivery guards, quote/request/photo/shape, dispatch/claim/action and 600-second cancellation; test the changed composition before enabling Express. Reconcile private migration/source parity and actual Android voice/background/three-role evidence before certified Production signing. Reuse the closed backup, GP, account, timeout and credit evidence below.

## 2026-12-27 Express fee rollout verified — latest handoff

- Main implementation commit c75c759125e24c955d4e3047c6054d262bac4376. Applied queuego_express_rider_credit_fee through migration API; actual version20261227033915 maps to source20261227033706_queuego_express_rider_credit_fee.sql. Production ledger SHA2564d79415312661725dc0f28832fd7a3876f597f6e7a87a4ff8ade1405215d9aa0 exactly matches Main source.
- Readback credit_order_event MD56aada24f6501534c7a9175fdc1f07845, one enabled existing credit trigger, same SECURITY DEFINER public/pg_temp path, no anon/authenticated/service_role direct EXECUTE. Missing numeric express_platform_fee column now exists. Shared Ride/Express hold/capture branch and10%/net-payout guard are present. Express remains disabled; no real balance or historical ledger entry was seeded/edited. The focused real SQL test passed; do not repeat it unchanged.
- Cash timeout rollout20261226155246 is deployed and catalog/scheduler verified, superseding older NOT DEPLOYED handoffs. Do not repeat backup/restore/retention, GP, Rider account/documents/approval, passed deadline or credit tests. No APK/AAB/ZIP has been produced and no build/test/migration is running in the background.
- Next open Express work: bounded forward request/action/photo/shape/shared dispatcher integration, preserving selected-offer/idempotency/order locks and the deployed600s cleanup. Production rider_claim_order remains MD5b487a093bfeebf0bac165e87cb080f02; action_once remains fe4481256c420ada0ee5c76f23d4dba2; cash order guard now363564db06a048ac302486fe5059790b. Preserve current dispatcher0c3b585bbf0a1dba41b6eb6dbf84bfe3 (includes actual private cash cleanup), not the old entire Express dispatcher.
- Before using the old Express action source, correct its completion sequence: it currently marks payment paid BEFORE the parent order is completed, conflicting with the actual cash-payment guard. Express authoritative transitions also need a narrow validated cash-order guard composition; do not bypass financial ownership/proof/shape checks. Current timeout candidate is food-only and its cash guard restricts shopping; Express cancellation must be integrated explicitly. Existing GP trigger excludes Ride only and may assign Express gp_rate10 despite subtotal0; preserve Delivery/POS behavior while ensuring explicit Express zero merchant GP.
- Real Android/role-session/voice/background evidence and private migration/source reconciliation still block signed delivery. User asked what remains next; no new credentials or repeat permission requested.

## 2026-12-27 Cash timeout deployed; Express credit fee forward fix

- CLOSED deployment blocker: installed the exact tested main cash-timeout source as version20261226155246, name queuego_rider_600s_cash_timeout. The migration connector repeatedly lost its runtime without applying anything; authenticated Production SQL Editor completed the same source plus atomic append-only ledger bookkeeping. Existing history was not edited. Ledger has exactly one original SQL statement, SHA2566d6b92f3d788a0d042ebef35e3b477c13a6f6149723631b8fa11ae09e74f72fa, matching Git source byte-for-byte.
- Readback: stock catalog ready=true; all six new private helpers/guards deny anon/authenticated/service_role direct EXECUTE. Dispatcher MD5 now0c3b585bbf0a1dba41b6eb6dbf84bfe3; stripping only the new private cleanup call reconstructs the exact former dispatcher MD51c43901aae55e1b74711665af97f8c2a. Clock guard MD5ce709c28802e8b2d7d61f73bb9160225. Existing postgres queuego-rider-dispatch-5s remains the only schedule; six latest executions succeeded after rollout. No fake Production orders/manual financial-state edits or new scheduler. Reuse the passed isolated PostgreSQL17.6 tests; authenticated Customer/Android journey remains unproven.
- Found an additional Express fee blocker: existing credit_order_event handles Ride only, so an Express price alone cannot collect the owner's Rider10% fee. Prepare20261227033706_queuego_express_rider_credit_fee.sql against exact Production event MD52097fe6975457a015cb58518862db1ba. It adds the missing nullable fee column and extends the SAME existing private hold/capture/release ledger, validates10% fare/net payout, preserves immutable entries and all old branches. It does not enable Express or seed balances. The focused actual SQL test passes reserve/capture exactly once, cancellation release, invalid fee/net rejection, insufficient-credit rollback and private ACL. Rollout of this fee migration is pending at this entry.
- Worktree /workspace/scratch/f302c20c5adc/QueuGo-current is a clean-source checkout from current Main c3cd0a4; original dirty worktree preserved. Environment and browser have returned. Supabase Production UI is available with current authorized session. No APK/AAB/ZIP was created, no full suite or backup/GP/Rider approval repeated.

## 2026-12-26 Executor went offline during cash rollout — latest handoff

- Implemented source commit: d382152022310ffd721d5f6928369882b7c5a994 on main. All nine changed source/test/memory files are committed. No PR or report-only CI was created; commit uses [skip ci]. Reuse the focused passed tests below; documentation-only commits do not require rerunning them.
- CONFIRMED DEPLOYED: Express owner pricing migration20261226154622 and Rider600s offer/assignment fence migration20261226155122. Express config readback is25/2km,+5/km,fee10%,configured=true,enabled=false. Offer/assignment private invoker ACLs and enabled triggers were read back; original dispatcher MD5 remains1c43901aae55e1b74711665af97f8c2a. No fake Production orders/payment/status manipulation.
- NOT DEPLOYED: source supabase/migrations/20261226155246_queuego_rider_600s_cash_timeout.sql. Two apply calls lost their execution runtime while awaiting the connector. Subsequent independent read-only checks find no matching migration, no timeout function, no stock helper, no active rollout, and unchanged dispatcher/assignment bodies. Bounded Postgres error logs contain no ERROR/FATAL for the rollout window. Do not infer a SQL error or success, repeat a blind apply, or claim cash timeout complete.
- Focused PostgreSQL17.6 tests PASSED on the final committed composition: fixed600s closure, actual cash guards/cascade, Grocery/generic stock return and corruption rollback, immutable search clock, captured-payment race, duplicate-ledger immediate-FK race, and concurrent cancellation workers (one audit/Customer notification). Actual original dispatcher invokes cleanup in the isolated database. Temporary PostgreSQL was stopped by the verified cleanup trap. These are isolated tests, not authenticated Production/Android evidence.
- Execution environment6b0ea8bddc748191bcf76560b7b39f07 is OFFLINE. Browser tools were removed. GitHub/Supabase read connectors still work. No migration, APK build, CI or other task is running in the background at this handoff. No signed APK/AAB/ZIP has been produced.
- Resume: recover a working migration/execution route, recheck only whether the pending cash migration finished, then apply the exact tested Main source once and verify catalog/old dispatcher scheduler health. Do not rerun passing backup/restore/retention/GP/Rider approval or unchanged focused tests. Continue Express request/shared dispatcher/credit-fee integration and missing real Android/role-session/voice/background evidence, migration/source parity, then signed Production APKs from one Main source and AAB. Preserve all existing safety/signing gates; no new schedule/service/paid capacity.

## 2026-12-26 Owner pricing and real 600-second dispatch closure — current work

- Production Express pricing deployed as migration20261226154622 (source20261226154452_queuego_express_owner_pricing.sql):25 THB first2km, then5 THB/km, Rider fee10%, minimum25. Existing rule validator is patched only against exact reviewed source; old rules/history and RLS/ACL remain. Readback configured=true, enabled=false. No Express feature activation or synthetic order. Isolated real SQL pricing/negative/history/ACL checks pass.
- Production stale-offer/late-assignment fence deployed as migration20261226155122 (source20261226154928_queuego_rider_600s_offer_fence.sql). Fixed600-second search clock,30-second offer TTL bounded by the order deadline, invalid clocks rejected, assignment rechecks wall time under order lock. Actual dispatcher body remains unchanged at that stage. Private invoker functions have no client/service-role EXECUTE. Focused PGlite tests reproduce the former55-hour stale offer using captured actual dispatcher, then prove rejection and long-transaction expiry behavior.
- New cash-timeout forward migration20261226155246 is prepared and tested, not yet deployed at this entry. It preserves all3 actual cash guards and existing dependent-cancellation/inventory owners, rechecks and locks bills, restores stock atomically, retains cash markers/history/audit, notifies only Customer, and rejects captured/ambiguous cash. It adds cleanup to the EXISTING5-second dispatcher schedule rather than creating another job. Searching clocks become immutable once set.
- Focused actual PostgreSQL17.6 runtime PASSED, including concurrent payment capture, immediate-FK duplicate-ledger insertion and two simultaneous cancellation workers (one audit/notification), ordinary cash closure, tracked Grocery/generic inventory return, corrupt-stock rollback, private ACL and replay. PGlite passed the preceding isolated composition too. This is isolated PostgreSQL evidence, not a real Production Customer/Rider journey or Android acceptance. No Production order/payment/status was manually modified to simulate a test.
- Exact Production preflight confirms all9 stock owner function/trigger digests match reviewed source; all3 cash guards and existing cash cascade match recorded baseline. Current sole dispatch job is queuego-rider-dispatch-5s, postgres, every5seconds; no timeout job exists. Next: apply only the validated forward cash migration, read back its catalog and existing cron health without invoking a fake financial flow. Express request/dispatch/fee capture and actual Android/role-session evidence remain open. Backup/GP/Rider approval remain CLOSED.

## 2026-12-26 Focused Release backup attestation passed — handoff

- Main source: 5e9b39b0c2dd43a2de0ce208a1f6e56d82d86e1a. Focused live attestation 51969110260 / job160679668004 SUCCESS. It reads existing backup metadata and verifies the retained manifest/object inventory and unchanged tested source; no export/restore or app suite was repeated. Earlier focused failures51968395446/51968757600 are resolved by the forward fixes.
- Release certification and packaging support the existing private Production Storage backup and distinguish actual restore51944732664 from retention51964534863. Packaging no longer repeats full npm/debug JVM suites already required from the attested Native Pilot. Six isolated attestor tests and changed workflow syntax checks pass. No security/signing/physical/migration gate was disabled.
- Production GP correction20261226151427 remains complete; do not reapply or retest it. Rider transfer/documents/approval, restore and retention are closed. Do not restart those tasks.
- No Signed Production APK/AAB exists from this work. Release still lacks the required actual Android/two-device voice/background/client-session evidence and resolved private migration/source parity. Current tools do not provide an authenticated Android device or the real three-role device sessions; do not replace them with SQL impersonation, synthetic Production orders or fabricated certification.
- Express is not ready for activation: the actual central dispatcher and rider action have no Express branch, private claim_rider_order is absent, and missing Express action/photo/write guard/shape/fee dependencies were recorded above. A bounded forward migration must preserve current dispatch/race/timeout protections; do not apply the old entire Express migration over them. Never enable or claim successful live checkout/dispatch without the required authorized role flow.
- Next: obtain the missing real Android/role-session acceptance through supported secure access; complete private migration reconciliation and scoped Express/dispatch rollout, retaining current passed evidence. Then run certified signed APK packaging for all three roles from one main source, followed by AAB. No task or build is running in the background at this handoff.

## 2026-12-26 Read passed restore evidence from run/job metadata

- Second focused attestation 51968757600 reached prior_restore_identity and failed. Existing backup/restore receipts remain closed; no new export, restore or application test occurred.
- Remove the unnecessary job-log download dependency. Discover a real completed prior main restore from workflow/run/job metadata, require every actual restore/checksum step to have passed, then independently compare the tested restore/connection source and shell commands. Bind that same run into certification metadata; never claim the retained new snapshot was restored. Fixed-stage diagnostics remain in place.
- Six focused attestation tests pass with metadata discovery and fail-closed missing/failed proof and source drift. Hosted validation remains pending.

## 2026-12-26 Hosted backup attestation follow-up

- Focused hosted attestation 51968395446 failed; no backup/restore was repeated. Service logs confirm the private bucket and root listing returned HTTP200, but no manifest was read. Keep certification blocked until the focused attestor succeeds.
- Normalize raw Storage REST list prefixes without trailing separators and add fixed-stage/numeric-HTTP diagnostics, with no raw response/error content. The focused fixture now rejects a trailing separator, and all six attestation tests pass. Hosted confirmation remains pending.

## 2026-12-26 Release backup attestation supports existing private Storage

- Release certification/build still required a private GitHub backup repository, although the existing private Production Storage backup already passed retention. Add private-Storage attestation when no private backup repository is configured; retain the legacy private-repository path.
- The attestor verifies trusted main workflow/run/job identities, passed retention/checksum steps, the actual prior restore run, byte-identical restore scripts/shell bodies, and the pinned retention implementation. It verifies the bucket remains private, parses the manifest safely, and checks every retained object/size. It records separate restore and retention run IDs and never invents repository/artifact IDs or claims the new snapshot was restored.
- Both certification metadata and packaging bind the same private Storage receipt and re-attest it before use. Existing signing, physical/device, migration, authorization and Play gates remain intact. The packaging workflow reuses its already-required exact-source successful Native Pilot for full app regression/JVM results instead of repeating npm test and debug unit suites.
- Six isolated attestation tests pass, including missing/truncated objects, unsafe manifest data, public bucket, failed prior restore, source drift and the actual ZIP writer size contract. Changed YAML/shell/embedded Python checks pass. Hosted validation is limited to the new attestor; no backup, restore, full app suite or financial test is rerun.
- Current Express blocker is broader than one missing endpoint: Production lacks queuego_request_express, private express_order_action, Express completion/photo guard, shape constraint, and orders.express_platform_fee. The quote table/live-session/credit guard exist. Do not apply the old whole Express migration over newer shared dispatch functions; preserve current central dispatch and review a bounded forward rollout. Rates remain owner-defined 25/2km +5/km, Rider platform fee10%.
- Signed Production APK/AAB remain unproduced. Physical Android/voice/background proof and migration parity remain required; do not certify from local doubles or these pipeline checks. Rider account/documents/approval are closed.

## 2026-12-26 Verified private retention and deployed the existing Delivery GP correction

- Private retention run 51964534863 succeeded on Main 28b598f6. It verified unchanged restore source and reused the successful database/Storage checks from 51944732664. New encrypted export was split into bounded private ZIP parts; every part and the reassembled archive checksum passed readback. The new snapshot was not restored again. No paid capacity or public backup exposure.
- Applied the existing Main migration supabase/migrations/20261212042000_queuego_delivery_gross_subtotal_gp.sql to Production through the migration API after retention succeeded. Actual recorded version is 20261226151427, name queuego_delivery_gross_subtotal_gp; do not reapply the historical source version or edit the existing ledger. Source SHA256 6ae10c5f69df9458271798babb99cc23ec81cb9c457905a062c53dda3440c828.
- Direct catalog readback matches the exact intended function body (MD5 ca11416848df6b9e55856ab5b7ef789c), one canonical trigger, SECURITY DEFINER with fixed public/pg_temp search_path, no anon/authenticated direct EXECUTE, service_role EXECUTE retained. New QueueGo Delivery GP uses gross subtotal * 10/100; POS DINE_IN/TAKEAWAY remains zero. No existing order/payment status or financial rows were manually changed; no fake order was created.
- Reused existing unchanged source/isolated GP regression evidence. Live role/device acceptance, unresolved migration parity, Express request/dispatch rollout and Signed Production APK/AAB remain open. Do not label the platform launch-ready from these changes.

## 2026-12-26 Passed restore; repair only private backup retention size

- Actual run 51944732664 passed atomic database restore, migration manifest, application/ACL/RLS verification, exact inventory, and Storage restoration/readback (138 objects, 7 buckets). These restore checks are closed for that tested source; do not repeat them unchanged.
- Only private retention failed. The bounded Supabase log window identifies EntityTooLarge/413 for the 239422433-byte upload. Existing bucket remains private, permits ZIP, and has no bucket-specific size override. Do not change the project plan/global limits or purchase storage.
- Store the complete encrypted ZIP as bounded 5 MiB chunks, each inside a valid ZIP accepted by the existing bucket. Upload without overwrite, read back every part, compare all bytes and the reassembled archive SHA256, then commit a ZIP manifest last. No columns, rows, files or encrypted bytes are discarded; raw backup contents remain encrypted and private.
- Add optional evidence reuse for retention repair. It verifies prior actual database/Storage/checksum step success, repository/run identity, byte-identical restoration scripts and unchanged restore shell bodies before skipping those tests. A new snapshot is still exported/encrypted/retained, but the receipt explicitly distinguishes its export from the previous restored snapshot; never claim the new snapshot was restored.
- Focused multipart reconstruction/corruption tests and prior-evidence rejection/source-drift tests pass. Actual multipart retention is pending. No Production application schema/data mutation, new backend, costs, Rider approval repeat, full suite or Signed APK certification.

## 2026-12-26 Normalize isolated destination defaults and expose safe verifier diagnostics

- Corrected-photo verifier drill 51943251055 restored its database transaction and migration manifest but failed the verifier again. The exact same verifier passes in read-only Production, so the destination difference remains unresolved; do not claim a successful full backup or infer a data-loss fix.
- Official current Supabase restore guidance requires resetting destination default client grants before restoring source grants. Add that reset for the disposable local postgres/supabase_admin creators only, inside the existing atomic restore. This preserves source ACLs rather than inheriting broader local defaults; never run this file against Production.
- Add fixed-label verification diagnostics to the existing local-only private restore wrapper. It reports only whitelisted check names and suppresses raw database errors, context and rows. Unknown errors remain generic and fatal. Preserve every verifier/inventory/Storage check.
- Isolated actual SQL reproduces excess anonymous EXECUTE from destination defaults, then proves the reset preserves source authenticated-only grants for both creators. Four private-diagnostic tests pass, including remote/non-atomic rejection and private-output redaction. Actual hosted restoration still requires the corrected run; no Production write.

## 2026-12-26 Correct the obsolete PIN requirement in restore acceptance

- Actual CLI 3.8.0 drill 51941689425 completed its atomic database restore and exact migration-manifest comparison, then failed the separate restore verifier. Production read-only catalog confirms the verifier required retired qg_complete_with_proof, absent after the photo-only cleanup migration; both current photo-backed completion endpoints exist with authenticated EXECUTE and no anonymous EXECUTE.
- Require qg_complete_with_photo and qg_complete_market_with_photo with their exact four-argument signatures and ACLs. Preserve all table/RLS/UGC/trigger/orphan checks, encrypted archive, exact inventory and Storage checksum requirements. No Production schema/data change or dropped data.
- Executed the actual verifier SQL in isolated PGlite with current photo-only schema, missing endpoint/permission/RLS negative controls, and read-only Production source-catalog preflight. All pass. Full encrypted restore/Storage retention remains unproven until the corrected workflow succeeds; do not label the earlier partial restore as PASS.

## 2026-12-26 Native call audio and stale incoming response correction

- Owner closes Rider transfer/documents/approval: do not repeat those actions. Reuse passed evidence; run only affected, failed or missing checks. Existing Production remains the sole distributed backend. No new costs or fabricated Production data.
- Android shared call controller had no incoming ringtone or outgoing ringback. Add lifecycle-owned platform audio, respect silent/vibrate mode for incoming calls, avoid restarting on identical polling states, and stop/release on connecting, terminal states and controller close.
- Answer now changes state before its asynchronous RPC, preventing duplicate Answer taps. Compare-and-set incoming poll results against their original state and reject account/session changes so an old response cannot restore the incoming screen after Answer/Hang up. Decline updates the local controls immediately before its asynchronous request.
- Compiled the actual two Kotlin production files using the project's Kotlin 2.4.10 compiler and coroutines 1.10.2 against isolated Android/audio/transport doubles. Executable coverage checks incoming deduplication, ringback repeat/cleanup, silent mode, close, duplicate Answer and late poll completion after Answer/Hang up. This is deterministic JVM behavior evidence, not actual Android audio, FCM, provider or physical-device acceptance. Reproduction: `QG_KOTLIN_TEST_CLASSPATH=<installed compiler/runtime JAR classpath> python3 tests/native-voice-controller-runtime.py`.
- Relevant existing voice UI/background contracts pass. No full suite or new hosted workflow was requested for this change. Signed Production APK/AAB and actual background/two-device call acceptance remain open; no release binaries or launch readiness are claimed.

## 2026-12-26 Align the isolated restore stack after resolving its role permissions

- Actual backup run 51940421901 passed the local supabase_admin superuser preflight and restored roles/schema, then failed stage=data SQLSTATE=42703 (undefined column). The earlier stage=roles 42501 is resolved; no full restore is claimed.
- Keep the existing pinned 2.120.0 export and all archived data intact. Update only the disposable local Supabase lifecycle commands to pinned 3.8.0, the version advertised by the actual CLI run, so its Auth/Storage schema can include newer platform columns. Do not skip COPY rows, drop unknown columns, change Production schemas or weaken exact inventory checks.
- The secure Admin login supplied by the owner was rejected with Invalid login credentials after the persistent error fix deployed. Owner cannot access the cloud browser handoff; use the owner's existing primary Admin session on their phone for the necessary login/approval step. Owner's decision to approve the Rider is already recorded; no repeated approval is needed.
- Signed APK/AAB and actual Rider login/order/600-second timeout acceptance remain pending. Do not certify from build/source tests or use manual SQL approval.

## 2026-12-26 Use the isolated restore administrator after the observed roles permission failure

- Updated manually dispatched backup run 51938284271 reached Restore database and emitted stage=roles SQLSTATE=42501. Connection, export, encryption and local stack startup passed. No completed restore or retained backup is claimed.
- Change only the disposable loopback restore connection to its built-in supabase_admin account, with a rolsuper preflight. Keep Production credentials and permissions unchanged, atomic restore and all history/inventory acceptance checks intact. The private wrapper rejects any other database URL.
- Owner explicitly confirmed review and approval of the pending Rider. Admin browser credentials were supplied through secure browserAuth, but sign-in did not reach the dashboard. Do not replace the UI operation with manual SQL approval. The login page hid its error in a short-lived toast; retain it in an accessible inline alert so the actual failure remains visible.
- Local private-restore diagnostic and actual Admin login-handler regressions passed. The role correction requires another real isolated restore, and Admin login/approval and Signed APK/AAB acceptance are still pending.

## 2026-12-26 Diagnose the real isolated restore failure without exposing row data

- Continue the owner's five-step Production execution. Existing backup run 51897254881, attempt 2, passed export/encryption but failed its atomic isolated database restore in job 160457167026. Do not retry the unchanged failure or claim a completed backup.
- Wrap the existing local psql restore without changing file order, single-transaction, ON_ERROR_STOP, replica-mode data restore or exact inventory/history checks. Request SQLSTATE-only verbosity, keep stderr private and emit only a whitelisted restore stage and five-character SQLSTATE. Reject any non-local database target or missing atomic/fail-closed flags.
- Three executable diagnostic tests passed, covering fixed-stage output, rejection of remote/unsafe execution, unknown private errors, failed commands and success. Actual restore diagnosis awaits the updated manually dispatched workflow; this change alone is not a restored backup or release certification.
- Rider approval decision is pending the owner's document review. No approval was made, no original password is available for authenticated login acceptance, and no device evidence or APK/AAB success is claimed.

## 2026-12-26 Show migrated Rider documents in the primary Admin details

- Owner's live screenshot confirms the migrated pending Rider is visible, but its details modal showed only generic account fields. The six documents existed in rider_profiles.metadata; the non-shop detail branch did not render or fetch them.
- Add an Admin-only on-demand document loader scoped to the selected Rider user_id, using the existing authenticated table API/RLS. Display all six labeled photos with missing/error states and a full-size modal. Accept only raster Base64 images or HTTPS sources without URL credentials; no HTML injection or public document storage.
- Ignore responses after dialog removal or an Admin account change; close expanded photos with the parent and remove image content on close. Customer and shop detail paths are unchanged.
- Executable regression passed for six-image loading, authenticated user scoping, expansion/cleanup, unsafe image rejection, missing/error states, account switches and non-Admin denial. Existing directory query regression passed 40 checks; syntax and diff checks passed. No database changes. Live post-login image rendering still requires the owner's Admin session.

## 2026-12-26 Complete the pending Rider account transfer to Production

- Migrated the one pending Rider from Testing to the existing Production project in an atomic transaction after a successful full rollback rehearsal. Preserved Auth user ID, password hash, identity/provider record, original public user/profile IDs and timestamps, application metadata and all six embedded document/photo values. Both user and profile remain pending for the owner to review; no approval, password reset or session transfer was performed.
- Collision guards reject existing Auth ID/email, public ID/phone and profile/user matches before inserting. The original Testing account remains untouched as the recovery source. Exact fingerprints of all pre-existing Production users and Rider profiles were unchanged after commit. No bulk schema migration or backup/restore certification is claimed.
- Read-only authenticated-role verification with the existing active Admin identity confirms is_active_admin=true and visibility of the pending user/profile, plus existing UPDATE grants. This tests database authorization, not a real browser login. The live primary Admin opened at its login page, so visual post-login approval remains unverified.
- Retire the legacy Testing approval UI by redirecting its existing URL to the primary Production Admin. Current web entry points and shared Android Release configuration already select Production; installed Testing APKs still need replacement.
- Signed Production APK/AAB remain blocked by the existing exact-source physical/Play/backup certification requirements. Do not substitute Debug artifacts or invent device evidence. No paid service or additional credits purchased.

## 2026-12-26 Normalize the saved backup credential safely

- Owner completed GitHub reauthentication and the UI visibly confirmed Secret updated for QG_SUPABASE_DB_URL. Retried failed backup run 51895702140; it now fails with the generic preflight category, so connectivity is still unverified.
- Supabase signed-in Connect dialog confirms Production session pooler aws-0-ap-southeast-2.pooler.supabase.com:5432 and user postgres.pkypiqhlrmzocysgeqew. Add normalization of the existing secret: accept a validated Production URI or a bare database password, percent-encode the password and use that verified session pooler with sslmode=require. Mask the resulting URI before passing it to subsequent runner steps. Do not persist or print raw credentials.
- Synthetic password roundtrip and wrong-project/placeholder rejection tests pass. This does not establish that the supplied password is correct. No database account or password was changed, and no Rider migration occurred.

## 2026-12-26 Diagnose observed backup export failure safely

- Actual manually dispatched Production backup run 51895334548 passed private Storage and secret preflights but failed Export database and Storage with the existing deliberately suppressed dump error. No successful backup, account migration or Production schema change.
- Add a bounded, read-only CLI/database connectivity preflight. Capture command output privately and emit only fixed failure categories; do not expose DB URL, password or raw errors. This distinguishes pinned CLI availability from database authentication/network failures before retrying the export.

## 2026-12-26 Retain encrypted restore drill in existing private Storage

- Owner requested continued end-to-end execution without repeated continuation prompts. Browser confirms GitHub is signed in and the account has only three public repositories; no private backup repository is available.
- Extend the existing manually dispatched backup/restore workflow with an explicit private-storage destination using the existing Production queuego-native-release-evidence bucket. Validate that the bucket remains private before export; no new bucket, visibility change or credentials. Preserve private-repository mode and its original private-only guard.
- Retain the existing encrypted database/Storage export and full isolated restore checks. After restore, package only ciphertext and its checksum in a ZIP, upload without overwrite, download and verify its exact checksum. Never upload database plaintext to public Actions artifacts. Private-repository artifact upload remains conditional on that destination.
- Executed mocked private/public bucket and encrypted-only retention/readback corruption boundaries. Actual Production backup/restore is still pending manual workflow dispatch; do not claim a completed backup from tests or secret presence. Rider migration, Production schema rollout, signed release and device acceptance remain pending.

## 2026-12-26 Verify packaged Production backend before retaining Release artifacts

- Owner requests complete Production handover. Exact Main f4bafb68 Android Pilot, RC, release-secret readiness and internal-sharing workflows completed successfully. Internal-sharing artifacts are explicitly Debug/Testing and cannot be delivered as Production Release APKs.
- Add a shipped-byte check to the existing APK/AAB release verifier: inspect packaged DEX entries (including multidex), require the Production origin and reject the Testing project reference, malformed/missing DEX and duplicate DEX paths. This is packaged configuration evidence, not authenticated runtime acceptance. Retain existing signing, manifest, version, physical and backup gates.
- Fourteen synthetic APK/AAB boundary cases pass locally; wire them into existing release evidence regression. No database writes, account migration or new release binaries.
- Read-only Production/Testing comparison: Production has no pending Rider, Testing has one. Production public tables all have RLS enabled. Production lacks several shop delivery/membership and POS tax fields/routines present in Testing. Production has Express state/quote helpers but queuego_request_express remains absent. Do not bulk-copy Testing schemas.
- Backup restore remains blocked: connected GitHub inventory exposes three public repositories and no private backup destination; Production native-release-evidence bucket is empty. Owner was asked for the existing private backup repository name. Signing/Firebase/backup secret presence passed existing readiness CI, which does not establish a completed restore.
- Signed Production APKs, actual artifact inspection, account migration, authenticated Admin approval, physical Android/voice/FCM and full live checkout/timeout/POS/Express acceptance remain pending. Do not certify from Debug CI.

## 2026-12-26 One Production backend for distributed Android apps

- Owner explicitly requires Customer, Merchant/POS and Rider to use existing Production pkypiqhlrmzocysgeqew, shared with primary Admin. This supersedes earlier Testing-only distribution instructions; isolated Debug QA remains available.
- Shared runtime selects Production for every non-debug build. Gradle rejects QG_PILOT_TESTING_RELEASE=1 and no longer creates the PilotTesting shared variant. Retired signed-pilot-testing-aabs workflow is disabled at job level, preserving its historical source.
- Enable shared Release host tests and replace the old compiled Testing assertion with a compiled Production endpoint/key/WebSocket assertion. Existing installed Testing APKs are unchanged until updated; account migration and signed APK/device acceptance are separate pending work.
- No database writes or account migrations performed by this change. Local source checks only; Android JVM/build acceptance still requires the connected Android CI environment.

## 2026-12-23 Preserve call buttons throughout a tap

- Owner reported Answer/Decline controls unresponsive in iPhone Messenger webview after the ringtone release. The gesture capture handler resumed audio and rerendered the full overlay in a microtask before the subsequent click. This detached the pressed button. Remove the audio-unlock rerender; keep audio priming/tone playback. Incoming polls now retain the existing controls for the same call instead of replacing them every 2.5 seconds.
- Fourteen executable lifecycle/tone checks pass, including new controls that audio gestures cannot rerender incoming or connected buttons and repeated same-call polls cannot rebuild controls. Physical Messenger/iPhone acceptance remains unverified. Bump all three web clients to voice4.

## 2026-12-23 Voice call disconnect investigation and web lifecycle fix

- Read-only Production evidence found six answered calls ending approximately 1–2 seconds later. Function logs at 13:41–13:46 UTC show queuego-turn returning 503. Deployed v4 requires CLOUDFLARE_TURN_KEY_ID and CLOUDFLARE_TURN_KEY_API_TOKEN; neither is listed in the Production secret inventory. Repeated calls then hit the existing three-attempt/five-minute limit.
- Initial Cloudflare activation stopped at billing. The owner subsequently completed activation personally, then explicitly authorized creation and saving of the QueueGo Voice TURN key. Saved CLOUDFLARE_TURN_KEY_ID and CLOUDFLARE_TURN_KEY_API_TOKEN into Production Edge Function secrets and verified both names appear with empty editor inputs afterward. No database/order or Edge Function source changes. Credentials are not committed. Actual post-configuration relay response and two-way audio remain unverified.
- Web candidate excludes late incoming polls during Answer, prevents duplicate Answer/Start while microphone permission is pending, ignores stale active-call checks, invalidates completed operations, retries a lost initial ready message, and explains relay/rate-limit failures in Thai.
- Twelve executable lifecycle and tone-scheduling checks pass, including stopping microphone tracks granted after hangup; the original client fails the late-empty-incoming-poll negative control. Existing web, native TURN edge, and native SQL contracts pass. Transport is mocked in the lifecycle checks; no live two-device audio or APK acceptance is claimed. Complete actual relay and two-way audio acceptance; do not replace authenticated TURN with a public or STUN-only fallback.

- Added distinct incoming double-ring and outgoing ringback tones using local Web Audio oscillators. Prime/resume audio on user gestures; offer an incoming enable-sound button when autoplay is blocked. Stop tones on answer, acceptance, decline, end, errors, pagehide and destroy; repeated polling does not restart/stack them. All three web entry points load voice3. Physical Safari/background audio remains unverified.

## 2026-12-23 Express web layout and unavailable-backend handling

- Replaced the long ungrouped Express form with a scoped mobile layout: persistent route overview map, separate pickup/drop-off rows, paired contact inputs and parcel fields. Kept the existing map picker and real quote/request/state contracts.
- Backend errors are translated to customer-facing Thai messages. A failed initial state read leaves map selection usable, disables new quotes/requests and stops repeated failing polls. Added an executable unavailable/recovery DOM regression to the existing test command.
- Read-only Production catalog observation found `queuego_express_state(uuid)` with authenticated EXECUTE, but no `queuego_request_express`. The screenshot's schema-cache error is not proof of the current catalog state. No schema-cache reload, Production write or Express activation was performed. Actual authenticated API/cache behavior and real checkout remain unverified.
- Local Express web, tracking-coordinate, quote-freshness and unavailable/recovery checks passed. Visual browser validation pending: bundled Chromium executable missing and Playwright browser download denied by network. Do not claim the live site has changed from a source patch alone.

## 2026-12-22 Unblock Merchant delivery CI when another PR runner hangs

- Native Merchant-managed Delivery run 51026610205 for PR #1943 was held by a different PR's failed Emulator run, 51021648875. The older run remained active after GitHub accepted cancellation. Give each PR its own workflow concurrency group while retaining the existing group for release-branch pushes. Do not change build commands, test selection or cancellation settings.

## 2026-12-22 Align shop delivery scope when a newer profile is pending

- Update the unreleased selector candidate on #1943. Native Merchant and the six existing shop delivery RPCs select the newest non-archived profile by timestamp and descending ID. The selected profile must be active for delivery RPCs to proceed.
- Reuse the existing multi-shop isolated SQL regression to cover a pending current profile blocking both settings read and write, archival, and the deterministic tie-break. No hosted database migration or order state changes.

Warning: truncated output (original token count: 61035)
Total output lines: 1362

## 2026-12-13 Fix the installed guest Market permission error

- The real Android launch artifact from Native Pilot run 49116366855 was configured for QueueGo-Testing and rendered Customer Home, but its Market screen showed `permission denied for table queuego_platform_rules`. Testing metadata showed RLS enabled with no client table grants or policies; the table and required pricing columns exist. Production metadata was read-only and unchanged.
- Added `20261213143000_queuego_market_pricing_public_read.sql` and `20261213142214_queuego_market_rules_admin_scope.sql`. Public client reads are limited to four Market prices plus `feature.market_multi_shop`; active Admins retain full read through the existing SECURITY DEFINER `is_active_admin()` helper. The hardening migration removes the legacy unconditional reader. Applied only to QueueGo-Testing; ledger versions `20261213141236` and `20261213142214`. RLS, role grants, and the split public/Admin policies were verified; current Testing has no seeded Market pricing rows. No Production data or schema was changed.
- Read-only Production metadata showed the old SELECT policy was unconditional. The new source migrations narrow it when a future reviewed migration rollout occurs, while preserving Admin access. This change is not deployed to Production and does not resolve the separate #1444 reconciliation/backup gate.
- Added an isolated PGlite regression covering anon/authenticated visibility, hidden platform rules, active Admin visibility, denied writes and idempotent replay (12 checks PASS). `tests/native-android-source.cjs` passed 504 checks before the follow-up; Python compile and `git diff --check` passed. The Android capture gate now fails on table permission errors as well as loopback connection errors.
- The initial screenshot was taken before the Testing policy migration and remains valid evidence of the discovered defect, not a post-fix pass. Exact-main installed recapture is still pending. No Production writes, no customer data, and authenticated all-role E2E remains unverified.

## 2026-12-04 Wire Pilot enrollment to the reviewed server checkout (#1268)

- A private central-only shop opt-in is empty by default. The reviewed checkout cores consult it when they create an eligible central food order and enroll after order, item, payment and delivery writes in the same checkout transaction. Replay returns before enrollment. A database guard prevents a Pilot order switching to Merchant assignment. Existing shops outside the opt-in keep the existing paths.
- The tracked isolated food-delivery regression uses the real checkout RPC rather than a checkout enrollment wrapper. 66 local checks passed. A separate local composition of the exact funded checkout candidate from #1566 passed 279 checks, including that an opted-in shop receives a 600-second deadline and an earlier shop-managed order remains unenrolled.
- No hosted or Production change. The Merchant reader must still be installed via private Testing review (#1522) and the hosted cross-role checkout, claim and timeout acceptance remains pending.

## 2026-12-04 Exercise the Pilot checkout and Merchant visibility boundary (#1268)

- The existing isolated food flow now executes the tracked checkout, dispatch and claim RPCs with a test-only server route and Merchant reader. It checks atomic checkout plus ten-minute deadline enrollment, idempotent retry, Merchant access only after claim, identity isolation, and preservation of unenrolled orders including a replay after the fixture routing policy changes.
- Verified locally with 62 assertions. Hosted acceptance remains blocked by authoritative checkout routing and the missing get_my_shop_orders() in QueueGo-Testing, tracked in #1566 and #1522. The synthetic functions are test fixtures only and no hosted database was changed.

## 2026-12-04 Compose Pilot deadline consumers in isolated PostgreSQL (#1268)

- A review-only composition uses the recorded deadline for offer creation and expiry, individual Rider claim, the private cash timeout and its cash-order guard. The exact reviewed function bodies are pinned; drift aborts the whole composition. Unenrolled orders retain their existing configurable timeout.
- The isolated regression moves the admin setting from 10 to 30 while offers, claim and cancellation still observe the stored 10-minute cutoff. It also checks that an expired pre-merchant order alerts only the customer and records the actual timeout.
- Hosted checkout enrollment and authenticated Merchant reader acceptance remain pending. No Production migration, settlement or release.

## 2026-12-04 Persist an explicit Pilot Rider search deadline (#1268)

- Added a review-only candidate for storing the 10-minute deadline once on an explicitly enrolled food order and preserving it across checkout retries, setting changes and assignment. The isolated PostgreSQL test distinguishes the ambiguous central assignment default from the trusted checkout route; it also protects prior, merchant-managed, already-accepted and unsupported orders.
- The POS and Merchant delivery stacks use the same initial central assignment default. Keep enrollment disconnected from hosted checkout until the authoritative route is available; then wire offer, claim, cancellation and the authenticated Merchant reader to the persisted contract. No migration or hosted database write.

## 2026-12-04 Exercise Rider claim versus cash timeout in PostgreSQL (#1268)

- Expanded the existing isolated multi-connection race suite to use the actual review-only claim RPC and cash timeout against the same order. It covers a pre-deadline claim holding the order across expiry and a timeout committing before a blocked claim. Assertions cover final order/payment/delivery, audit and notifications.
- Synthetic Rider identity and disposable PostgreSQL only. Pending exact-head CI; persisted shared deadline and Merchant visibility remain separate Pilot requirements.

## 2026-12-03 Use wall time when deciding Rider claims (#1268)

- Disposable PostgreSQL-compatible evidence reproduced a late claim inside a transaction started before expiry. The review candidate samples wall time after acquiring the relevant order locks and reading the configured timeout for both single and Market group claims. Added an isolated regression for a single claim across the deadline.
- This change addresses claim-time measurement. The Pilot still requires an immutable per-search deadline shared with dispatch and cash timeout, a real PostgreSQL concurrency check, and authenticated Merchant visibility coverage in QueueGo-Testing. No Production changes.

## 2026-11-22 Recover the observed offline-routing Maven build failure
## 2026-12-02 Preserve merchant-accepted orders during Rider timeout (#1268)

- Review-only terminalizer and its cash-order guard now exclude recorded merchant acceptance even if Rider search later restarts. A disposable PostgreSQL regression checks that the order, payment, delivery and live offer remain unchanged, without any timeout notification or audit.
- This is one exclusion in the existing candidate. The 10-minute Pilot policy still needs verified pre-merchant checkout enrollment and a common persisted deadline for offer, claim and terminalization. No Production migration, scheduler change or release.

## 2026-11-22 Recover the observed offline-routing Maven build failure

- Exact Integrationcee004683e17f54c7a1fa83ae17b1e36da793c55 routing44996812393/job137129500690 failed BEFORE runtime: pinned mockwebserver4.12.0 and okhttp-tls4.12.0 metadata missing for rider-maplibre-osm unit tests. Authenticated44996812274 capture/play jobs correctly failed because that exact-source offline gate failed; no older APK/CI substitution was permitted.
- The offline build still called raw Gradle, bypassing the existing bounded Maven recovery used by other lanes. Route this same five-task command through the existing helper, preserve original/retry logs, and add only the two observed exact coordinates already pinned in source. No mirror/version substitution, assertion bypass, unbounded retry or cache-as-acceptance. Unknown/mixed compiler/test failures and metadata denial still fail closed.
- Add direct controls and observed-coordinate/POM regressions; workflow path coverage now includes shared helper and maplibre module so changes execute actual routing acceptance. Existing source/APK fingerprints, cryptographic inputs, no-network routes, same-APK renderer/Fused phases and authenticated gate are unchanged. Local contracts/control tests are not Android runtime acceptance; new exact-head hosted routing/Native/auth checks required.
- Forward-compose Security PR1407 sourcef6c0630a with this fix so the combined candidate is tested on one exact source; preserve both memory records and all original audit ancestors. Installed-country acceptance also retriggers on shared helper changes. Do not reuse earlier branch CI to accept this composition.
- No Production mutation, main promotion, signed AAB or Play upload. P0/finite payment/VAT rollout, backup credentials/actual restore, SQL-body reconciliation and physical/Play evidence remain open.

## 2026-11-22 Forward-converge the pending anonymous definer audit

- PR1230/1234 source was still absent from Integration. Verified original0cf6a87b13333d747c93d01e8ce312d2b0010f72 contains the inventory plus corrected single-backslash PostgreSQL regex; its five commits add only two SQL files relative to common ancestor369e4b49. Forward composition retains both Git parents; expanded the shallow local history to verify the common ancestor rather than allowing unrelated histories or resetting.
- Add executable PGlite regression to existing anonymous-allowlist test: six regex cases and actual pg_proc inventory over synthetic SECURITY DEFINER definitions,22 checks PASS alongside existing30 allowlist checks. Inventory stays read-only; scanner fixtures are never invoked. This tests keyword detection, not runtime authorization/exploitability.
- Fresh read-only Production first inventory statement returns exactly nine reviewed anonymous routines, all explicit grants without PUBLIC EXECUTE. Correct scanner recognizes set_config in qg_table_checkout. No DDL/DML/privilege changes or function invocation occurred. Full security/physical/Production certification is not inferred from this snapshot.
- Forward-compose old PR1215's single read-only noncash financial inventory too, retaining its original parent. Add executable catalog tests for column-only UPDATE versus table-wide grants and negative missing-RLS/disabled-trigger sentinels; fixture guards are never invoked and are not runtime authorization proof. Existing security npm tests run both new inventory regressions.
- Separate POS PR1405 sourcecade0199 passed Native44995482587 plus137 PGlite/137 real PostgreSQL checks in44995482573, then merged atcee004683e17f54c7a1fa83ae17b1e36da793c55. Forward-reconcile this audit source with that Integration, retaining both memory records and Git parents. New combined HEAD requires fresh CI; no Production deployment or signing acceptance is implied.
- Run existing isolated POS acceptance on every Integration/main push (PR path filters retained), plus manual dispatch. A final release HEAD must receive fresh PostgreSQL acceptance rather than inherit a previous financial-file-only run after later source merges. Databases remain disposable/localhost-only and no Production credentials are consumed.

## 2026-11-22 Reject non-finite server POS cash tender — review-only candidate

- During #1405 composition, captured current pos_take_payment(uuid,text,numeric), prosrc MD5439406595ff236408dd07a21fbd4afd3. Its finite-value check is absent; observed cash tender/change CHECK constraints only require >=0. Reproduced PAID with NaN tender/change using the unmodified captured RPC, captured POS guard/audit/helpers and matching cash checks in disposable PGlite, then rolled back. No Production payment RPC or order mutation; full live API/other-trigger exploitability not claimed. Track separately in #1406.
- Added ops/p0/pos-payment-finite-review-only.sql: requires exact original body/config/owner/function flags before CREATE OR REPLACE, rejects special tender and null/special/negative bill totals, rejects null method, retains owner/EXECUTE ACL. Not a migration/deployment; does not rewrite financial history. Reapplication/drift fails closed.
- Expanded suite137 checks PASS locally: preserve finite cash, zero/card methods, final tax total, cash change, exactly-once retry, role/cross-shop denial, no payment/audit on rejection and atomic ledger/order rollback on audit failure. Corrupt legacy-like fault rows and schema changes are disposable rollback-only tests. Actual captured payment EXECUTE grants are preserved.
- Existing tax workflow runs the same harness on PGlite and pinned PostgreSQL17.6, retaining both results. Hosted44995482573 subsequently passed137 checks on each engine atcade0199's byte-identical merge-candidate tree; Native44995482587 passed too before #1405 integration. Harness rejects remote or non-designated database URLs before connecting. New combined integration/audit source still needs independent current-head acceptance; predecessor86-check CI is not reused.
- Production #1406, dispatch #1268 and VAT #1227 remain open pending complete trigger/checkout/refund/stock review, encrypted backup/actual restore, migration reconciliation and approved financial rollout. No main/signed AAB/Play claim.

## 2026-11-22 Compose POS tax with captured order guard and audit triggers

- #1404 merged at3430c7b84785e60b7b928dc72f7a997e9abc05f8 after exactba6b5285 POS44993397324 and Native44993397247 SUCCESS. New Integration requires independent acceptance; no Production rollout implied.
- Read Production pos_guard_write(), pos_record_event() and is_active_admin() definitions without mutation. Preserve their exact bodies/line endings in a JSON fixture; assert stored prosrc MD5 values24b325d54243e5ee81ac9a38864d4664,db6ba3e0b907a762faad7a24eee378a2,0c97812c83ef42b869a119a22d969aaf after isolated install. Plain SQL text transport normalized CRLF in the Admin helper; corrected fixture representation instead of weakening hash assertions.
- Expanded PGlite suite86 checks PASS locally: candidate tax trigger cannot bypass the existing order write guard, audit observes calculated totals and before/after edits, immutable snapshot rejection produces no audit, and downstream audit failure atomically rolls back order/tax changes. Non-POS totals/audit exclusion retained. Actual Production helper bodies execute; server context, identities and table rows remain synthetic.
- This is not the complete checkout RPC, all live triggers/RLS, payment/refund/stock composition or Production certification. Root financial SQL and migration history unchanged; no live DDL/DML/financial changes. Extend hosted tax workflow path coverage for the captured fixture and require exact-head CI before merge. Backup/restore, migration reconciliation and controlled rollout gates remain open.

## 2026-11-22 Exercise POS tax role boundaries in the isolated database

- Integration691ef5a1 passed its observed16 workflows, including current Native/Export, Customer API matrix, routing, authenticated review and isolated cash/claim. This does not certify Production rollout or signed Release AABs.
- The tax test previously forced pos_is_owner=true and one shop, so relrowsecurity=true alone did not test access control. Read current Production pos_is_owner()/pos_my_shop() definitions without mutation; exercise those helper bodies with two shop owners, staff, unrelated and missing identities in disposable PGlite. Identity claims/rows remain synthetic, not live JWT evidence.
- Actual SET ROLE checks enforce shop-only reads, owner-only settings RPC, denied direct writes/anon execution, and RLS write denial even under temporary table grants (rolled back). Retain existing32 financial/snapshot checks; expanded suite56 checks PASS locally. No root SQL, migration history, live privileges or orders changed. Hosted exact-head acceptance remains required.
- Production guard/cash-timeout/POS tax remain absent; encrypted restore credentials,392-migration SQL-body reconciliation, controlled financial rollout, complete POS checkout/refund composition and physical/Play evidence are still open.

## 2026-11-21 Recover actual Integration Maven failures without retry storms

- Exact bb450ed8 failed Customer API26 build job136843034162 (pinned coroutines/JavaWriter/Hamcrest/jsr305 metadata misses; the POM probe also exhausted404), navigation-map job136843095880 (Valhalla0.6.4 absent) and map-display job136843095960 (Maven429 for the pinned Kotlin Compose plugin marker disabled repository resolution). No source/test failure was rerun blindly.
- Gradle setup caches on the long-lived Integration branch were read-only. Permit cache writes only on main/Integration; PRs and other branches remain read-only. Limit the existing Customer and role matrices to two simultaneous jobs while retaining all API/role targets. Sonatype recommends reducing redundant downloads/caching rather than retrying harder: https://central.sonatype.org/faq/429-error/ . Gradle cache policy: https://github.com/gradle/actions/blob/main/docs/setup-gradle.md .
- Replace duplicated inline Maven recovery with one shared real-Gradle runner for Customer, role builds, map-display and navigation-map instrumentation. A known exact-version metadata failure allows only one identical-task retry after cooldown and validated canonical Central POM identity; no mirror/version substitution, offline mode or assertion bypass. First/retry logs and final failure remain evidence. Unknown dependency, mixed compiler/test failure, invalid POM and403 fail closed; metadata retries are bounded and respect bounded Retry-After.
- Local CLI/loopback-HTTP regressions are not Android runtime proof. Require exact-head hosted Customer API26/30/33/35, Native Pilot/map jobs and Export acceptance before integration. No Production/financial mutation, main promotion or signed AAB. Existing backup/restore credentials, SQL parity, P0/VAT rollout and physical/Play evidence remain unresolved.

## 2026-11-21 Supersede obsolete Integration/main Pilot pushes

- Observed Integration73f9d572 Native Pilot44899645675 blocked by obsolete614ee22e Pilot44898526781: the per-ref workflow concurrency explicitly kept every running old push alive. This delays exact-current-source acceptance after tested PR integration.
- Cancel superseded Native Pilot runs when the NEW event updates a PR or pushes Integration/main, retaining the existing per-ref/workflow group. Manual events and other branches keep cancel-in-progress=false. PR updates must also supersede their own obsolete source to avoid waiting for a rejected predecessor. Signed Release Certification/build workflows and authenticated review locks are unchanged. No test is skipped and each surviving SHA must still pass its own complete Pilot.
- Queue semantics are workflow-only; YAML/expression scope validation is local evidence, not proof that hosted GitHub cancellation has happened. Require exact-head CI before merge; once merged, verify the newest Integration run progresses and only obsolete same-group Pilot runs are cancelled.
- No Production mutation, main promotion or signed Release AAB. Backup credentials, SQL-body reconciliation and controlled P0 rollout/physical/Play evidence remain unresolved.

## 2026-12-02 Verify migration recovery input before staging (#1444)

- The private review-staging CLI requires an independently exported SQL-body SHA-256 manifest. It compares all versions and exact UTF-8 SQL bytes before creating the staging directory. A same-count body edit or substituted version fails without staging any SQL.
- Read-only Production digest fingerprint matched the frozen 392-row manifest. At main 374daeb4, Git has 259 migrations: 59 strict matches, 92 digest differences, 241 Production-only and 108 source-only. SQL-aware review, private export, encrypted backup and isolated restore remain pending.
- #1268 remains open. Production read-only observation found zero unassigned searching orders and the cash terminalizer and its Cron were absent. The 10-minute pilot rule requires a verified pre-merchant release boundary for new eligible cash orders. Do not shorten the global timeout for existing searches.

## 2026-11-21 Require live SQL-body parity during certification

- Fresh read-only Production export: 392 migrations, each with exactly one stored SQL statement. Byte-exact comparison with current Integration source: 59 matched, 92 differing, 241 Production-only, 108 source-only. Do not repair history or apply old migrations automatically.
- Certification checked version sets only; wire the existing fail-closed digest verifier to independently hashed live SQL bodies, under read-only PGOPTIONS. Null/multiple bodies yield invalid digests; empty history, differing/missing/additional source and SQL errors must block certification. No SQL body or credential is logged. The temporary hash manifest is cleaned on exit.
- This prevents a future equal-version/different-body ledger from certifying release. It does not resolve present migration drift, deploy P0, supply backup credentials or certify signed AAB/Play.

## 2026-11-21 Run timeout/claim acceptance on the release Integration

- Merged #1389 at 6e41747d after exact-head Native, Map, Dispatch PostgreSQL/PGlite and evidence checks passed. #1387/#1388 ancestry confirmed.
- Found no-rider timeout/claim-race CI accepted only PRs into its historical backend branch, so Integration changes did not execute those real PostgreSQL tests. Enable existing isolated timeout and claim workflows on Integration/main pushes and relevant PRs, plus manual dispatch. Retain disposable databases, pinned PostgreSQL and all financial assertions; expand timeout fixture/helper path coverage.
- Production read-only recheck: 392 migrations; offer guard and cash timeout function both absent. No Production mutation, main merge, signed AAB or Play submission. New workflow HEAD requires hosted success before merge.

## 2026-11-21 Storage backup and restore reject path traversal

- Also reproduced compare-inventory accepting all19 counts as nonnumeric strings (Number() produced NaN and every comparison was false). Require original nonnegative safe integers on both sides. Actual CLI regressions cover every critical key and malformed source/restored values, valid zero/counts and unchanged bounded-drift behavior. No claim that count comparison alone proves complete backup fidelity.
- Reproduced the real backup CLI accepting a remote-object fixture photos/../../escaped.txt and writing outside its Storage root. No live data or Production credentials used. Restore used the same unchecked path composition.
- Share strict bucket/object segment validation before normalization, reject empty/dot/parent/absolute/backslash/NUL paths, and preserve valid nested/Unicode/literal-percent names. Backup validates before download or folder recursion; restore preflights all manifest paths before creating its local SDK client or performing any restore.
- Real CLI subprocess regressions substitute only the SDK boundary and cover invalid paths plus nested backup/restore and hash verification:72 checks pass. Existing local-only restore target19 and backup/release contracts27 also pass. This is isolated regression evidence, not an encrypted Production backup or actual restore acceptance. Credentials, main promotion, P0 deployment and physical/Play certification remain gated.
- Play asset-pack PR1366 exact d28c4d2e passed Native, Export, actual Debug AAB split-installed offline routing and real Fused GPS on emulator, then merged into Integration54296a9b. Pending provenance PR1381 is included by ancestry and closed. New Integration HEAD requires its own CI; no signed Release AAB is claimed.

## 2026-11-21 Keep package QA independent and cache only verified SDK inputs

- Combined fd243a8e Rider routing44878462078 failed before app build on Maven Central HTTP429 during the audited baseline AAR fetch. Keep official URL/version and fixed hashes, add bounded15-second backoff and a content-keyed immutable-input cache. Always rerun prepare-repository.py validation of ZIP/AAR/POM/source-built ELF on cache hits; cache saves only after that succeeds. Corrupt-cache executable regression rejects before creating a repository. No cached app or old CI acceptance reused.
- fd243a8e account-free Play QA workflow was cancelled while pending under the shared review-account mutex. Move that unchanged global lock to authenticated capture ONLY; keep cancel-in-progress=false and Production review credentials out of package QA. Package QA uses a per-ref lock and waits for exact-source offline success before restoring the verified SDK input cache. This avoids duplicate Maven fetches and prevents unrelated account jobs cancelling bundle checks.
- Forward-reconciled Integration67bc9dfd (actual AAB manifest PR1375 merged after exact5371024e Native/Export success). Keep strict recovered-country candidate1381 and current Backend/Customer code. Source500 and cache/provenance/manifest/debug-store/workflow checks pass locally; latest exact-source real Android checks remain mandatory. No Production or main change.

## 2026-11-21 One combined Play release-source candidate

- Combined existing PR1366 with reviewed Integration28a64aaa, strict country-provenance candidate0605222d (#1381) and actual AAB runtime-manifest candidate5371024e (#1375), retaining their Git parents. Only memory conflicts required resolution; keep all records and current Backend/Customer changes. Child PRs remain open until this composition passes and is integrated.
- Actual1f7df050 QA136759914159 built/validated all3 Debug AABs, generated Gradle-identity-signed splits and passed all split16KB checks. Installation then failed because bundletool --local-testing tried writing the scoped-storage on-demand simulation directory. These packs are install-time only. Generate normal split APKs and require BOTH real installed asset splits plus unchanged offline route/reroute/interrupted-copy/two-cold-process tests; never grant external-storage access or fabricate Play delivery success.
- Corrected QA debug signing-report path worked on runner: actual store was under .config/.android. Fresh preflight06:55UTC still reports missing QG_SUPABASE_SERVICE_ROLE_KEY/QG_SUPABASE_DB_URL/QG_BACKUP_PASSPHRASE, while Firebase and release-keystore credentials validate. Signed production AAB and physical/Play certification remain blocked.
- Customer API35 dependency-only first attempt failed; one targeted job rerun on unchanged Integration28a64aaa passed, completing API26/30/33/35. Original failure remains recorded. No Production write or main merge.

## 2026-11-21 Asset-pack candidate local Integration reconciliation

- Forward merge prepared against validated Integration28a64aaa, preserving current Customer map, Rider search-clock guards and verified country-data recovery. Only PROJECT-MEMORY conflicted; retain both records. No backend code reversion or reset/force push.
- Remote PR1366 HEAD remains1f7df050 while its actual split QA runs; do not publish this reconciliation until that diagnostic run has completed. Export failure on1f7 is the already-fixed old Geofabrik transport path, so the reconciliation carries its existing fix instead of inventing another copy. No Production writes or signed-release claim.

## 2026-11-21 Debug AAB build and real signing-store correction

- Exact eb04b804 actual QA job136752938648 built all three Debug AABs, verified the Rider country pack payload hashes and passed pinned bundletool structural validation for all three. It failed BEFORE split installation because the newly added QA step assumed HOME/.android/debug.keystore, absent on this runner. No signed production release or split-runtime success is claimed.
- Resolve the exact Rider debug Store/Alias from Gradle :rider:signingReport (as Android signing docs prescribe); require one debug config and a real nonempty store. Use this same identity for bundletool split generation so the freshly built instrumentation signer matches. Do not create an unrelated key or use release credentials. Parser fixtures cover alternate/spaced path, wrong variant/config, duplicate report and missing file; local parser, source contract and all shell blocks pass. Exact-new-head hosted QA remains required.
- Predecessor eb04b804 Native Pilot44873437531 and nationwide offline routing/renderer/ANGLE/real-Fused44873437488 both succeeded; they are predecessor evidence, not certification of the corrected head.
- Source country-data recovery PR1373 and actual AAB non-debug/target-SDK verifier PR1375 remain separate Integration candidates. No Production/money/Play write.

## 2026-11-21 Real Play split-package runtime gate, pending CI

- Extended existing authenticated Android QA workflow with an independent account-free Debug AAB job: fetch successful exact-source offline-tested Rider APK, stage verified country bytes, build all three Debug AABs, validate pinned bundletool, verify country payload hashes and 16 KB generated splits, install actual Rider splits, reuse all three offline routing tests twice including interrupted-copy recovery and cold restart. This is Debug packaging QA, never signed release/physical/Play certification. Default original APK runtime path remains intact.
- Local Play readiness169 + Python10, certified workflow58 and certification72 checks pass; Python/workflow/shell syntax and diff whitespace pass. Hosted job and real installed splits remain unproven until exact-head CI completes.
- Fresh existing secret preflight rerun42630768316 on 2026-11-21 passed Firebase and upload-keystore/password/alias validation. Missing secret names: QG_SUPABASE_SERVICE_ROLE_KEY, QG_SUPABASE_DB_URL, QG_BACKUP_PASSPHRASE. No credential values read or exposed. This preflight is credential presence/validation, not current-source certification.
- Production read-only05:56:41UTC:392 migrations, offer guard and timeout terminalizer absent, private release evidence bucket has0 ZIPs. No Production write. Customer map PR1369 merged into Integration6e837fc9 after API26/30/33/35 runtime success at f42774fe; alternate test-only PR1368 closed as superseded. Main remains gated.

## 2026-11-21 Recovered-country provenance packaging acceptance

- Exact Integration28a64aaa Native44875886175 job136760359743 rejected the real Rider APK because recovery adds thailand-shortbread-recovery.json but verify-bundled-thailand-apks.py allowed only2 map entries. Source country PR1373's positive run did not expose this recovered-data branch incompatibility.
- Reproduced the rejection with the actual CLI and isolated ZIP fixtures. Accept only the one known provenance filename with exact pinned reference run/artifact/ZIP SHA, data_only=true, matching actual rendering source URL and a valid reference APK digest. Keep all unknown/duplicate-file, map hash/length/compression, Customer/Merchant online-only and exact DEX source guards. Actual current APK rendering/install gates remain unchanged.
- Added executable CLI positive/negative cases and wired into Native before actual APK inspection. Fixtures are not installable APK, runtime or signed-release evidence. Hosted exact-head Native and installed-country gates remain mandatory. No Production or signing changes.

## 2026-11-21 Release verifier forward-reconciled with validated country recovery

- Forward merge Integration28a64aaa into the AAB manifest candidate, retaining both parents and both memory records. Country recovery PR1373 passed exact Native/Installed Country/Export before Integration merge. Old transport PR1329 closed only after confirming its original commits are already ancestors and debug-only fallback publication is superseded. Current combined HEAD needs new CI; no prior result is relabelled.

## 2026-11-21 Verify actual AAB runtime manifest independently

- Post-build verifier checked APK non-debuggability but only AAB package/version/page alignment/signature. It now also parses actual bundletool-dumped AAB XML, requires exactly one application, rejects debuggable true/unknown flags and enforces numeric targetSdk>=36 independently of APK/source assertions. Missing android:debuggable correctly defaults false.
- Isolated XML regression exercises valid default/false/0, true/1/unknown/reference flags, missing/old/codename target, higher numeric target and invalid/missing/duplicate manifest structures.4 test methods pass; existing workflow58, certification72 and Play169+Python10 pass. These fixtures are NOT signed AAB or physical acceptance.
- No certified build has run; signing/Firebase preflight passed but backend backup credentials and physical/Play evidence remain missing. Do not weaken any existing main/certification gate.

## 2026-11-21 Native country build transport recovery

- Exact Integration6e837fc9 Native44872874421 failed its country step again after canonical+IPv4 curl7. Add recovery only after both transports exhaust known transport errors; HTTP errors, write errors and checksum failures remain fatal.
- Reuse the exact immutable full-country DATA and validator already in rider-offline-routing.yml: artifact12965729022 SHAa2a6985556e6ba26ef4509ba3605266ae6aa1d541bc6d772b076eac1f7a0e9b0, actual rendering source thailand-261029, explicit provenance/summary. Never relabel as monthly261101, reuse predecessor application code or reuse old CI acceptance. Current-source APK build, installed offline rendering and runtime gates remain required.
- Existing real-shell transport regression now checks unavailable reference artifacts and IPv4 HTTP errors;12 checks pass, Native source496 passes, shell/YAML syntax and whitespace pass. Hosted country build still required. No Production/signing/Play write.

## 2026-11-21 Cash-helper dependent guard composition

- Extended isolated fixture to relevant Production UUID/numeric types and installed captured unmodified queuego_guard_cash_payment (MD5 cd73f6eec0a50bb8fd02fa2684ed685d) and queuego_guard_cash_delivery (MD5 034a0abb8a4743ae46325d1923022126), alongside the actual order guard.
- Verify customer/shop ordinary cancellations remain compatible through all three guards; fixture-admin no_rider transition still composes; late client payment insertion and amount tampering are rejected; downstream failure rolls back order/payment/delivery with all guards present. The actor lookup remains an explicit fixture, not live JWT/RLS evidence.
- Local PGlite116 checks pass. Previous order-guard-only exact hosted2926ca8b passed PGlite100 and real PostgreSQL109; those results do not certify this expansion. Latest real PostgreSQL and Native CI required. No Production writes, no guard weakening, no parent timeout authority, migration/restore or release certification claim.

## 2026-11-21 Cash-helper integration with actual cash-order guard

- Captured current Production queuego_guard_cash_order() READ ONLY, MD5 faec72ee314f12ef37a2c72005c44bc0. Isolated helper fixture now installs this unmodified BEFORE trigger after unit/race/rollback coverage, with an explicitly simulated actor lookup (not live JWT/RLS certification).
- Verify no-actor/customer/shop/rider/service-role-text cannot transition the guarded order to no_rider_available and no dependent money/status changes occur. Ordinary customer cancellation remains compatible; fixture-admin transition composes with the helper; even fixture-admin cannot terminalize a captured payment. This confirms cron/backend cannot simply set order status under the current real guard: parent timeout authority remains unresolved and must not be bypassed or impersonated.
- Local PGlite100 checks pass, including effective empty search_path and public-path negative control. Real PostgreSQL and exact-head Native CI remain required. No Production writes, no new status authority and no change to current guard/helper behavior in this test expansion.

## 2026-11-21 Cash-helper search_path gate correction

- Latest #1343 HEADff6ec509 failed hosted44843603000 before PostgreSQL race tests: strict text check expected search_path= but actual empty path serialization includes quoted empty identifier. Reproduced the failing assertion locally.
- Keep worker hardening SET search_path TO empty intact. Runtime gate now applies the stored GUC inside a rollback-only transaction and asserts pg_catalog.current_schemas(false) resolves zero user schemas. Negative public-path control must fail. SECURITY DEFINER/ACL and financial rollback checks remain enabled. No Production writes or migration apply; latest exact-head hosted PostgreSQL and Native gates still required.

## 2026-11-20 P0 cash dependent terminal-state candidate — REVIEW ONLY

- Production READ ONLY catalog and aggregate: overdue ledger is pending/cash, no paid_at or processor reference; orders payment fields remain unknown. Cash-order lock table is an order-guard marker (order_id/locked_at), not evidence of a monetary balance or a captured payment. Do not delete it or infer permission to cancel.
- Captured actual queuego_cancel_cash_dependents() definition MD5 8da535eedbd36995dcd259c3474fd201, owner postgres, ACL postgres/service_role only. Current helper cleans pending cash payments/deliveries for cancelled but not no_rider_available. Reproduced this gap in disposable PGlite.
- Added ops/p0/terminal-cash-dependents-review-only.sql: preserves ordinary cancellation behavior and existing signature/ACL, covers only unassigned searching->no_rider_available with exactly one matching pending cash payment, no capture/reference, no money change, Market group, stock reservation, merchant receipt, rider advance/refund or progressed delivery. Reject unknown/historical state atomically. Keep guard marker; do not release funds or initiate transitions. Isolated 70 checks include baseline reproduction, old cancellation, NULL status, repeated update, ACL preservation, 18 negative financial states and downstream rollback.
- NOT a migration/deployment or complete timeout lifecycle. No Production writes. Still requires exact-head CI, real PostgreSQL concurrency with all live triggers, audit/notification/stock lifecycle, migration drift, encrypted backup/actual restore, independent review and separately approved rollout. Do not use this candidate to resolve the live stranded order or claim #1268 closed.



## 2026-11-21 Guest session ACL/RLS observed and exercised

- Read-only live metadata confirms both qg_table_sessions/qg_table_requests have RLS enabled, owner/service_role grants only and qg_server_only_no_client_access policies ALL TO anon/authenticated USING false WITH CHECK false; neither role has CREATE on public. Captured this limited access surface into disposable tests, no Production policy changes.
- Tests now execute ordinary owner-definer checkout and concurrency with those actual session policies enabled. Both client roles must be denied direct reads; rollback-only temporary client table grants exercise defense in depth: no visible rows, no UPDATE/DELETE and INSERT blocked by RLS. Full order/item trigger/RLS/settlement parity still requires separate evidence; these two session tables do not certify the entire application.

## 2026-11-21 Guest checkout source reconciled with current Integration

- Forward-merged Integration12f357c5 into #1246, retaining Worker/source history and all merged POS, real Fused GPS and financial preflight work. Retain Integration package/lock files (already pg8.23.1); no dependency downgrade or old-main overwrite. Shared memory conflict retains both current and guest records.
- Predecessor baaffda7 exact44850977713 passed structural8, PGlite47 + PostgreSQL61: create totals/line, replay, invalid-cart rollback, session revocation race and new-checkout idempotency race. The reconciled final SHA needs fresh exact-head validation; no predecessor result is substituted. Keep DRAFT until complete live-trigger/RLS/settlement/deployment review. Production unchanged.

## 2026-11-21 Guest checkout ordinary create and rollback regression

- Extended the isolated checkout schema enough to run ordinary valid order creation and line totals, subsequent replay and invalid-quantity atomic rollback as anon. Uses captured unmodified Production qg_next_order_number (MD5 d6b34a0303aacce6fbcfd82b7c3c816e) and qg_table_distance_m (6ada408be6f231698e8ff0809d11d2d0), not fake success helpers. Only metadata was read; no live checkout/number generation or data mutation ran.
- Added a real PostgreSQL first-checkout race: the second same-request caller must visibly wait on the session lock and, after commit, return the first order without a duplicate order/item/request. The schema remains synthetic without full live triggers/RLS/settlement. Do not claim business E2E or deployment approval from these positive function tests. Fresh exact-head PGlite/PostgreSQL results are required after this addition; f0cb8462 predecessor39 PostgreSQL checks are not final certification.

## 2026-11-21 Guest checkout replay executable regression

- Runtime negative testing additionally reproduced SQL NULL cart + NULL legacy payload hash returning a successful replay (SQL three-valued IF logic). Candidate now explicitly rejects p_items IS NULL before hashing/replay. This protects malformed/legacy data; the simplified nullable hash fixture is not evidence that live NOT NULL rows exist. Both source and runtime regression retain the case.

- PR #1246 now includes a self-contained PGlite test using real pgcrypto and the unchanged original checkout function plus candidate migration. It reproduces the revoked-session replay disclosure in the old source, then runs the candidate RPC as anon, checks valid idempotency, revoked/expired/NULL expiry rejection, wrong device, changed/NULL cart hash, missing-order refusal, preserved function ACL and denied direct ledger/session writes. Synthetic fixture scope is explicitly limited: not live RLS/schema parity, new checkout concurrency or settlement certification. Real PostgreSQL additionally checks that a second replay waits on the session row lock and that committed revocation wins before the waiting replay returns; new-checkout and full session/RLS lifecycle remain unproven.
- Corrected the existing real-PostgreSQL isolated test to assert the actual Thai payload-mismatch error instead of an absent English word. It still needs a dedicated loopback database with the complete fixture; no claim that it ran follows from the new PGlite test.
- New exact-head workflow runs the 8 structural tests and the 32 shared runtime checks plus real-PostgreSQL existing-replay and committed-revocation row-lock races on PGlite and disposable PostgreSQL17.6. Only the local PGlite pass is known before hosted CI completes; do not treat a queued PostgreSQL step as evidence. Candidate migration is NOT applied to Production. Read-only current Production function comparison is now complete: captured definition MD5 59fdf2ac48864a52f77fbeaaacc8aace, matching committed original body, no application rows. Regression executes that exact definition and preserves observed anon/authenticated/service_role ACL. The live old replay guard is still after the first duplicate return. Keep this older-main-lineage PR draft until full schema/concurrency/E2E and Integration lineage reconciliation are complete. Current Integration is bfa3265a (POS #1342 merged); do not merge this divergent branch wholesale.

## 2026-11-21 Reused Worker Geofabrik transport fix after actual export failure

- Export11802821 run44850349084 job136679987351 failed curl7 connecting to canonical Geofabrik despite six retries. Forward-merged Worker4 commits5409892e/d9c356bf from #1329, preserving attribution/history, without its separate debug-smoke publication commit. Same HTTPS PBF/official MD5 now retry IPv4 only for curl6/7/28/35/52/56, remove partial files, and fail hard for HTTP404 or unknown errors. No snapshot/source/checksum substitution or skipped country tests.
- Added execution of the actual workflow shell with disposable curl responses: normal fetch, six transport failures, PBF/MD5 HTTP404, unexpected failure and exhausted IPv4 failure. Existing official MD5 and size checks remain. This controlled regression is NOT successful upstream download or country runtime proof; final combined exact-head installed-country/exporter/Map/Native/P0 gates are all required.

## 2026-11-21 Release safety changes converged for final exact-head validation

- #1353 incorporates #1352 by forward merge, retaining its history, on Integration12f357c5. This combines future-clock offer suppression, local-only Storage restore and the actual parallel Rider Maven404 recovery fix. Resolve only the shared memory-document conflict by retaining both records; no Worker reset/force push. Keep #1352 until the converged #1353 actually passes and merges, then close it as superseded.
- The combined final source must pass P0 Source Gate (real PostgreSQL + PGlite), Map Buriram and Native/full regression on its exact final SHA. Prior component successes do not certify that final combined HEAD. Remain source-only: no Production writes, backups/restores or money movement. #1268 and actual encrypted backup/restore/approved rollout/physical/Play gates remain open.

## 2026-11-21 Parallel Rider pinned Maven metadata retry repaired

- PR #1353 exact223eafec Native44849579802 rider job136677483633 failed on pinned valhalla-mobile0.6.4 POM HTTP404; default curl --retry did not include 404. Added bounded two-retry/45-second budget only for the existing exact Maven Central POM, retaining identity/nonempty validation and one unchanged Gradle refresh. Real compile/test failures remain fatal; no artifact/version substitution or test skipping.
- Runtime test uses the actual workflow curl flags against a disposable HTTP server, verifies one temporary404 recovers and permanent404 fails after exactly three requests. Updated #1353 final head must pass fresh Native; old compile failure remains recorded, never relabelled successful.

## 2026-11-21 Storage restore target enforced locally

- The restore drill script used upsert writes but trusted QG_RESTORE_SUPABASE_URL without checking its destination. Added strict HTTP(S) loopback-only validation before manifest reads and network-client import, rejecting Production/other remote hosts, URL credentials, nonroot paths, query and fragments. The unchanged drill local API_URL remains supported; no Production restore/deploy was run.
- Runtime regression invokes the real entrypoint for forbidden endpoints with an intentionally missing manifest and no SDK import, requiring the local-target rejection rather than ENOENT/import/network failure. Positive helper cases cover IPv4/IPv6/localhost. Wired into the existing backup regression/npm test. This guard is not encrypted backup or actual restore proof; full drill and release evidence remain pending.

## 2026-11-21 Rider Fused GPS integrated after exact-source gates

- PR #1304 merged as c43e068b after fe41449f passed Native Pilot44844975972, actual offline routing/cold restart/rendering/ANGLE/real Fused44844976051, country APK export44844976471 and authenticated Rider/Merchant review + background FCM44844975993. API33 guest avoids the reproduced API30 GNSS epoch clock bug; application timestamp/freshness/accuracy gates remain intact. Physical road testing/API30 Fused/signed Play certification are still pending. No Production deployment.
- Financial preflight branch forward-reconciled with c43e068b and retains both GPS and POS tax changes. Financial preflight #1348 merged as12f357c5 after exact49227edd passed Native44848250793, financial actual-query64/64 and isolated gates. Keep this Integration baseline when continuing; Production is unchanged.

## 2026-11-21 Actual rider-search preflight timestamps reconciled

- Forward-reconciled Worker backend #1347/#1348 with Integration bfa3265a, retaining the merged POS tax fixes. The read-only financial preflight now requires an actual sane rider_search_started_at, not merely a merchant/order fallback; missing creation/search timestamps and invalid chronological ordering remain blocked. Repaired the isolated fixture to include a valid created_at and distinguish reporting fallback from actual search authority.
- Exact 21beb17a hosted run44847893007 passed actual-query PGlite63 + PostgreSQL63. The final test version also executes the Worker seven-case timestamp SQL truth table on each database engine (64 checks expected); final hosted/Native results remain required. Actual SQL regression covers missing/future/inconsistent search start and missing creation time, with recovery and unchanged financial blockers/read-only enforcement. Added the same actual-query suite to disposable PostgreSQL17.6; hosted exact-head success is required, not inferred from PGlite. This is diagnostic read-only SQL, not a timeout entrypoint or permission to mutate Production. #1268 remains open and backup/restore/approved rollout gates remain.
## 2026-11-21 Prospective P0 offer guard rejects future clocks

- Reproduced a bug in the NOT deployed offer guard: caller offered_at ten minutes in the future was accepted with an expiry over ten minutes after server time despite the promised 30-second cap. Future rider-search timestamps also extended the search window. Both now fail closed; unchanged server-now dispatcher offers remain accepted. Review-only ops SQL and its existing migration mirror remain synchronized.
- Added synthetic PGlite regression and actual captured-dispatch PostgreSQL cases including recovery after timestamp correction. Exact hosted source, Native and SQL gates must pass before Integration merge. This is prospective containment source; no live migration/order/payment/cash-lock/stock update, no extra privileges, no replacement of the current dispatcher. #1268 remains OPEN; encrypted backup/restore, full lifecycle and separately approved rollout still required.

## 2026-11-21 Fused GPS guest image correction

- API30 legacy GNSS transport hypothesis failed again at #1304 d4e2d173, routing44828377296. Artifact14675363253 confirms transport disabled yet GPS elapsed time still reports epoch-scale ~20777 days versus guest uptime ~2 minutes. Do not retry that configuration as a fix.
- Primary AOSP evidence: https://android.googlesource.com/device/generic/goldfish/+/33a10687b382110682cf65c0cdb375df954e5227/gnss/util.cpp uses system_clock time for GNSS elapsed timestamp, matching observed clock-domain error; Android Location API requires elapsedRealtimeNanos since boot. Application monotonic freshness/accuracy/jump guards remain unchanged.
- Pin real-Fused QA guest to API33 Google APIs; keep exact offline-tested APK, two fresh regional boots, real Fused callback, false debug-store injection, full tiles and lifecycle assertions. Use default GNSS transport; retain privacy-safe DEBUG rejection evidence. Location switch preflight now fails closed if API33 cmd verification fails after bounded transport recovery; never treat an old settings field as success.
- API30 failure remains recorded and is NOT relabeled passed by an API33 run. This does not certify API30 physical GPS, field roads or Play readiness. Exact latest hosted emulator result required; local13 Fused/5 SDK regression and Python syntax pass only.

## 2026-11-20 Reproduced Customer Android11 SurfaceView native crash

- PR #1314 at `44a1b6a5` passed Customer API26/33/35. API30 run `44695889504` job `136152416974` crashed in the unchanged thirty-picker-cycle test: native `RefBase::incStrong` / `SurfaceControl.nativeSetFlags` / `SurfaceView.positionLost` on RenderThread after repeated disposal. This is an actual app-process SIGSEGV, not a test to retry away.
- Shared online map factories now request MapLibre TextureView on legacy Android through API30, retaining default surface mode on Android12+ and the existing style, gestures, GPS and lifecycle ownership. Android11 passed the full six-test matrix at 9f608c66; Android8/API26 instead reproduced missing geographic pixels (3 colors) after EGL_BAD_MATCH in the old SurfaceView path, so the workaround includes legacy APIs. Dedicated Rider offline renderer is unchanged. Actual installed-view instrumentation verifies TextureView versus SurfaceView across all four APIs; retain rendered-road detail and thirty picker cycles/early background. Fresh exact-head build/runtime acceptance remains required.

## 2026-11-20 Pilot convergence: exact-source Android review recovery

- Reviewed main `db366228` and Integration #1072 `7e776164`. Exact Integration RC, Native Pilot, Map Buriram, P0 source gate, release-evidence/exporter regressions and installed nationwide routing + real Google APIs Fused GPS passed. Customer API35 metadata retrieval and authenticated Rider Profile review failed; do not replace those failures with older successes.
- Customer run `44689261223`, job `136130882429`: Gradle could not retrieve pinned Central modules, then curl returned HTTP 404. Existing curl retries excluded 404. Retry only the same allowlisted POM retrieval, with two retries and a 45-second retry budget; validate nonempty artifactId before the existing single Gradle refresh. Actual local HTTP tests reproduce temporary 404 recovery and persistent 404 exhaustion; no test/compile failure bypass.
- Rider run `44689261539`, job `136131557770`: diagnostics entry did not satisfy scroll visibility. Profile heading and bottom tab share text, while the previous minimum-label calculation could treat the heading as navigation. Identify the actual horizontal four-tab row and clickable tab bounds; keep occluded targets blocked. Preserve a genuine failure viewport and only target/navigation bounds if scrolling still fails. Exact-device acceptance remains pending; this is not a claim that the reproduced emulator failure is fully resolved.
- Source regression checks cover duplicate Profile labels, navigation-icon overlap and missing tabs. The authenticated workflow runs them before capture. Real screenshots, background Rider FCM and full API matrix require the fresh commit's hosted CI.
- Production read-only on 2026-11-20: 392 migrations, latest `20261111111354`; bounded-offer function/trigger are absent. P0 #1268 remains open. The timestamped source migration passes 114 isolated PGlite checks (guard/live dispatcher/negative/highwater), but containment/financial-safe terminalization, backup+restore evidence, VAT backend and signed three-role Play releases remain unverified. Do not claim 90% or Production readiness from source CI alone.

## 2026-11-14 Release reconciliation candidate

- Reconcile Web main `369e4b49` with Native candidate `b37405ea` on an isolated integration branch. Keep main's Web/POS implementations and browser CI. Use the Native release and certification workflows with the existing main-only attestation rules.
- Keep both regression lists in package.json. The prior Native standalone candidate passed hosted Pilot; the integrated tree requires its own build and release evidence.
- Production restore secrets, a hosted order-to-settlement run and signed APKs remain pending.

## 2026-11-13 Merchant POS responsive redesign

- The owner supplied the red-and-white QueueGo POS reference. Merchant Web uses the current counter route, with a left navigation at desktop widths, a side-by-side catalog and bill in landscape, and an expandable bill with a bottom checkout action in portrait and on phones.
- Preserve the shared Web POS checkout and IndexedDB draft flows. Worker 3 PR #969 owns offline draft storage. The Android successor is Worker 1 PR #967, whose native POS path remains Kotlin/Compose.
- Web tokens for native parity: primary #C81025, pressed/dark #A70E20, tint #FBECEF, background #FAF6F7, border #E9DFE2, 12dp corners, 44px Web controls and at least 48dp Android targets. Product photos use existing catalog URLs.
- Browser regression uses isolated Merchant route data. Android visual verification and live payment/settlement acceptance remain pending.

## 2026-10-31 Web Ride location pickers — match Ride landing layout

- Owner explicitly requests Web first: pickup and destination picker pages must follow the existing first Ride page shown in the supplied screenshots. Work is isolated from main 7e036a0735cc49905e9b0a2434492470551a0c9d; no Native successor or backend changes are included.
- Reuse one Ride page-header helper and one map-frame style across the landing and both picker pages. Picker headings now use the same .pt/back/.sm hierarchy; map height 245px and 16px corners match the landing, replacing the separate 30px heading/330px map/24px card treatment.
- Move the existing ride-back control to the heading, retaining its ID and callback. Compact GPS/address spacing and use the existing primary button style. Preserve 16px textarea text for mobile focus behavior, map/picker IDs, direct map tap, GPS, reverse lookup, address validation and selected-point lifecycle. Add an associated address label. No fare/order/session/payment behavior change.
- Bump only the Ride asset query string so existing browsers fetch the updated script.
- Source syntax and existing Passenger Ride flow contract: 49 checks PASS. Isolated real-renderer layout QA at 393px/768px confirmed 20px headings, 66px header blocks, 245px map frames, 16px card corners and no horizontal overflow. QA fixture/session and static preview files were removed and are not deployed. This is layout evidence, not live Auth/GPS/OSM-tile/E2E certification; map tiles did not render in this QA browser.
- Full repository regression and exact-source hosted RC/deployment are pending at this checkpoint. Keep the current Android continuation intact; publish only this bounded Web layout change after validation.

## 2026-10-25 Detailed land boundary release prepared

- `840f2923` hosted RC `40171718136` passed. Exact pinned geoBoundaries component passed real read-only PostGIS validity and all 14 positive/negative paired containment expectations.
- CLI-created migration `20261025071356_queuego_detailed_thailand_service_boundary.sql` atomically inserts custom-boundary revision 2 with original cap/services/specificity, keeps the old Natural Earth master/source intact, records audit_logs provenance and deactivates only revision 1. Source year 2017 and ODbL are explicitly disclosed in docs/map-data.html; original shape remains available at its pinned source URL.
- Local migration regression uses disposable PGlite test doubles for spatial functions (actual spatial proof is separate PostGIS read-only). It verifies audit, CAS, idempotency, RLS and atomic failure. NEXT: exact source CI, controlled migration apply/readback and public attribution deployment before claiming this boundary fix deployed.

## 2026-10-25 Country coverage has coastal/island gaps

- Continue #704 from its latest descendant, preserving main and the red Rider compass. Hosted RC `40170835613` on `0c3e9252` passed. The live 77/928/7364 hierarchy exists, but that is not nationwide delivery acceptance.
- Live and offline source checks agree that the 20-polygon Natural Earth boundary rejects the sampled short routes in Ranong, Ko Tao, Phi Phi Don and Lipe. A pinned 70-polygon geoBoundaries candidate covers those samples, but disagrees on the approximate Ko Lanta sample. This is review evidence, not a deployed fix.
- `scripts/audit-thailand-boundary.cjs` validates exact candidate bytes and emits a review summary or read-only live SQL. geoBoundaries Thailand ADM0 is OSM-derived ODbL-1.0, represented year 2017; never label this particular source CC-BY or merge it silently with public-domain data.
- NEXT: precise coast/island fixtures, topology/negative acceptance and license/attribution handling before any boundary cutover. Preserve independent map/registration, distance cap, server authority and deny precedence. Native Longdo reverse lookup and nationwide road/vector runtime remain pending.

## 2026-10-25 Three-app nationwide reconciliation — IN PROGRESS

- Integrated Places successor fe198b153fc7d02c226e8df5f8095c3edd70508a with current web main 0e6718cf0070a01cf6a52dcd589fad7edb47d7e8 using a forward merge. Preserved current compact addresses, rotation/tilt, PWA role icons and manifests alongside the shared Places RPC and nationwide registration. Combined both test lists without dropping either branch's checks.
- Focused evidence: shared search runtime 16, map UI 5, camera 77, Map View core 56, Map View search 10, nationwide registration 15 checks passed; PWA links/icons passed; JS syntax and diff whitespace passed. Full npm suite is still running; not certified yet.
- Latest native successor is PR #710 at 2160f30ef10d88f3f59acf86aa20b4a2ec414884; isolated worktree prepared without modifying its source. No APK build, Production migration, import or deploy in this checkpoint.
- NEXT: finish full regression on this integrated web tree, resolve its first failure, publish the forward successor, then reconcile native against the same search authority. Nationwide routing/vector data and Production Places/service-area release remain incomplete. Do not describe the apps as nationwide-ready.

## 2026-10-24 Native APK files and QueueGo Q role icons — DONE (test build/Web deploy)

- User clarified they need Android APKs. Latest successful Native Pilot run `40085133108` built Customer, Merchant and Rider debug APKs at Native source `8a9089d4fd87ab974da836cb0f3b6e61752cd027`; launcher asset-family verification passed. Artifact `12557006258` (`queuego-native-pilot-apks`) contains all three APKs; SHA-256: Customer `8a00886947e2350354d0d7c5b15375abcad83010f67152f171a01c7579578ca8`, Merchant `8acb51f3df1a40bca4b815dbdab1e6fb25359d0682dc8dbe80c8f321b37edb1f`, Rider `f803c0f31ac22bd0b719fae07f3098860063d54ec328fefff43e72ee4def6d34`.
- These are debug/test APKs, not Play Store production releases. Native icons are the established Q family: Customer Q+cutlery; Merchant Q+store; Rider Q.
- Web app icons now match the approved Customer/Shop Q artwork. PR #716 source `11a0d8efb14e082bb4176cb1a0e774bc7c0a798b`, merged `68968e74e83472119f91d7163c13b81925e6a9c2`; exact-head CI `40105477083`, main RC `40105786044`, Pages `40105786009` passed. Live 512px PNG icons and app links were verified.
- **NEXT:** owner-side install acceptance on the target Android devices; Native Play Store/release gate remains separate.

## 2026-10-24 Web PWA brand icon correction — IN PROGRESS

- Active branch `fix/web-pwa-icons-use-approved-q-20261024`, source commit `969eeb0f26a87d973f9626c1969e24b7034e82a1`, based on current Web main `2d3aa5ec203c873b69ec52e2dcd108dbd4ef688a`.
- PR #715 added Web PWA artwork that did not match the established QueueGo Q brand. Use the latest Native successor's Customer Q+cutlery and Shop Q+store SVG/512px PNG assets, with iOS touch icons. Keep Rider's approved icon.
- No Production data changed. **NEXT:** exact-head QueueGo RC, merge after success, publish Pages and verify live icons.

## 2026-10-24 Web app HTML downloads and role icons — DONE (Web source/CI/deploy)

- PR #715 source `d9020643e050033d35640aaabeb952054b74ff0c`, merged into main at `beb7438a3e36afe9991a37689660fe469b26cb32`.
- User requests direct access to downloadable HTML for Customer/Shop/Rider and bold professional icons for Customer and Shop. Existing live app entry points are `/`, `/merchant/`, `/rider/`; HTML files require internet and their QueueGo services/assets.
- Customer and Shop now have distinct bold PWA SVG icons and manifests; all three apps declare a manifest. `/apps.html` lists launch links and same-origin HTML downloads. Downloaded entry pages need internet and hosted assets/services.
- Exact-head RC #3337 / `40103741633` and main RC #3338 / `40104022905` passed. Pages #…29035 tokens truncated…physical iPhone not claimed.
- Deployment receipt: PR494 main1b224025 Pages39397596995 and RC39397597468 SUCCESS.
- NEXT: complete regression, exact hosted WebKit, merge and verify served CSS. Continue Native491 diagnostic CI separately; do not merge Web-only tree onto Native.


## 2026-10-20 Cross-stream verified checkpoint after GP mobile fix
- DONE (Web source/deployed): PR489 Rider presence keysets, PR490 page-scoped Market applicants, PR492 exact HEAD counts, PR493 official Market preview priority and PR494 selected-shop product/stock VIEW are merged. PR494 main1b224025 Pages39397596995 / RC39397597468 SUCCESS.
- DONE (GP mobile source/deployed): PR496 exactf8c3f8b6d327fed98845d6644088f898b2fb035a passed complete RC39399307537. Real whole-document mobile WebKit checks card surfaces,44px date/numeric controls and no horizontal overflow at320/390/430px. Main817fbe350acf4ba55a615251b43d49e633b77887 Pages39399766747 SUCCESS. Actual HTTPS200 HTML SHA256485ac0c4ac81853c5cd58f8cb05a11d94a410c932ca34b1f6e5768ac0e4a861c; interface.css SHA256f197f9ec9df50d7002dff16aa84ab3016448efada9dde965c8bd6f06f159ad6e match main. PR495 is superseded by496; no old implementation overlay.
- DONE (Native Market source/CI): PR491 exact64a8a2b689181d735a83699b20d0ff9a07231f20 passed Native39396673821 (JVM,3 APKs,16KB, Android launch/map/voice/system-kill recovery). Merged only into Native integrationbb9f41e6ccc99e9acd0e56744db050f4bf53182c, not Web main. Pilot APK artifact12251938112 / launch evidence12252428412. First run's Customer kill failure remains unexplained; diagnostics added without relaxing assertions.
- IN PROGRESS (financial source compatibility): Native PR497/fe3438a2046dcbd2b4f13f2fd5832d270990a129, treef56d790f394f2d8bcc13031311909eb93ad4e38a, restores credit/dispatch rule validation dropped by later Ride migration. Focused actual SQL and full clean local suite PASS; exact Native39399467533 running. Production NOT APPLIED. Preserve this Native successor; do not copy Web-only tree over native-android.
- BLOCKED (release/acceptance): real authenticated Admin/Customer/Merchant/Rider and physical iPhone/Android/GPS/road acceptance; signed AAB/Play; map HTTPS runtime hosting; full deployed migration/function reconciliation and approved payment-provider/credit-webhook/Express rollout. Source screens or emulator tests do not satisfy these. No fake balances/orders or service activation performed.
- NEXT: finish exact PR497 CI and Native integration39398702208/39398702254; merge only the green Native descendant. Continue unresolved Admin audit controls with authoritative policy/RPCs; do not enable unavailable financial/assignment controls. Whole mission remains IN PROGRESS.


## 2026-10-20 Parallel completion checkpoint
- Owner explicitly requested simultaneous completion of all backlog lanes. Independent isolated worktrees handle Native Rider, Credit/Ride/Express, Map runtime, Catalog/Laundry, Admin freeze, and three-app release evidence.
- PR508 merged44c97c04 after exact RC39420653591 SUCCESS; compact proof image/retake grid and camera normalization now preserve the existing server cap. Runtime normalization/upload scenarios added in5a34149c, actual proof/upload65/0; full regression/hosted successor CI pending.
- PR507 merged9bb6e436 preserving508/509; Pages39426694695 SUCCESS and actual HTTPS200 Admin hash23471ca18ac32835c0c2e0999846ae54c582142e22720e4b4ba51cfa194b60b9 matches. Postmerge RC39426694586 still running at checkpoint. Admin scope freezes after green; no new features.
- NEXT: finish exact regression/CI and release receipts without replacing newer descendant work. No physical/runtime/provider/Production/Play acceptance inferred from CI.


## 2026-10-21 Merchant Home cleanup / unified credit successor
- Status: IN PROGRESS (publication); source change removes the latest-orders heading, cards and unused Home slice. Orders remain accessible through existing Orders navigation; no order data is deleted.
- Source: PR525 branch work-web-credit-unified-merchant-rider-20261021, descendant of main60d5fa5a via97ace8fb. Preserves unified Merchant/Rider balance and finance-only Merchant credit access.
- Evidence: merchant-boot9 and credit-web31 PASS; git diff --check PASS. Full local regression and exact-head CI are required before merge/publication.
- Native: newest credit PR526 already has no latest-orders Home section; no duplicate Native implementation required.
- NEXT: finish full regression, exact-head RC/mobile WebKit, merge PR525 and verify successful Pages deployment plus served Merchant HTML. Native credit PR526 retains its separate Android release gate.


## 2026-10-21 Merchant Home publication receipt
- Status: DONE (Web source/test/hosting). Source59c1039f78b4896159d4d7a99a300f7e5d06054a; merge ede4914e8bc9b9aa8e0546d1efd8a98defa146ee.
- Evidence: full local TZ=Asia/Bangkok npm test EXIT0 on exact source tree9a93abdf; exact-head RC39520610148 SUCCESS including Merchant mobile WebKit; Pages39520939348 SUCCESS.
- Live Merchant HTML SHA2567133a3540e69401b0fdad4cf19a1e9897d57de5181063039480362a30d01e0cb equals tested/merged bytes. Latest-orders section and Home credit mount are absent. Existing Orders navigation and revenue/finance credit access remain. Shared Merchant/Rider Web credit shows one usable balance.
- Native credit PR526 HEAD021caf67fc422a3219c07ce2b4fba5ba3423272c: CI39520235790 IN PROGRESS at APK build; completed credit/continuous-dispatch/passenger/route-bundle race and navigation-map-runtime jobs SUCCESS. Skipped jobs are not certified.
- NEXT: verify postmerge RC39520939484 and exact Native39520235790 result; preserve latest release successor. Authenticated physical device, signing/AAB, Play Console and backend/provider activation remain separate gates. Do not repeat Home or credit implementation.


## 2026-10-21 Correct Merchant header credit removal
- Owner clarification: remove only the large Home credit card; retain the compact usable-balance badge beside the notification bell. Previous PR525 removed that badge too broadly.
- Restore existing shared mountBadge in Merchant Home header, with one unified available balance and existing revenue/finance destination. Large credit card and latest-orders list remain removed. No ledger, schema or order change.
- NEXT: run credit/merchant/source checks and full RC, publish and verify actual served header mount.


## 2026-10-21 PromptPay LIVE mission / current checkpoint
- Scope: existing Merchant/Rider credit ledger only. Public Web parent52597021; backend source021caf67 (Native PR526), integrated with public Web asfcad9069. No wallet replacement or fake credit.
- Production: queuego-credit v2 deployed with boolean-only startup readiness telemetry; queuego-credit-webhook v1 deployed with raw-body HMAC and provider retrieve. Readiness observed environment_ready=true, live_key_configured=false, webhook_signing_configured=false, live_intake_enabled=false. Required settings: OMISE_SECRET_KEY (LIVE), OMISE_WEBHOOK_SECRET, QUEUEGO_CREDIT_LIVE_ENABLED. Provider PromptPay LIVE capability/signing configuration remains unverified until those are supplied securely. No flags enabled and no real charge attempted.
- Production Admin Rider grant migration applied: same credit_accounts/credit_entries, active Admin/live-session check, integer satang, durable request UUID, account lock, actor/reason/audit. Rider Admin grants use existing cash balance because the original Rider account forbids promo balances; event source remains distinguishable in audit. No user balance was seeded or modified for testing. Anon/service ACL denied; rollback-only unauthorized call denied.
- Source tests PASS: Admin Rider20, Merchant38, Credit Edge82 (HMAC/raw-body/mode/currency/source/ref/metadata/recovery), Web37 (single balance/server pending recovery/duplicate click). Ledger59 and complete13-migration rollout chain PASS. These are isolated tests, not real bank settlement evidence.
- Web changes: same shared client; recover pending server UUID after storage loss, recheck pending via queuego-credit before authoritative summary refresh, PromptPay labels/amount/QR/status and Admin Rider form. Merchant compact header preserved; large card/latest orders stay removed.
- LIVE payment gate: BLOCKED on provider secrets/settings above. Feature flags remain off. Owner real Merchant/Rider bank payment, persistent post-login balance, and provider signed delivery are not certified.
- NEXT: finish exact Web full RC/mobile WebKit; publish and verify served bytes. Sync shared Native client only after Web source publication; build exact Native descendant. Keep payment LIVE BLOCKED until verified credentials, provider/signature/endpoints and actual successful paid charge evidence.


## 2026-10-21 Credit publication and Admin immediate refresh
- Web PR528 source22253875 merged cee5a58d; full local tests/RC39523018771/Pages39523292975 PASS. Actual shared credit and Admin credit files match tested served bytes.
- Root cause follow-up: qgAdminRpcRead caches account reads for5 seconds while direct mutation RPCs do not invalidate it. Clear the existing read cache after acknowledged grant/reversal, before reloading credit history; no financial mutation/authority changes. Rider durable-grant DOM5 and shared Credit Web37 PASS; full source RC required.
- Native current successor: PR529 HEAD2693396fa09e8432cf525a30c491f527ae53d3a5, strict descendant021caf67. Android sync uses same queuego-credit/ledger. CI39523534966 IN PROGRESS; credit, passenger, continuous-dispatch and stack SQL race jobs already SUCCESS. Do not use unpublished experimental public-Web/Native integrationfcad9069 as a source successor; no changes from that integration were published.
- Production readiness remains environment_ready=true/live_key_configured=false/webhook_signing_configured=false/live_intake_enabled=false; credit flags stay off. BLOCKED: OMISE_SECRET_KEY LIVE, OMISE_WEBHOOK_SECRET, QUEUEGO_CREDIT_LIVE_ENABLED and provider LIVE PromptPay/signing configuration.
- NEXT: publish the immediate audit refresh fix after exact RC; finish Native39523534966 compile/runtime gates and record receipts. Real bank payment and signed provider delivery remain uncertified until secure provider setup.


## 2026-10-21 PromptPay final source/build receipt (LIVE payment still BLOCKED)
- Web runtime: PR528 source22253875 -> mergecee5a58d; PR530 sourceac9c58d3 -> mergeb91d0ea8058d5a6fe2e19eade3b9f9b7619281bf. Full local Web regression EXIT0; exact RC39523018771 and39523725062 SUCCESS; postmerge RC39524163429 SUCCESS. Pages39523292975 and39524163519 SUCCESS; shared credit/Admin served bytes verified identical, including post-grant/reversal cache invalidation.
- Android active successor: PR529 HEAD2693396fa09e8432cf525a30c491f527ae53d3a5/tree69a1fb85891f31330d26c7b68a00eee394ec7cfe. Full clean local pretest/test/posttest EXIT0. Exact Native39523534966 native-pilot SUCCESS: complete regression, JVM, three APKs, 16KB/no-WebView, real emulator launch/map/voice lifecycle. Navigation-map-runtime and four required SQL race jobs SUCCESS. Skipped Express/map-display jobs are not additional certification. Native remains separate from public Web main, with same payment backend/ledger.
- Production: queuego-credit v2 and signed queuego-credit-webhook v1 deployed. Admin Rider grant RPC installed with active-Admin/live-session and immutable ledger audit; anon/service EXECUTE denied. No real user grant or bank payment was executed for evidence.
- Actual readiness remains environment_ready=true, live_key_configured=false, webhook_signing_configured=false, live_intake_enabled=false. Merchant/Rider feature flags both false. No fake key, QR, seed money, client ledger write or payment enablement.
- Browser acceptance: actual Merchant finance URL renders login, with no authenticated Merchant session available. No real-account topup, bank settlement, provider webhook delivery or post-login persistence certified.
- Mission: BLOCKED (payment-live only), NOT DONE. Required settings: OMISE_SECRET_KEY LIVE, OMISE_WEBHOOK_SECRET, QUEUEGO_CREDIT_LIVE_ENABLED and Omise LIVE PromptPay/signing configuration.
- NEXT: securely configure real LIVE provider/signing secrets; verify provider capabilities and dynamic webhook endpoint https://pkypiqhlrmzocysgeqew.supabase.co/functions/v1/queuego-credit-webhook; recheck readiness, then activate existing flags/intake and perform Owner Merchant and Rider paid20+ THB tests, duplicate/retry checks, refresh and logout/login. Do not duplicate or restart completed code.


## 2026-10-21 Verified existing Omise key is TEST (not absent)
- Owner confirmed Omise account already exists. Successful secure GitHub sign-in to Supabase verified the existing OMISE_SECRET_KEY and OMISE_PUBLIC_KEY entries were configured on11 October. Do not ask Owner to open/register Omise again.
- Root cause verified by boolean/classification-only server telemetry at2026-10-21T01:09:23Z: omise_secret_present=true, omise_secret_kind=test, outer_whitespace=false, wrapped_in_quotes=false. No secret values read, printed or copied. Earlier wording that the Omise key was absent was incorrect; the installed key is TEST.
- queuego-credit v3 logs only classification/presence flags, with unchanged authentication/payment gates. Intake and both credit feature flags remain off. No live charge or fake QR created.
- Secure Omise sign-in was attempted once; provider returned 'Request could not be completed due to an internal error'. No repeated credential submission or inferred account rejection. Automated sign-in stopped.
- NEXT: Owner completes Omise sign-in through the prepared secure browser/handoff, then configure real LIVE secret and webhook signing secret in existing Supabase project without sending values in chat; verify provider readiness/capability and signed endpoint before enabling intake/flags. All prior Web/Android green receipts remain valid for their exact source scope.


## 2026-10-21 Admin unified workspace continuation
- Owner reopens Admin scope for unified presentation and complete real-system access. Base main1f6bacbfc4b7588f5bf9ee50827483061ea928f7 contains final-freeze and visible-credit successors (verified git ancestry); no older branch overlay. Backup: backup/admin-before-unified-workspace-20261021.
- IN PROGRESS: grouped existing navigation into providers, services and finance/system; all existing destinations remain once in each menu. Shared light sidebar, readable type scale, standard page titles and44px controls reuse the existing shell and route authorities.
- Existing Laundry/Express pages read queuego_feature_enabled with p_feature only (server default time), show enabled/disabled/unknown separately and preserve paged history even when availability cannot be checked. No feature flags or balances changed.
- Production READ-ONLY: Laundry enabled=true, one active hub. Function signature includes p_at DEFAULT now(); previous main fixes avoid explicit null time. Six inspected Admin dispatch/count/notification/credit RPCs deny anon EXECUTE and allow authenticated (role checks remain server-side). This is not authenticated acceptance evidence.
- Test-harness repair: merchant-routing still expected removed revenue explanatory copy; current main uses automatic GP-credit copy. Updated the assertion to current text; no Merchant runtime changed.
- NEXT: full regression, hosted WebKit at320/390/768/1440, exact-head CI, merge then Pages byte verification. Local WebKit archive download truncated/503; hosted CI required. Authenticated real-account read/save/reopen and physical acceptance remain BLOCKED without an authorized Admin browser session. Payment provider, Ride/Express activation and physical release gates remain separate; do not claim whole-system done.

## 2026-10-21 POS future-readiness continuation
- Owner asks to grow QueueGo POS toward the POSPOS feature set for future needs. Keep shop POS separate from Admin and keep shop-side cash refunds in POS; do not add an Admin/provider refund flow or merge POS into Delivery GP.
- Existing POS covers dine-in/takeaway, QR tables, kitchen, bill/payment/history, staff roles, Delivery kitchen and printer paths. Grocery already decrements tracked stock through its existing order-item reservation trigger; do not create a duplicate grocery inventory ledger.
- PR #556 added cashier shifts: opening float, per-cashier active shift, payment-to-shift link, cash reconciliation, variance/notes, scoped recent history, and shop-cash refund outflow assigned to the shift where cash is returned. Payment/refund RPCs are authenticated and owner/role checked. It is merged at `ebdd250f60fa3d6be9bd28d294d5ecaca4f12a99`; hosted QueueGo RC run 39602602674 passed for the exact feature head. Production migration was applied and verified in the migration catalog as `20261021125213_pos_cash_register_shifts`.
- Production readback then found broad default table grants on the new tables and three missing FK-leading indexes. Production hotfix migration `20261021130147_pos_cash_shifts_acl_indexes` explicitly revokes direct table writes and anon reads, grants authenticated SELECT subject to RLS, and adds the missing indexes. Post-apply readback confirms both tables retain RLS, anon SELECT is false, authenticated SELECT is true, direct authenticated INSERT is false, and all three indexes exist.
- Web POS has a mobile-friendly `กะเงินสด` page with open/close forms, retryable current/history reads and empty/error states. POS CSS/JS asset versions advanced together. Offline sale, tax/E-tax provider, hardware certification and external bank/QR integrations are not claimed.
- Local PGlite coverage includes authorization, open/close/payment retry, cash refund reconciliation, cashier isolation, forced broad-grant revocation, authenticated read-only table grants and all three indexes. This does not prove authenticated merchant or physical till acceptance.
- Broader parity remains staged work: item-level reports, general stock/purchases and barcode workflows reusing existing product/Market/Grocery sources, loyalty/customer lookup, branches, offline queue, tax docs and hardware integrations. Do not claim the whole POSPOS feature set is implemented.

## 2026-10-21 POS inventory toggle authorization follow-up
- After PR #572 merged to main at `6050a51ab7cb06001fb4163b5ff88c890fb4950d`, reviewed Production `products_shop_update` RLS and found authenticated shop users can PATCH their own product rows. Existing migration guarded tracked stock quantity changes but did not require manager permission to enable/disable the inventory tracking owner flag (nor to insert a product with that flag set).
- Production `public.pos_allowed(text)` is a SECURITY DEFINER permission check: owner or active shop staff with the named capability. Used only read-only function definition; no user/product data read or write.
- Added successor migration `20261021233200_pos_inventory_tracking_manager_guard.sql`: the tracking guard now covers INSERT and UPDATE, requires authenticated `pos_allowed('manage_staff')` when tracking starts/is switched, preserves Grocery Master exclusion and open-order lock, and revokes direct trigger-function execution.
- Regression: `tests/pos-generic-inventory.cjs` denies unauthorized direct tracking toggle and tracked-product insertion; focused test passes 40 checks. Full `npm test` EXIT 0; exact-source RC `39638917216` passed all 12 steps; PR #573 merged to main at `ab36bfb9da66d5d4a43a83011e4a50fb08c27213`. Migration has not been applied to Production.
- NEXT: continue actual schema/trigger compatibility review for the five inventory migrations. Real manager/cashier and physical device acceptance remains blocked; do not apply Production migration or claim POS release readiness.

## 2026-10-21 POS Market stock authority isolation
- Read-only Production catalog inspection found `market_item_stock_guard()` decrements `market_products.stock_quantity` and appends `market_stock_movements`; it is the authoritative Market ledger. PR #572 generic reservation skipped only Grocery Master, so a Market-linked `products` row with generic tracking enabled could be double-decremented.
- Added `20261021233300_pos_market_inventory_owner_guard.sql`: migration preflight rejects existing tracked Market overlap; product toggle and Market mapping triggers lock/check `products` so ownership cannot be assigned concurrently; remaps lock both products in stable order and deletes serialize on the old product; generic order-item reservation rechecks Market mapping after row lock and leaves it to the existing Market trigger.
- Test `tests/pos-generic-inventory.cjs` simulates Market stock and a legacy overlap. Production RLS is enabled on `market_products` without authenticated SELECT policies, so `qg_inventory_tracking_guard()` is SECURITY DEFINER with fixed search path to see the mapping while the existing `pos_allowed` check reads caller identity. The regression runs migrations in timestamp order and simulates authenticated RLS. Focused inventory 47 PASS, adjustment UI 9 PASS, full `npm test` EXIT 0, diff check PASS.
- PR #574 source has been strengthened to lock both products in stable order during remap and serialize delete. Focused inventory test 47 PASS; current local full suite is rerunning. Exact-source hosted RC must be rerun for the final head. Previous runs on superseded trees do not count for current release gate. No Production migration/data write.
- NEXT: finish exact-source RC, then recheck latest main, open PRs, reviews and successor before merge. Continue schema/trigger compatibility review. Do not activate POS stock without authorized cashier acceptance.


## 2026-10-21 POS Market inventory post-merge checkpoint
- PR #574 merged to main as `2d0c6b58a45689585dc7653bd18bcf89dfd1e4c1` after exact-source QueueGo RC `39643279380` passed all 12 steps. GitHub Pages build/deploy `39643901620` succeeded on the same merge SHA.
- Browser runtime readback could not be completed because the browser environment disconnected. No Production migration/data write was made. Production migration history ends at `20261021133330`; `products.inventory_stock_tracking` is absent until prerequisite migration 330, so overlap preflight cannot be queried before ordered migration application.
- NEXT: continue schema/ACL/RLS/trigger-order/forward-recovery review. Keep Production activation blocked on authorized cashier/device acceptance. QueueGo/POS remain NOT DONE.


## 2026-10-21 POS numeric order quantity compatibility
- Production read-only schema: `order_items.quantity numeric`; `market_products.stock_quantity numeric`; Market relation is composite FK `(product_id,shop_id) → products(id,shop_id)`. Market and Grocery order-item stock triggers are SECURITY DEFINER.
- Identified regression fixture mismatch: POS inventory test had modeled item quantity as integer. PR #576 changed it to numeric and covers fractional generic rejection plus fractional Market stock movement without generic stock mutation. Exact RC `39647073978` passed; merged as `a4f12dd39b751e7e05a2d37b54e47863d477f391`; post-merge RC `39647725266` passed. No Production mutation.


## 2026-10-21 POS numeric quantity compatibility — merged
- Production read-only schema confirmed numeric `order_items.quantity` and `market_products.stock_quantity`, composite Market product/shop FK, and SECURITY DEFINER Market/Grocery stock triggers.
- PR #576 updates the inventory PGlite fixture to numeric; fractional generic stock quantities reject, while Market fractional stock changes only Market's ledger. Exact RC `39647073978` passed all 12 steps; merged to main as `a4f12dd39b751e7e05a2d37b54e47863d477f391`; post-merge main RC `39647725266` passed; Pages deploy `39647725023` succeeded.
- No Production DDL/data mutation. Production migration history ends at `20261021133330` and `products.inventory_stock_tracking` is absent. NEXT: continue ordered schema/trigger/ACL/recovery review; keep real cashier/device acceptance and controlled migration gates open. QueueGo/POS remain NOT DONE.


## 2026-10-21 POS migration compatibility preflight
- Read-only Production migration catalog ends at `20261021133330`; POS cash movement migration `20261021211709` and inventory chain `20261021211800`, `20261021223000`, `20261021233000`, `20261021233100`, `20261021233200`, `20261021233300` are absent. No DDL or data mutation.
- Read-only table/trigger catalog confirms current Grocery and Market order-item stock owners remain installed and new generic reservation/adjustment triggers are absent. Market products RLS is enabled; authenticated SELECT grant does not yield rows without a policy, so the fixed-search-path SECURITY DEFINER owner guard is necessary for internal mapping checks. Market overlap preflight can run only after 330 introduces `products.inventory_stock_tracking`.
- PR #577 merged `e70961d5b70fa7f84519fbebf473659603e35132`; exact PR RC `39648478732` passed. Main RC `39649126036` failed once on Admin WebKit title-size assertion line 69, then the exact failed job rerun passed all steps; Pages deployment `39649125931` succeeded. Record the intermittent failure for future browser-gate hardening.
- NEXT: continue controlled read-only review; do not apply migrations until authorized cashier/device acceptance. After approval, apply in timestamp order, run the overlap preflight, read back ACL/RLS/triggers and run authenticated sale/cancel/refund/adjustment flow. QueueGo/POS NOT DONE.


## Post-merge receipt — 2026-10-22
- PR #578 merged at `cc036ee001bf23425d055977f8330e3753749743`. Exact PR RC `39650817495` passed all 12 required stages. The PR stabilizes the existing Admin WebKit route assertion by waiting for the rendered heading, with no runtime UI change.
- Main push RC `39694314231` passed all stages on the merge SHA, including npm test, Admin WebKit boot/layout, Merchant mobile WebKit, Map Lab gestures, QueueGo Map search and Grocery mobile/tablet rendering. Pages deployment `39694313643` succeeded on the same SHA. Main ref verified at `cc036ee001bf23425d055977f8330e3753749743`.
- PR #578's change is test stabilization and documentation; Pages success is recorded as deployment evidence, not a claim of end-user UI behavior change. The prior main RC failure on #577 remains recorded as a separate earlier attempt.
- Production database remains unmodified. POS feature migrations remain unapplied; continue authorized cashier/device acceptance and controlled migration gates. QueueGo/POS are **NOT DONE**.


## POS ambiguous bill session-scope guard — 2026-10-22
- Read current main `6acd48ef3c130cc1c6b7f4c0958afcc228920414`, no newer POS successor was open. PR #580 guards the ambiguous bill retry with its captured shop and cashier identity; identity mismatch drops the tab-scoped pending request before any order RPC. Regression covers session change after the request is loaded.
- PR #580 exact RC `39695677982` passed all 12 required stages and merged as `fbdf63707a5eba1b9bf703891330c7b132e6bb54`. Post-merge main RC `39696051611` passed all stages. Pages deployment `39696050699` succeeded on the merge SHA.
- This recovers an ambiguous online create request safely; it is not an offline sale queue. POS offline sale/outbox/conflict/reconciliation remains unimplemented and unaudited. Production database remains unmodified; cash/inventory migrations and authorized cashier/device acceptance gates remain open. QueueGo/POS are **NOT DONE**.


## Latest main successor receipt — 2026-10-22
- PR #581 merged at `c740e9321ec5e3d1fb2d6acafc382180e7166121` after its exact-head QueueGo RC passed. Its immediate push RC `39696877230` was cancelled when main advanced; the descendant main `a71131aa0027b0616260ce6881ef708e99e9e214` added Admin exclusions for POS DINE_IN/TAKEAWAY orders in Admin order reads, count KPI and GP totals.
- Successor main RC `39697139447` passed all required stages, and Pages deployment `39697139101` succeeded on the current main SHA. The earlier cancellation is preserved as evidence; no failure was hidden.
- Current main therefore includes #580's cashier/shop-scoped ambiguous bill retry guard and the Admin POS-order reporting exclusion. Production remains unmodified. POS feature migrations remain unapplied, physical cashier/device acceptance is not claimed, and a durable offline-sale queue remains unimplemented. QueueGo/POS **NOT DONE**.


## POS offline recovery discovery — 2026-10-22
- Current source blocks offline sale writes. Ambiguous online bill creation and cash movement use tab-scoped idempotent retries; #580 added actor/shop protection for bill replay. These are not durable offline sale queues.
- Reviewed current official Square and Shopify POS offline documentation. Both distinguish pending offline work from server-accepted state and expose permission, risk, limits, recovery, or unsupported-operation boundaries. Research and the recommended QueueGo Phase 1 are in `docs/POS-OFFLINE-RECOVERY.md`.
- Recommended next implementation: durable, identity-scoped offline cart drafts that require server price/stock/permission validation and cashier review before online submission. Do not mark as paid, send to kitchen, or reserve stock while disconnected. Actual offline completed sales require owner decisions about payment, multi-terminal inventory conflict, limits, shift/accounting, receipts and customer recovery.
- No Production migration or data change. QueueGo/POS remain **NOT DONE**.


## 2026-10-22 verified continuation checkpoint: Admin cleanup and POS offline recovery
- Current main is `aeedb1df2ef4654ee68ed26b25b4f34a01e441de`.
- PR #585 documents POS offline recovery. Exact RC `39698519445`, main RC `39698920070`, and Pages deploy `39698919956` passed; merge `d67f8dd8f79bcc991c447376cdd838988c816884`.
- PR #584 removes the retired Admin GP/slip workflow and its loader while preserving GP deduction business logic. Exact RC `39699366405` passed on `9e9202bf3b688a816eef41cd3fe2eacd0e852562`; merge `aeedb1df2ef4654ee68ed26b25b4f34a01e441de`; descendant main RC `39699765279` and Pages deploy `39699764713` passed.
- The #584 Admin WebKit failure was a test fixture defect: legacy HTML was served with current section-loader/runtime assets. The harness now serves each baseline path from one commit; exact PR and main browser checks pass.
- Next: implement durable, shop/actor/device-scoped offline cart drafts. Keep the UI state explicitly Not submitted; after reconnect require current identity, permissions, shift, product/options, price, availability and stock validation plus cashier conflict review. No payment, kitchen, stock reservation, final receipt, or sale report while offline.
- Production migrations/data and real cashier/device acceptance remain gated. QueueGo/POS are NOT DONE.


## 2026-10-22 POS offline draft implementation checkpoint
- Current exact main remains `44094f6500f9a5075e3c781992e66aa3263e1f5c`; main RC `39700482606` and Pages deploy `39700482101` passed.
- Source inspection found `pos_edit_bill` appends lines without idempotency. Safe multi-line offline draft submission needs one atomic server RPC with a stable draft payload/request ID and authoritative price/option validation; the existing options RPC is idempotent per line but does not make multiple calls atomic.
- The required Supabase skill package was unavailable through `skills.read` in this runtime. No Postgres migration/RPC was written or applied. Recheck and read the skill before editing database source. Continue safe UI/store work only if it does not claim successful submission.
- Offline draft design and owner business-policy gates remain in `docs/POS-OFFLINE-RECOVERY.md`. QueueGo/POS remain NOT DONE.


## 2026-10-22 POS Kitchen shop-category gate

- Web POS reads `shop_profiles.public_category` (metadata fallback). The Kitchen screen and kitchen note/actions are available only to `food` and `cafe`; Grocery, Market and other categories show bills for direct checkout instead. Unknown/offline category state fails closed and hides Kitchen.
- Android Merchant uses the same category rule. Both clients keep the existing order, payment, cashier permission and cash-shift flow.
- Additive source migration guards kitchen transitions by shop category and permits payment without READY/SERVED only for non-kitchen categories, with existing status validation, shift association, payment ledger and function ACLs retained. PGlite behavior covers retail direct checkout and restaurant kitchen gating.
- This is source/CI work only. Do not apply the migration to Production until the POS release gate, authorized cashier acceptance and real device flow pass; Production schema/data remain unchanged.

## 2026-10-22 POS / Delivery separation and cancellation correction
- Owner reiterates POS storefront and Delivery are separate. Remove Delivery queries/actions/Kitchen tickets, setup tab, GP/Delivery report cards and history filter from POS. Retain food/cafe-only POS kitchen and non-food direct payment from existing PR595. Delivery continues in its existing Merchant order screen.
- Read-only Production audit: 5 POS bills, 0 nonzero GP/rate, 0 credit-GP-required bills, 0 GP credit holds. The existing order-shape CHECK enforces POS delivery_fee/gp_rate/gp_amount=0 and no rider/customer; no financial data rewrite is needed. Root misleading report: pos_owner_dashboard includes Delivery GP and bill count. Forward migration scopes that API to paid/completed POS DINE_IN/TAKEAWAY only.
- Separate Delivery policy: merchant may cancel after rider accepts only before preparation. UI guards canonical/legacy status aliases and preparation/ready timestamps. Forward migration patches the existing row-locked transition, preserves Market Trip/audit/notification/cash guards/ACLs, accepts legacy assigned only without preparation/ready timestamps, and rejects preparing/ready. No POS cancellation rule is changed.
- Local focused runtime/SQL tests added. No Production migration/deployment or authenticated live cancellation has been performed at this checkpoint; exact CI and controlled deployment remain required.

- Narrow Web hotfix is based on current main68fdb52d; it carries existing Kitchen rules from PR595 and these fixes. Offline draft source stays in PR595 pending its own release gates.

- Delivery cancellation boundary also runs in an INVOKER row trigger for direct shop UPDATE, because the existing cash-order guard permitted preparing/ready cancellation. It excludes POS and Ride; direct trigger execution is revoked from public/anon/authenticated.


## 2026-10-22 POS context hotfix deployment receipt
- PR598 merged as 15e7bd0726458a189df5fc85fc6827541ebccb9b; exact head4311be71 passed both hosted Web CI runs39740434026/39740439972. Pages39742256442 succeeded.
- Served merchant index blob84dfce7ac3f84e6804444f376a43c493015bf299 and POS script bloba326dd1c79e47e85023c14e4bb237c662b2a1446 match source.
- Food/Cafe retain storefront Kitchen; Grocery/Market no Kitchen. POS excludes Delivery and GP reports.
- Production applied kitchen/report/cancellation migrations at versions20261022073639/20261022073650/20261022073806. Repository filenames aligned with actual migration history to prevent duplicate future application.
- Cancellation retains Rider-assigned eligibility only before preparation/ready timestamps. Existing private transition ACL and public cashier/dashboard ACL preserved; direct merchant cancellation guard trigger verified. No business records mutated for verification.
- Android PR596 remains a separate build gate; no new APK acceptance claim. Offline PR595 must incorporate current main before release so older mixed POS/Delivery code does not return.


## 2026-10-22 offline successor reconciliation
- PR595 source reconciled with deployed main42e81f57, including actual Production migration filenames. Retains POS-only queries/history/reports and category-only Kitchen; no Delivery setup/actions or GP restored. Offline cache uses the reduced POS-only snapshot. Both offline and separation runtime checks pass.
- Offline draft remains distinct from a completed offline sale and is pending its own migration/deployment gates. Live Kitchen/separation hotfix is already deployed via PR598.


## 2026-10-22 offline backend deployment
- Exact Web successor0aed635c passed hosted RC39743999528; full local regression passed. Additional isolated pricing/draft tests46 passed using actual Production pos_edit_bill definition, preserving real bill identity/edit-state guards.
- Authorized live rollout: applied pos_menu_option_pricing20261022080039 then pos_offline_draft_submission20261022080048. Repository migration filenames aligned to actual versions; SQL unchanged. Both RPCs require authenticated POS receive_order/shop permission, receipts have RLS and no direct client grants, anonymous function execution denied. Readback: existing POS bills5, both receipt tables0; no fake sale/payment/cancellation created.
- Backend ready; Web publication and authenticated cashier acceptance remain separate receipts. Existing Kitchen/POS/Delivery separation stays live.


## 2026-10-22 latest-main POS regression continuation
- Fetched current repository `chatchairins-source/QueuGo` main at `1e5b54b64c946aacc37b140d71fe7f919b4d6536` (merge #611); reviewed the 100 most recently updated open PRs and POS-related branches. No open POS-specific PR is ahead of this baseline. The checkout was clean on latest main before this test correction.
- Full `npm test` first stopped in `tests/pos-product-codes.cjs`: current HTML linked POS CSS (`20261022-surfaces8`) and printer CSS (`20261022-light2`), while the assertion required the prior `20261022-pos-mobile1` cache token. The JavaScript bundle remains on its existing token and is linked. Updated asset assertions to verify each asset link without pinning a cache token; no runtime, business, or database behavior changed.
- Focused barcode/SKU SQL test passed 31 checks. Full `npm test` then exited 0 on this exact source checkout, including POS SKU scan, modifier pricing, offline draft submission/replay, cashier shifts, kitchen capability, Delivery/GP separation, and inventory guards.
- Read-only QueueTech Production catalog verification found the base POS tables/RPCs, cash shifts, menu option pricing, offline-draft submission, POS report separation, Food/Cafe kitchen guard and 10% Delivery markup migrations are present. The current RPC catalog does not include the source SKU/barcode save/lookup or POS cash-movement RPCs; `products.inventory_stock_tracking` and the generic inventory/adjustment/Market-owner migrations are absent. Production `pos_staff` and `pos_register_shifts` are empty. Do not activate barcode, cash-movement, or inventory flows until their source migrations are compatibility-reviewed and safely rolled out; the old source menu-option migration is superseded by the deployed `20261022080039` version and must not be applied twice.
- This checkpoint made no Production DDL/write, order/payment creation, browser publication, or physical device action. Release Gate remains OPEN for authenticated cashier and real device/tablet flows, receipt/printer verification, migration compatibility/rollout, and Production/browser readback. QueueGo/POS remain NOT DONE.


## 2026-10-22 POS latest-main continuation after #613
- Re-fetched `main` at `56a5c251920ce3a471e8aa3418ff24b0af4411f0`. PR #613's test-only change is merged; exact merge-main RC run `39758464905` and Pages deploy run `39758462798` both completed successfully. No open POS successor PR is newer. Named POS/Native branches checked are substantially divergent; do not merge them wholesale.
- Release review found a Grocery/Market Kitchen-role UI leak: the staff editor prompt always offered `KITCHEN`, even though the invite form already hid it for non-Food/Cafe. Updated the role editor to derive its choices from shop capability and reject an injected Kitchen invite selection before calling an RPC. Regression assertions and an isolated Market runtime check pass; no backend authority is claimed by this UI guard.
- Required backend follow-up: the deployed `pos_set_staff_role` and `pos_create_role_invite` must reject `KITCHEN` for non-Food/Cafe, and `pos_join_shop` must not accept a stale/incompatible Kitchen invite after shop category changes. The category migration currently only guards kitchen bill transitions and payment; it does not alter those role RPCs. Add an additive, compatibility-reviewed migration after the required Supabase skill is available; do not treat CSS/client checks as backend enforcement.
- Full `npm test` passed after this UI regression fix; the added Market runtime path passed 78 POS lifecycle checks, including rejecting the Kitchen role before any role RPC. Production schema/data have not changed. QueueGo/POS remain NOT DONE.


## 2026-10-22 POS backend Kitchen role capability guard
- Fetched `main` at `5bbc78ca82b0598faa7170026d856c96d5aaf130` after PR #614. No open POS pull request was found. Reviewed POS/native successor branch heads; the large successor branches have divergent histories and contain unrelated application changes, so none was merged wholesale. The current main Actions lookup reported no PR-triggered runs for this merge SHA.
- Read the live Supabase migration catalog and `pg_proc` definitions before editing. Production already has `shop_profiles.public_category/metadata`, the three existing role RPCs and `pos_allowed`; no new table/function is needed. There are currently zero POS staff and zero unused Kitchen invites. No Production data was changed.
- Added migration `20261022103505_pos_kitchen_staff_capability_guard.sql`, replacing only the established four POS functions. Kitchen permissions now require Food/Cafe even for an owner or a legacy Kitchen-role row; Kitchen invites, joining a stale invite after category change, and role assignment are rejected on retail categories. Existing security-definer ownership and execute ACLs are preserved by `CREATE OR REPLACE`.
- Added isolated PGlite coverage for Food/Market permissions, invite creation, staff role assignment and stale invite redemption. Both POS category tests passed (23 and 11 checks); the full `npm test` suite exited successfully and `git diff --check` passed. Migration is not yet deployed; PR/CI and Production readback remain required. QueueGo/POS remain NOT DONE.


## 2026-10-22 Production POS capability and cash-movement deployment
- PR #615 passed exact RC run `39764778696` (npm tests, Admin/Merchant mobile WebKit, Map Lab gestures/search and Grocery mobile/tablet) and merged as `7572146400f44bf66c96aca5ae5f84264fe4241b`.
- Applied Kitchen role capability migration version `20261022105255`; readback confirmed all four existing functions retain SECURITY DEFINER and authenticated EXECUTE while anonymous EXECUTE remains false. The live category source is `shop_profiles.public_category` with metadata fallback; no POS staff or unused Kitchen invites were present.
- Production already contained `pos_register_cash_events` with the refund-only schema and authenticated SELECT guard, but not `event_type`, `idempotency_key` or `pos_record_cash_movement`. Applied the merged source migration; Production recorded `20261022105630_pos_cash_register_movements`. Readback verified columns, RPC signature, fixed search path/security definer, authenticated-only execute and zero cash-event rows. No sale, payment, refund, drawer movement or staff data was created.
- Security/performance advisor counts remain at their preflight levels (21 security lint findings, 18 unindexed-FK findings); the migrations added no tables or foreign keys. Live cashier and physical drawer acceptance remain unverified. Product Code/SKU and generic inventory migration chains remain unapplied. QueueGo/POS are NOT DONE.


## 2026-10-22 POS Product Code audit preflight
- Re-fetched current main `4d93ad0f6540aa9f1b27c070cc8340a447f9f913`, checked open POS PRs and the SKU successor branch. No open successor PR was newer; the branch is older and has no relevant source diff.
- Production lacks the POS Product Code migration, table and RPCs. Existing `products` has the storefront `price` and `pos_price` fields used by the code lookup. Existing `audit_logs` is owned by postgres, RLS-enabled but not FORCE RLS; privileged writes remain within authenticated, fixed-search-path SECURITY DEFINER functions.
- Hardened existing Product Code save/remove RPCs to log actor, shop, product, code type and code in the same transaction. A same-payload retry returns the existing row without a duplicate audit event. Focused PGlite registry and UI tests passed (35 and 20 checks), followed by full local `npm test` and `git diff --check`. This migration has not been applied to Production.
- Next: exact-head CI, merge, apply source migration, verify grants/RLS/audit behavior and align the migration filename with the Supabase version actually recorded. No fake products or transactions. QueueGo/POS remain NOT DONE.


## 2026-10-22 POS Product Code audit and Production rollout
- PR #617 passed exact QueueGo RC `39769241578` and merged at `30865060c4238ecbaf2b2ece83a108caeab3b454`. Production applied source registry/audit migration as `20261022113556_pos_product_code_registry`.
- Post-deploy readback: zero code rows, RLS enabled, no direct anon/authenticated table grants, four SECURITY DEFINER RPCs with fixed search paths and authenticated-only EXECUTE; lookup reads `coalesce(pos_price,price)` and has no GP/Delivery markup reference. Save/remove write audit_logs in the same transaction; no fake product, order or payment was made.
- Production advisor identified missing child-side product_id/created_by indexes. PR #618 added both indexes with PGlite tests; exact RC `39772099278` passed and merge SHA is `bc8bdc173a8b798e84dee09833b76caf8b546614`. Applied as `20261022114328_pos_product_code_fk_indexes`; readback confirmed both. The remaining unused-index notice is expected while the registry is empty.
- NEXT: align both migration filenames with Production versions, then proceed through the remaining POS inventory and authenticated cashier/device gates. QueueGo/POS remain NOT DONE.


## 2026-11-20 P0 real PostgreSQL concurrency proof

- Added tests/rider-offer-deadline-postgres.cjs and an isolated pinned PostgreSQL17.6 CI service alongside existing PGlite gates. Local real PostgreSQL17.6 passed 30 checks using three sessions: simultaneous cron, claim/terminal lock commit and rollback, no resurrection/spam/attempt121, role ACLs and transactional DDL rollback. Added migration-file workflow path filters. See docs/P0-DISPATCH-POSTGRES-20261120.md.
- Scope is synthetic dispatch/locking proof; live financial terminalization, backup/restore and Production deployment remain incomplete. No Production writes or readiness-percentage certification.


## 2026-11-20 POS tax derived-total update guard

- Based on Integration `51f60f52a30c0e07e9cd179fad8625351c4a779e`. Reproduced isolated source defect: UPDATE of only pos_tax_amount=50,total_amount=150 on a 100+7 exclusive-tax fixture was accepted because the column-specific tax trigger did not fire. Existing integrity CHECK accepted the forged pair. This does not establish live client privileges or a Production exploit.
- Extend existing tax snapshot trigger UPDATE columns to total_amount,pos_taxable_base,pos_tax_amount so the server recomputes derived tax/base/total from immutable bill snapshots and line net. Preserve existing RPC, RLS/ACL, legacy bill handling, Delivery rules and tax settings.
- Added isolated runtime negative tests for forged exclusive total and inclusive tax split, plus base-only update; initial regression failed 150 != 107, then full tax fixture passed after correction. No Production writes or migrations applied. Exact-head CI, independent current Production schema/trigger compatibility, authorized rollout, receipt/refund/settlement acceptance remain required.


## 2026-11-20 POS numeric special-value rejection

- Continued on #1342 source after owner requested sustained bug fixing. Reproduced that PostgreSQL numeric NaN could create a synthetic POS bill even though comparison CHECKs passed; negative assertion initially failed with Missing expected rejection. This is source/isolation evidence, not a claim about live privileges or deployment.
- Existing POS tax trigger now rejects NaN/Infinity/-Infinity in subtotal, discount and incoming total before any tax-disabled/legacy early return or arithmetic. Failed updates roll back; finite VAT calculations remain unchanged. Added actual-SQL nonfinite insert/update cases and rollback total/discount assertions. No Production DDL/DML or funds changed. Exact latest CI required; older PR CI is not certification for this addition.
## 2026-11-20 Dispatch financial preflight timeout alignment

- Based on Integration `51f60f52a30c0e07e9cd179fad8625351c4a779e`. The read-only financial preflight hardcoded 30 minutes while dispatcher/highwater honors Admin orderTimeout. Align with finite 1–1440 minute config and 30 minute fallback; report configured_timeout_minutes and overdue_at_configured_timeout. This changes diagnostic output, not cancellation authority. Deadline comparison includes the exact boundary.
- Added actual-SQL PGlite execution regression (48 checks): configured timeout, invalid config fallback, each financial/stock/offer blocker, unknown identity/status/timestamps and read-only transaction enforcement. CI now watches and executes the operational SQL; previous negative fixture duplicated its predicate and could miss drift.
- No Production writes, migrations, cancellations, cash unlock, refunds, stock changes or deployment. P0 #1268 stays OPEN/NO-GO. Exact-head CI and review remain required before integration; backup/restore, financial terminalization and authorized stranded-order resolution remain outstanding.

## 2026-11-21 Correct stale Native Play map and signing preparation

- Current Play readiness still described Longdo maps and Google-Maps-only Rider navigation; its source test required the obsolete Longdo sharing answer. Reconcile the technical draft with current shared MapLibre/OSM tiles, Supabase address RPC and Valhalla offline provider, linking exact Integration73f9d572 sources.
- Keep conservative sharing draft and final AAB/network/provider review pending; do not infer zero collection/sharing from offline capabilities or library presence. Official Play Data Safety guidance still requires actual SDK/app transfer review. No final legal/Console classification or privacy-policy publication is claimed.
- Update signing/Firebase input status to the observed 2026-11-21 preflight: inputs validate, while the three backup secrets remain missing. Input validation is not a signed artifact or physical push certificate. Keep all Production/P0/restore/physical/Play release gates.

## 2026-11-22 Current API35 viewport readiness regression

- Current #1409 source add3fa024 has real routing run44997785595 PASS, Installed Country44997785651 PASS, Export44997785737 PASS, Native44997785638 PASS and POS44997785663 PASS. Customer44997785665 passed API26/30/33 but API35 job137132449888 failed its actual GL pixel assertion (3 colors). Keep the release blocked; no rerun without a fix and no older matrix substituted.
- The picker cached readiness after its first detailed frame until app recenter. Camera gestures, later incomplete rendering and foreground/surface changes could retain that stale readiness. Invalidate the viewport snapshot generation/readiness on camera movement, partial-frame transition, resize and pause; require a new detailed GL snapshot before reporting ready. Retain/remove camera listener with the existing MapView lifecycle. This addresses the observed readiness race; API35 recovery is still unproven until new runtime CI.
- Strengthen the real Android camera test to observe readiness revocation/recovery for programmatic recenter and manual pan without turning either into a delivery selection. Keep all six runtime tests, thirty picker cycles and geographic pixel/edge thresholds unchanged. Retain on-device failing PNG/metrics even when instrumentation fails.
- No Production migration/payment/order mutation, main promotion, signed release or physical-device acceptance. Merchant Push candidate review is deferred while this actual failing release gate is repaired.

## 2026-11-22 Merchant notification tap identity

- Reviewed older #1203 without importing its 102 unique commits. Its wider audience/empty-reference policy does not match the current backend generic broadcast payload. Keep those old branches open; this narrow fix preserves current payload/session/auth behavior.
- Existing Merchant foreground/data service used Java String hashCode for both PendingIntent requestCode and notification id; actual Android token matching ignores extras. Known Aa/BB hash collisions can therefore share/update a tap target. Use an account-scoped, length-prefixed full SHA256 Intent data URI plus the same full Notification tag; retain reference/type extras and legacy empty-reference messages. Missing message and reference ids use UUID rather than clock-based identity.
- Add three JVM behavior tests and a real Android PendingIntent negative control (old colliding messages share a token) plus positive controls for distinct messages, account switches and deterministic deduplication. Invoke this instrumentation alongside the existing real backend background-FCM test; both must pass. This fixes the Native service path, not an untested claim about Firebase system-generated background tap behavior. No fake FCM delivery, order mutation or physical-device certification.
- Source/push/session contracts pass locally; new Kotlin/JVM and Android runtime acceptance are pending exact-head CI. Depends on #1409 viewport/offline source; do not merge before those required runtime gates pass.
- Camera recenter runtime assertion compares the invalidation counter with its pre-action baseline so an earlier lifecycle invalidation cannot satisfy the new movement assertion.

## 2026-11-22 Merchant late refresh versus logout/account switch

- Current Integration35c61d975 includes #1412 tested tree93cf2589; new Integration acceptance is separate (POS45009343298 passed137/137 on both engines).
- Found unconditional save in Merchant FCM validation callback. A callback after logout/switch could repopulate or overwrite the encrypted local role session. SecureRoleSessionStore now synchronizes save/load/clear and compare-and-save on the same per-app/role monitor across UI/service instances. saveIfCurrent requires the original stored session and same principal/session id, so stale refresh cannot overwrite newer token rotation, a cleared session or another login.
- Merchant sync checks current ownership before any device/Firebase work and after asynchronous Firebase token retrieval; onNewToken uses compare-and-save and checks current validated ownership before subscribing. Preserve existing backend session-binding policy, payloads, role/status guards and token rotation. Other call sites retain their APIs; this does not claim all app callbacks are converted.
- New Android instrumentation uses actual Keystore/AES/preferences in a unique QA namespace: negative control reproduces former unconditional-save resurrection; new controls reject cleared/wrong/newer sessions, allow valid rotation, and race independent UI/service instances against clear or new login20 times. It also invokes the real sync path with a stale principal and expects rejection before Firebase. Never clears the real authenticated shop session, sends fake FCM, or mutates backend/order data. Run alongside real background FCM and PendingIntent tests (three Merchant tests mandatory).
- Local source500/push/session contracts and YAML/diff checks pass; Kotlin and real Android race acceptance remain pending new exact-head CI. No Production DDL/DML, main promotion, signed AAB or physical certification.
- Current-session comparisons also bind stored account status; an active UI snapshot cannot override or subscribe after a same-token suspended-status update. Real storage instrumentation covers this transition.

## 2026-11-22 Observed API26 transitive Maven metadata failure

- #1414 source7577d2d8 matrix45010053500 passed API30/33/35 but API26 job137170255792 never reached instrumentation: Maven Central429 for kotlinx-coroutines-test1.9.0 transitively disabled its repository. Recovery correctly stopped because that exact observed coordinate was not recognized. No rerun or Android bypass.
- Add only this observed metadata coordinate to the existing bounded recovery set, with exact canonical POM identity validation and unchanged Gradle tasks/dependency versions. Preserve unknown/mixed compile/test failure rejection,403 rejection and long Retry-After stop. Two new regression tests failed before the fix; all16 Python tests now pass, along with Customer Maven and offline14 contracts. New source must rerun actual runtime acceptance.
- Converge the independently prepared backup snapshot/financial-table acceptance from #1415 into this forward release candidate by merge ancestry. Keep newer full-source CI separate from the earlier partial19-table PostgreSQL proof and failed API26 build.

## 2026-12-04 Exercise an encrypted restore into PostgreSQL and local Storage (#1444, #1659)

- The existing synthetic native release evidence workflow now dumps a disposable PostgreSQL dataset into an encrypted archive containing a synthetic Storage object. It removes original inputs, decrypts and verifies the archive, restores the extracted SQL to a fresh database, and uploads and downloads the extracted object using the actual local Supabase Storage API. Inventory comparison and one-row loss detection retain their existing release regression coverage.
- The evidence workflow uses generated local credentials and synthetic data only. Its exact-head result is pending. No Production export, restore, migration or workflow dispatch.

## 2026-12-04 Reconcile encrypted artifact restore with current main (#1444)

- Carry forward the reviewed workflow changes from #1048 on current main without restoring legacy release files or weakening COPY-derived inventory and local Storage guards. The backup export and encryption happen before restore. The original plaintext source is removed, both restores consume the extracted archive, and upload follows verification.
- Verify relative checksums from inside the export directory. Executed the exact workflow shell steps through encrypted creation, original plaintext removal, decryption and input verification with synthetic data. The backup CI remains manual; no Production workflow was dispatched, no Production backup was taken, and no hosted restore is claimed.

## 2026-11-22 Backup restore must reject even one missing row

- Reproduced a release-gate defect with the actual compare-inventory CLI: losing one/two restored order/Auth rows passed the former difference<=2 tolerance. New negative regression failed against old code before the fix. Counts previously compared a post-dump live query with restore; legitimate ongoing writes made those different snapshots.
- Derive authoritative expectations by streaming the actual pg_dump text-COPY data file, including empty tables and escaped rows. Require every critical table exactly once and reject truncated/unsupported/duplicate/missing COPY sections without logging row data. Keep any post-dump live observation separately labelled, checksummed dump expectations, and require exact equality for every critical restored count. No tolerated order loss.
- Extend existing release-evidence CI with a pinned disposable PostgreSQL17.6 job: real pg_dump schema/COPY to a separate restored database, escaped Unicode/text roundtrip, live growth after dump still matching its original snapshot, then one deleted restored order must fail. This uses synthetic local service data only; strict pinned-container identity, no remote URL, Production mutation or credentials. Do not confuse this with the still-blocked full Production encrypted backup/restore drill.
- Local actual CLI malformed/exact-count regression496 checks and COPY parser/restore controls pass; YAML/action pinning122 and syntax/diff checks pass. Hosted PostgreSQL acceptance pending new exact-head CI. Official Supabase backup/restore guidance reviewed: https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore and https://supabase.com/docs/guides/self-hosting/restore-from-platform. Current CLI documentation includes Auth users in data dump; no claim that those are omitted.
- Backup secrets, full Production restore, migration SQL-body reconciliation and approved financial rollout remain required. No migration history edits, main promotion, signed AAB or Play submission.
- Follow-up read-only catalog review confirmed15 additional P0/financial tables omitted from inventory acceptance: payments, till cash/shift records, merchant/rider cash/refunds, cash locks, stock reservations/movements, active/history offers and qg_private credit accounts/entries/holds/topups. Require all34 critical COPY/count tables; synthetic PG fixture covers them too. This adds completeness checks without reading live row contents or claiming financial-value/JWT/full-schema parity. New exact-head acceptance must replace the earlier19-table proof.

## 2026-11-22 Actual Rider FCM retry-window evidence

- Current Integration35c61d975 matrix/Native/export/RC/PG/dispatch gates passed, but authenticated45009347720 capture137168083037 failed real Rider FCM90s wait. Merchant FCM/identity passed. Do not mark Integration fully green or reuse abdd2677's older push pass. Retained Rider instrumentation confirms no received matching notification within its deadline.
- Read-only Backend trace in10:12–10:15 UTC: three queuego-push requests HTTP200, one Rider native push_test outbox job eventually sent/HTTP200 after2 attempts, created10:13:23.473869 and retry_at10:17:04.06217. Live qg_finish_push bodyMD5 e12b0f7f29f42501e1659c0023b0e4b2 confirms30*2^attempts delay; one active minute push cron. Atattempt2 the inferred successful finish is approximately10:15:04, versus test failure10:14:54. FCM acceptance is NOT device receipt; first transient failure cause is not retained in last-status row. No Production DML/RPC retry was executed by this investigation.
- Fix acceptance/diagnostics to cover one configured60s retry plus minute cron/transport inside180s total, keeping90s fast-window latency explicitly reported. Require backend receipt ok/new notification id/not rateLimited and actual matching Android notification; never pass on HTTP200 alone. Retain per-role source-bound Boolean/timing JSON and payload-free QA logcat even on instrumentation failure. No offer TTL/deadline, dispatch policy, backend retry policy or production notification sender is changed.
- Return existing test endpoint response to instrumentation while current UI callers may ignore it; Merchant tests retain real FCM plus PendingIntent/Keystore race controls. This is not a claim that delayed delivery meets a production latency SLA. New exact-source runtime proof remains required.

## 2026-12-11 Keep Merchant review results visible after an Admin refresh error

- Approval, request changes, and rejection now distinguish a failed write from a failed reload after the write succeeds. Local regression covers each of the three actions with a successful write, write failure, reload failure, and render failure. Live QueueGo-Testing review is still pending.
- (2026-12-12 icon follow-up) Exact source tests passed on the approved icon patch: `tests/native-android-source.cjs` 500 checks and `tests/native-launcher-assets.cjs` 147 checks. APK build/device validation still depends on the existing Android workflow; do not claim runtime rendering from these local checks.

## 2026-12-15 Testing pilot cash timeout stock composition

- Restored the existing inventory trigger functions and guards in Testing only. The nine-source stock catalog check passes. Composed the existing reviewed stock-return helpers with the current private cash timeout function using exact source and anchor guards. No order or payment rows were manually changed.
- The executable Testing-only composition is in `tools/qa/pilot-timeout-stock-composition.testing.sql`. Production remains read-only. Catalog and ACL readback passed. A real 600-second order, stock restoration, cash closure and customer notification still require observed end-to-end evidence. The existing pilot enrollment is limited to dedicated shops.
