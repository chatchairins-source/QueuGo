# QueueGo shop-managed delivery — backend contract

**Status:** isolated source/CI candidate only. This migration has not been applied to Supabase Production and no live order, payment, rider, or settlement record was changed.

## Design

- Reuses the existing public.users, public.rider_profiles, Queue Rider account and Rider app. A shop invites an already-registered active Rider by phone; it does not recruit or create a second Rider account.
- public.shop_rider_memberships is one shop/Rider relationship with pending, accepted, rejected, and revoked states. The same row represents the invitation and accepted membership; there is no second invitation table.
- The state transition follows the existing Laundry shop-managed invite/accept pattern. Laundry's existing hub/job tables and central Rider dispatch are not rewritten.
- orders.delivery_assignment_source defaults to central; only the new shop RPC changes an eligible order to merchant. POS, Market Trip, route-bundle, Ride, and non-food/grocery orders are excluded.
- A shop may assign 1–20 of its own searching_rider orders to one accepted Rider in one transaction. The Rider is locked during assignment; active work from another shop or central dispatch blocks mixing queues. The existing Rider service-preference trigger remains authoritative: the Rider must have selected the order's food/grocery service. The Rider's existing order state machine remains authoritative.
- Revocation blocks new assignments. Already-assigned work remains visible to the assigned Rider so a revocation cannot strand a live delivery; re-invitation reuses the same membership row.

## RPC contract

| RPC | Caller | Purpose |
|---|---|---|
| qg_shop_invite_rider(text) | active shop | Invite one existing active Rider by phone |
| qg_shop_rider_memberships() | active shop | Read the caller's own shop roster |
| qg_rider_shop_invitations() | active Rider | Read invitations addressed to that Rider |
| qg_rider_shop_invitation_action(uuid,boolean) | invited Rider | Accept or reject; same-decision retries are idempotent |
| qg_shop_revoke_rider(uuid) | active shop | Revoke future assignment permission |
| qg_shop_assign_orders(uuid,uuid,uuid[],boolean) | active shop | Idempotently assign 1–20 own orders to an accepted Rider |

All RPCs are SECURITY DEFINER with a fixed search path, authenticated-only execution, and actor/role checks. Direct client INSERT/UPDATE/DELETE on the membership table is revoked. Membership SELECT RLS is limited to the owning shop, the associated Rider, or an active admin. An additive orders SELECT policy exposes merchant-source rows only when rider_id belongs to the caller's Rider profile and a shop/Rider membership row exists; the membership status is deliberately not used for reads so an already-assigned job stays visible during revocation or re-invitation. New assignments still require accepted status.

## Pricing and GP

- Normal merchant assignment does not change delivery_fee, total_amount, POS storefront pricing, gp_rate, or gp_amount.
- Store-funded free delivery is accepted only before payment settlement. It sets the customer delivery fee to zero, subtracts only that fee from the order total and any pending payment amount, preserves the original per-order Rider payout in rider_delivery_payout, and records the subsidy on that order.
- The subsidy is an order snapshot, not a settlement/ledger entry. No real financial settlement is implemented or executed.
- The existing orders_set_gp() trigger remains authoritative. Assignment does not change subtotal, gp_rate, or gp_amount; each order retains its own GP snapshot and the batch receipt prevents duplicate assignment side effects.
- Rider Web now uses the preserved rider_delivery_payout when merchant_delivery_funded=true. Native Queue Rider already parses rider_delivery_payout before delivery_fee.

## Important client integration still required

This backend PR does not add Merchant UI controls or Rider invitation screens. The Merchant client must call the invite/roster/revoke/batch RPCs, and the existing Queue Rider client must surface qg_rider_shop_invitations() and call qg_rider_shop_invitation_action(). The current native Rider snapshot processes the current job sequentially (its existing active-order query is limited to five rows); this backend's 20-order batch is a queued assignment, not twenty simultaneous navigation routes. Do not describe it as multi-stop route optimization.

## Verification and release boundaries

tests/shop-managed-delivery.cjs executes the migration against synthetic PGlite identities/orders and checks membership RLS, actor isolation, invitation acceptance/revocation, batch limits, order ownership, central transition guard, pending-only free delivery, Rider payout, per-order GP preservation, and idempotent replay. It is wired into npm test.

Production remains gated by P0 #1268 and migration-body reconciliation #1444. PR #1072 is already merged; its merge is not a substitute for those open Production gates. This feature must not block safe test AAB production or weaken Play-testing isolation. No public launch is authorized by this source change.
