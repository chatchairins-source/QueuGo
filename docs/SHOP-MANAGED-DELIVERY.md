# QueueGo shop-managed delivery — backend contract

**Status:** isolated source/CI candidate only. This migration has not been applied to Supabase Production and no live order, payment, rider, or settlement record was changed.

## Design

- Reuses the existing public.users, public.rider_profiles, Queue Rider account and Rider app. A shop invites an already-registered active Rider by phone; it does not recruit or create a second Rider account.
- public.shop_rider_memberships is one shop/Rider relationship with pending, accepted, rejected, and revoked states. The same row represents the invitation and accepted membership; there is no second invitation table. Thai local 0xxxxxxxxx and country-code +66xxxxxxxxx phone formats are canonicalized before matching, so a shop links an existing Rider account rather than creating a new one.
- Follows the active Laundry shop-managed order-ownership and transition pattern without changing Laundry's hub/job tables or central Rider dispatch. The active Laundry flow is shop-staff-managed; its legacy `laundry_rider_invites` and platform-Rider invite endpoints are retired and hub-scoped, so they are not reused for food/grocery delivery. QueueGo Delivery uses one canonical `shop_rider_memberships` relationship while reusing existing Queue Rider accounts and the existing Rider app—no second Rider profile, recruitment system, or delivery app.
- orders.delivery_assignment_source defaults to central; only the new shop RPC changes an eligible order to merchant. POS, Market Trip, route-bundle, Ride, and non-food/grocery orders are excluded. The owning shop must have shop_profiles.delivery_enabled=true; both unassigned-order RLS and the assignment RPC enforce the existing POS Delivery opt-in.
- A shop may select any number of its own eligible searching_rider orders. Clients split the selection into idempotent, atomic RPC chunks of at most 500 orders; 500 is a transport limit per transaction, not a business maximum. `merchant_rider.max_batch_orders` defaults to 500 (per RPC), while `merchant_rider.max_active_orders` defaults to 500 and is configurable above 500 to match actual store/Rider capacity. The Rider profile is locked during each assignment; active work from another shop or central dispatch blocks mixing queues. The existing Rider service-preference trigger remains authoritative: the Rider must have selected the order's food/grocery service. The Rider's existing order state machine remains authoritative.
- Revocation blocks new assignments. A `last_revoked_at` boundary keeps orders assigned before revocation visible to that Rider until completion, but hides any assignment timestamped after revocation. Re-invitation reuses the same membership row without reopening post-revocation assignments.
- When a central-dispatch order transitions atomically from `searching_rider`/`central` to `rider_assigned`/`merchant`, the existing narrow AFTER trigger deletes only that order's outstanding central Rider offer rows and the exact matching `มีงานใหม่` notifications for live and previously expired/declined offer recipients in the same transaction. The merchant-assignment notification is inserted afterward; unrelated order notifications, other central offers, and the existing central claim/dispatch path remain unchanged.

## RPC contract

| RPC | Caller | Purpose |
|---|---|---|
| qg_shop_invite_rider(text) | active shop | Invite one existing active Rider by phone |
| qg_shop_rider_memberships() | active shop | Read the caller's own shop roster, including shop-scoped active-order count, configured capacity, and remaining slots |
| qg_rider_shop_invitations() | active Rider | Read invitations addressed to that Rider |
| qg_rider_shop_invitation_action(uuid,boolean) | invited Rider | Accept or reject; same-decision retries are idempotent |
| qg_shop_revoke_rider(uuid) | active shop | Revoke future assignment permission |
| qg_shop_delivery_settings() | active shop | Read the current shop's persistent free-delivery policy |
| qg_shop_update_delivery_settings(boolean,numeric,numeric) | active shop owner | Enable/disable store-funded free delivery, set a minimum subtotal and an optional per-order Rider-subsidy cap |
| qg_shop_assign_orders(uuid,uuid,uuid[],boolean) | active shop | Idempotently assign 1..500 own orders per transaction; clients chunk larger selections, with no business maximum |

All RPCs are SECURITY DEFINER with a fixed search path, authenticated-only execution, and actor/role checks. The shop roster RPC adds `active_order_count`, `max_active_orders`, and `remaining_active_capacity` for each Rider membership. Counts include only that shop's own active merchant assignments; central and other-shop queue counts are never exposed. The assignment RPC remains authoritative and rejects a Rider with active work outside the current shop-managed queue. Direct client INSERT/UPDATE/DELETE on the membership table is revoked. Membership SELECT RLS is limited to the owning shop, the associated Rider, or an active admin. The existing `orders_rider_select` policy is narrowed so merchant-source orders require the caller's Rider profile and a matching shop/Rider membership row; central assignments remain visible through the original rider_id rule. Each merchant assignment snapshots the exact `accepted_at` membership epoch on the order. RLS keeps pre-revocation assignments visible through the revocation timestamp, permits new assignments only when their snapshot matches the current accepted epoch, and keeps any stale assignment from the revoked gap hidden even after the Rider accepts a later invitation. New assignments still require accepted status and lock the membership row. The same unassigned-order predicate is added to `order_items`, `deliveries`, and `payments`, so a shop can inspect only its own QueueGo Delivery order details after a Rider accepts.

## Pricing and GP

- Normal merchant assignment does not change delivery_fee, total_amount, POS storefront pricing, gp_rate, or gp_amount.
- New `QUEUEGO_DELIVERY` orders receive a fixed 10% GP snapshot on the gross merchandise subtotal at INSERT through the existing canonical `orders_set_gp()` trigger (`gp_rate=10`, `gp_amount=round(subtotal*10/100,2)`). The owner-approved example is THB 150 merchandise subtotal -> THB 15 GP on that order. This is calculated per order, never deferred or aggregated by batch, and is independent of shop-specific effective-rate overrides or the global GP feature switch. POS/other channels retain `effective_gp_rate_at()` behavior; passenger rides and `DINE_IN`/`TAKEAWAY` remain zero. The migration pins the exact reviewed live function hashes and preserves its single-trigger ACL.
- Store-funded free delivery is accepted only before payment settlement and only while any existing payment row is still `pending`. It sets the customer delivery fee to zero, subtracts only that fee from the order total and pending payment amount, preserves the original per-order Rider payout in rider_delivery_payout, and records the subsidy on that order. The migration pins the reviewed cash order/payment/delivery guard definitions and fails closed if their source hashes have drifted.
- The existing `shop_profiles` row owns the persistent policy: opt-in enabled flag, minimum order subtotal (default 0), and optional maximum Rider subsidy per order (null means no configured cap). The two authenticated settings RPCs are shop-scoped; a trigger rejects direct table writes. The assignment trigger enforces the policy for every order, so a client cannot bypass the minimum or subsidy cap by calling the batch RPC directly. Disabling the policy blocks new store-funded free-delivery assignments but does not rewrite already-assigned order snapshots.
- The subsidy is an order snapshot, not a settlement/ledger entry. No real financial settlement is implemented or executed.
- The existing Production `orders_set_gp_trg` / `orders_set_gp()` trigger remains the only GP snapshot authority. The fixed-10% migration replaces that same function only after exact source-hash, ACL, and single-enabled-trigger preflight; it does not add a trigger. Existing order GP snapshots are never rewritten, and subtotal updates preserve each order's historical GP proportion. Shop-managed assignment still validates each order's own 10% snapshot and the batch receipt prevents duplicate side effects. Regression fixtures set `effective_gp_rate_at()` to zero to prove new QueueGo Delivery orders still receive 10%, while retaining the passenger-ride exclusion and historical-proportion behavior.
- Rider Web now uses the preserved rider_delivery_payout when merchant_delivery_funded=true. Native Queue Rider already parses rider_delivery_payout before delivery_fee.

## Important client integration still required

The Merchant Web/POS and Native Merchant Compose clients call the same canonical settings, invite/roster/revoke/batch RPCs. Both paginate unassigned and assigned orders under existing shop-scoped RLS, accept an uncapped merchant selection, and split large assignments into retry-safe 500-order RPC chunks. The existing Queue Rider profile surfaces qg_rider_shop_invitations() and calls qg_rider_shop_invitation_action(); it paginates the authenticated Rider's own merchant-assigned queue. The main delivery queue remains the existing sequential five-row window; after an order is completed, the next assigned order is refreshed into that queue. A batch is queued work, not simultaneous navigation routes; this feature does not change Route Bundle caps or claim multi-stop route optimization.

## Verification and release boundaries

tests/shop-managed-delivery.cjs executes the migration against synthetic PGlite identities/orders and the reviewed cash-guard snapshots. It checks shop and Rider RLS, POS Delivery opt-in enforcement, order-item/delivery/payment detail isolation, actor isolation, invitation acceptance/revocation/re-invitation, revoked-gap assignment rejection, per-order membership-epoch visibility, a 25-order batch above the former 20-order UI cap, configurable active capacity, cross-shop ownership, central-flow preservation, cash-order/payment/delivery guard integration, pending-only free delivery, Rider payout, per-order GP preservation, and idempotent replay. It is wired into npm test. The PGlite test skips only the live-source hash preflight; it still executes and exercises the replacement guard bodies.

Production remains gated by P0 #1268 and migration-body reconciliation #1444. PR #1072 is already merged; its merge is not a substitute for those open Production gates. This feature must not block safe test AAB production or weaken Play-testing isolation. No public launch is authorized by this source change.


## Re-invitation isolation

Migration `20261201005000_shop_rider_membership_epoch_rls.sql` adds the per-order `merchant_rider_membership_accepted_at` snapshot. The assignment trigger stamps it from the locked canonical membership row. On re-invitation, a new acceptance receives a new epoch: assignments from the prior accepted epoch remain visible for completion, new assignments are visible under the new epoch, and rows stamped during a revoked gap remain hidden even if their `rider_assigned_at` value is later than the revocation timestamp. This avoids relying on a mutable/future-prone order timestamp alone.

## Rider-owned shop roster

The Queue Rider profile reads shop display names and all of the authenticated Rider's own membership states through `qg_rider_shop_memberships()`. The RPC returns only shop id/name, membership status, and the acceptance/revocation timestamps needed to retain labels for already-assigned work. It does not grant Riders broader `shop_profiles` SELECT access or direct membership writes. The existing membership RLS and order RLS remain authoritative.


## Customer checkout store-funded delivery integration — 2026-12-01

Migrations `20261201080000_queuego_delivery_checkout_quote_preview.sql` and `20261201090000_queuego_delivery_checkout_integration.sql` connect the saved shop-owned policy to the existing QueueGo Delivery cash-checkout path.

The authenticated `queuego_quote_cash_order(uuid,jsonb,double precision,double precision)` recomputes subtotal from currently available delivery products, validates the existing service-area route, and returns the authoritative customer delivery fee, full per-order store subsidy, preserved Rider payout, minimum and subsidy-cap eligibility. A cap below the full base Rider fee is ineligible; partial discounts are not implied. Its response is now `quote_mode=checkout_authoritative` and `checkout_integrated=true`.

The existing `queuego_place_cash_order_core` uses the same private policy helper and recomputes every value server-side. It creates the normal order/payment/delivery records through the existing cash-checkout path, applies zero customer delivery fee only when the saved shop policy qualifies, snapshots the full base fee as the per-order store subsidy, and preserves Rider payout. It accepts either the legacy base-fee or the authoritative customer-fee input only after recomputing the policy. Pending-payment idempotency/replay is preserved. The existing shop assignment RPC also enforces the same minimum/cap for assignment-time subsidy and preserves checkout-funded snapshots.

This does not create a second checkout, order, delivery or settlement path. The canonical GP trigger remains the sole authority at 10% of each QueueGo Delivery order's gross merchandise subtotal; POS/other channels retain their existing effective-rate behavior, and central Rider dispatch remains in place. No settlement/ledger entry is created.

The Customer Native/Web checkout UI still needs a separate client change to call the authoritative quote RPC and display the customer fee/subsidy before confirmation. Until that client presentation and a hosted isolated Customer → Merchant → Rider E2E pass, do not claim the customer-facing free-delivery experience is fully delivered or publicly advertise it. This migration has been applied only to QueueGo-Testing ledger version `20261201072714`; Production remains untouched.


## Checkout-funded assignment guard correction — 2026-12-01

A rollback-only hosted PostgreSQL probe also confirmed that the central dispatcher left its exact `มีงานใหม่` notification after the live offer row was deleted. The follow-up `20261201104640_shop_managed_assignment_clears_stale_central_offer_notifications.sql` replaces only the existing cleanup function and removes the matching notification for live and historical offer recipients while preserving unrelated order notifications. Applied to QueueGo-Testing as migration version `20261201104640`; Production remains untouched. The first hosted/PGlite checkout integration exposed a real transition gap: the canonical `qg_shop_assign_orders` already preserved a subsidy snapshot created at checkout, but the existing `queuego_guard_cash_order()` still required the old order to be unfunded. The follow-up migration `20261201103238_queuego_checkout_funded_assignment_guard.sql` pins the exact live guard, assignment and snapshot-guard hashes, then replaces only that existing trigger function. It allows the accepted shop Rider transition only when the pre-funded order, zero customer fee, unchanged total, pending payment amount, store subsidy and Rider payout all remain identical. It adds no trigger, does not reapply the subsidy, and keeps the trigger function non-callable by anon/authenticated/service_role. The regression now executes the follow-up guard before testing checkout-funded assignment after the shop disables the promotion.


## Legacy shop-delivery snapshot retirement

The canonical shop-managed path uses `orders.delivery_assignment_source` and the per-order snapshots on `orders`; idempotent batch replay uses `qg_merchant_action_receipts`. It does not read or write the older `shop_delivery_assignments` snapshot table or call the legacy `queuego_shop_delivery_*` RPCs.

A forward-only retirement migration now enables RLS on that legacy table when present and revokes table privileges plus EXECUTE on the three legacy RPCs from PUBLIC, anon, authenticated, and service_role. It deliberately does not DROP, TRUNCATE, DELETE, or rewrite legacy rows. The isolated QueueGo-Testing project currently retains 20 legacy snapshot rows; read-only inspection confirmed the old RPCs and table have no application/service-role grants. Production read-only inspection confirmed that the legacy table and RPCs are absent there. The table is retained as non-authoritative audit residue until any separate retention/disposal review; it is not a second active delivery system.

## Native Merchant current-shop scope guard — 2026-12-01

The existing Native Merchant `MerchantApi.loadShop()` selects the newest non-archived shop profile. The earlier shop-managed delivery RPCs resolved the earliest active profile. Until the backend RPCs share one canonical current-shop rule, the Native delivery screen must not combine a selected shop's orders with another shop's Rider roster or delivery settings.

The Native screen now calls the existing read-only `qg_shop_delivery_settings()` RPC first and compares its returned `shop_id` with the currently open `MerchantShop.id`. A mismatch clears the displayed delivery state and disables invitation, revocation, policy, capacity and assignment controls. The API repeats the check before every write and before each idempotent batch chunk; a scope change detected mid-session fails closed.

This is a temporary safety boundary, not a substitute for backend multi-profile support. Before enabling shop-managed delivery for merchants with multiple active shop profiles, all `qg_shop_*` RPCs must resolve the same canonical newest active profile as `MerchantApi.loadShop()`, with a PGlite regression covering two active profiles owned by one merchant. Single-profile owners continue through the existing canonical flow. No new membership, assignment or settlement system is introduced.

## Multiple active shop profiles

Native Merchant and all seven shop-managed delivery RPCs resolve the same current profile: the newest non-archived shop, with descending shop UUID as a deterministic tie-break when creation timestamps are equal. The selected profile must itself be active; the backend must not silently fall back to an older active shop if the newest non-archived profile is pending or inactive. Invitation, roster, revocation, capacity, delivery settings and batch assignment must never resolve different shops for the same authenticated Merchant. Native Merchant retains its fail-closed shop-scope comparison as defense in depth. The forward migration `20261201120000_shop_managed_delivery_current_shop_selection.sql` is covered by isolated PGlite tests for two active profiles with identical timestamps and a newer pending profile; it is source-only and must not be applied to Production until migration reconciliation #1444 is approved.


## Native checkout presentation status — 2026-12-08 PR #1702

The earlier statement above that the Customer Native checkout UI still needs a separate client change is historical and is superseded by the current Native integration branch `integration/merchant-native-on-main-20261208`, PR #1702. That branch adds the Customer API quote call and checkout presentation, with `CustomerCheckoutRpcContractTest.kt`; it also adds Merchant Compose delivery management and Queue Rider invitation/membership surfaces. Exact-head CI for PR head `2058d6119832e5e958f5a6ae21d9614e4cb20243` passed the five recorded workflows: Backend Environment/Debug Builds, RC Tests, Rider Authenticated Review, Thailand Routing, and Customer P0 Runtime Matrix.

These results establish source presence and the named CI runs only. They do not establish a hosted end-to-end Customer → Merchant → Rider test, hosted two-shop/two-Rider RLS isolation, revocation/re-invitation behavior against the isolated hosted database, or signed Play artifacts. Keep PR #1702 in draft until those hosted checks and release checks are independently evidenced. Production remains NO-GO under #1268 and #1444; no Production migration or financial settlement is authorized by this documentation update.


## Repository source reconciliation — 2026-12-09

A read-only GitHub source audit was performed against the integration branch at
`3a5d23c8165116286e0198b3f77214ae52ab98a2`.

The following claims in this contract are **not currently backed by matching
tracked source files at the paths named here**:

- `supabase/migrations/20261201005000_shop_rider_membership_epoch_rls.sql`
- `tests/shop-managed-delivery.cjs`

The exact migration path returns GitHub Contents API 404. The exact test path
also returns 404. The checked `package.json` test script does not reference
`tests/shop-managed-delivery.cjs`, and does not contain the migration filename.
The tracked `supabase/migrations` directory listing did not contain a
shop-managed delivery migration with the referenced 20261201005000 name.

This finding does **not** prove that equivalent SQL was never applied to the
isolated QueueGo-Testing project, nor that no equivalent implementation exists
under another filename or outside this repository. It does mean that this
repository cannot currently provide reproducible source-level evidence for the
specific migration and regression suite cited by this document.

Until the canonical SQL source and tests are recovered and committed:

- Treat membership/RLS, invitation/revocation epoch isolation, batch assignment,
  store-funded subsidy guards, and per-order GP idempotency as **unverified from
  repository source**.
- Do not generate a replacement migration from this prose contract or apply
  anything to Supabase Production.
- Reconcile the isolated project's migration ledger and retrieve the exact
  migration bodies read-only; verify digests before adding source files.
- Add the recovered regression suite to the actual `npm test` chain and prove
  it runs against synthetic PGlite identities/orders.
- Keep the existing central Rider dispatch, Laundry workflow, POS pricing and
  existing GP trigger semantics unchanged unless a reviewed migration proves
  an additive, safe modification is required.

This audit note is a documentation correction only. It does not claim a backend
implementation, hosted RLS pass, migration application, or financial settlement.
