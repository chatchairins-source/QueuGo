# QueueGo shop-managed delivery — backend contract

**Status:** isolated source/CI candidate only. This migration has not been applied to Supabase Production and no live order, payment, rider, or settlement record was changed.

## Design

- Reuses the existing public.users, public.rider_profiles, Queue Rider account and Rider app. A shop invites an already-registered active Rider by phone; it does not recruit or create a second Rider account.
- public.shop_rider_memberships is one shop/Rider relationship with pending, accepted, rejected, and revoked states. The same row represents the invitation and accepted membership; there is no second invitation table. Thai local 0xxxxxxxxx and country-code +66xxxxxxxxx phone formats are canonicalized before matching, so a shop links an existing Rider account rather than creating a new one.
- Follows the active Laundry shop-managed order-ownership and transition pattern without changing Laundry's hub/job tables or central Rider dispatch. The active Laundry flow is shop-staff-managed; its legacy `laundry_rider_invites` and platform-Rider invite endpoints are retired and hub-scoped, so they are not reused for food/grocery delivery. QueueGo Delivery uses one canonical `shop_rider_memberships` relationship while reusing existing Queue Rider accounts and the existing Rider app—no second Rider profile, recruitment system, or delivery app.
- orders.delivery_assignment_source defaults to central; only the new shop RPC changes an eligible order to merchant. POS, Market Trip, route-bundle, Ride, and non-food/grocery orders are excluded. The owning shop must have shop_profiles.delivery_enabled=true; both unassigned-order RLS and the assignment RPC enforce the existing POS Delivery opt-in.
- A shop may select any number of its own eligible searching_rider orders. Clients split the selection into idempotent, atomic RPC chunks of at most 500 orders; 500 is a transport limit per transaction, not a business maximum. `merchant_rider.max_batch_orders` defaults to 500 (per RPC), while `merchant_rider.max_active_orders` defaults to 500 and is configurable above 500 to match actual store/Rider capacity. The Rider profile is locked during each assignment; active work from another shop or central dispatch blocks mixing queues. The existing Rider service-preference trigger remains authoritative: the Rider must have selected the order's food/grocery service. The Rider's existing order state machine remains authoritative.
- Revocation blocks new assignments. A `last_revoked_at` boundary keeps orders assigned before revocation visible to that Rider until completion, but hides any assignment timestamped after revocation. Re-invitation reuses the same membership row without reopening post-revocation assignments.
- When a central-dispatch order transitions atomically from `searching_rider`/`central` to `rider_assigned`/`merchant`, a narrow AFTER trigger deletes only that order's outstanding central Rider offer rows in the same transaction. This prevents a stale offer from lingering until the next dispatcher poll; unrelated central offers and the existing central claim/dispatch path are unchanged.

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
- Shop-managed assignment requires every order to carry its own 10% GP snapshot (`gp_rate=10`, `gp_amount=round(subtotal*10/110,2)`, matching the existing `orders_set_gp()` formula). A batch never aggregates GP; a non-10% snapshot is rejected before assignment.
- Store-funded free delivery is accepted only before payment settlement and only while any existing payment row is still `pending`. It sets the customer delivery fee to zero, subtracts only that fee from the order total and pending payment amount, preserves the original per-order Rider payout in rider_delivery_payout, and records the subsidy on that order. The migration pins the reviewed cash order/payment/delivery guard definitions and fails closed if their source hashes have drifted.
- The existing `shop_profiles` row owns the persistent policy: opt-in enabled flag, minimum order subtotal (default 0), and optional maximum Rider subsidy per order (null means no configured cap). The two authenticated settings RPCs are shop-scoped; a trigger rejects direct table writes. The assignment trigger enforces the policy for every order, so a client cannot bypass the minimum or subsidy cap by calling the batch RPC directly. Disabling the policy blocks new store-funded free-delivery assignments but does not rewrite already-assigned order snapshots.
- The subsidy is an order snapshot, not a settlement/ledger entry. No real financial settlement is implemented or executed.
- The existing Production `orders_set_gp_trg` / `orders_set_gp()` trigger remains the only GP snapshot authority. Do not add a second QueueGo Delivery GP trigger: a parallel trigger can override the existing historical-proportion update behavior and the passenger-ride GP exclusion. Assignment does not change subtotal, gp_rate, or gp_amount; each order retains its own GP snapshot and the batch receipt prevents duplicate assignment side effects. Regression fixtures load the canonical Production trigger body and assert that no delivery-only GP trigger is installed.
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
