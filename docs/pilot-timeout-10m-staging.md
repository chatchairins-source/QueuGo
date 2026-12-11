# #1268: immutable 10-minute Pilot acceptance on Staging

Do not run against Production. QueueGo-Testing is NOT a restored Production clone. Run with dedicated synthetic accounts/products and isolated test inventory, actual app checkout, no real customer/payment, no external notifications or real fund transfer. The read-only observer requires a private owner-only directory outside the repo and a TLS-verified queuego_testing_readonly libpq service. No identifiers or snapshot outputs in CI/chat/repo. Use a new folder for each drill.

Preflight: Python 3.11+ psycopg 3, then:
```sh
python3 ops/pilot-private/pilot-timeout-staging-acceptance.py --private-dir /private/queuego/timeout-001 preflight
```

It fails if enrollment, immutable deadline, claim, cash terminalizer or composed tick are missing; also checks actual active cron and excludes standalone legacy dispatch jobs. Resolve missing reviewed source in a separate Staging deployment only after #1444 private diff. No automatic migration replay.

Create six distinct synthetic orders through real app flows. Store only their IDs locally in mode-0600 synthetic-orders.json (keys cash, transfer_unpaid, transfer_paid, stock, claim_wins, timeout_wins). Test synthetic paid transfer only through an authorized sandbox; never fabricate a real captured payment. Capture with --phase before/after/repeat, near the 599/600/601 second boundary, with repeat at least two 5s ticks later. Keep per-case timestamps. Prefer independently timed captures in one private drill directory: add `--scenario cash` (or the relevant scenario key) to each of the three capture commands for that order. Repeat for all six; `verify` assembles all 18 files and rejects mixed batch/individual captures or missing scenarios. Keep the same `synthetic-orders.json` throughout. Batch capture remains available only if all six deadlines can be synchronized. A claim-wins case must capture before actual claim, then hold/commit before the immutable deadline. For timeout-wins, allow real cron to lock and commit first, race the actual authenticated Rider RPC on a second connection and confirm it rejects. Record independent transaction ordering and both terminal states privately. No fake SQL update of status to make a test pass.

Acceptance cases:
- 599 seconds: still eligible; offer expiry clipped to deadline; valid claim allowed.
- 600 seconds and later: no new offer or accepted claim; cron terminalizes within the next scheduled tick (observe scheduler, not a manual status write).
- Cash pending: order/payment/delivery close exactly once; no fake completion.
- Transfer pending: cancel pending payment; captured transfer: preserve captured evidence and prove an authorized refund/ledger compensation or explicit reviewed refund-pending state; never erase a paid payment.
- Reserved inventory: release and return exact quantity exactly once, no duplicate restock.
- Claim vs timeout: separate real sessions, both lock-order outcomes, no double assignment/settlement, no repeated notifications; verify both attempts via private logs.
- Admin 15/30 configuration changed before and after enrollment: enrolled Pilot stays at 600 seconds; legacy rules are not evidence of Pilot success.
- Repeated real cron ticks: no offer/notification resurrection; verify no outstanding offer.
- Customer/Merchant/Rider terminal UI and POS non-regression must be verified separately on apps.

Existing source tests already contain an immutable 10-minute deadline test, a composed cash/offer/claim test, and a separate cash race test. Their older 15/30-minute cases are legacy regression only. Crucially, existing composed tests deliberately preserve paid and reserved orders rather than refund/restock them. This is a blocker for the requested full acceptance, not evidence of success. The observer checks real row outcomes but deliberately returns BLOCKED until paid-transfer ledger verification and actual concurrency evidence are implemented/reviewed. Do not mark #1268 fixed based on this script or a legacy CI result.

Command: python3 ops/pilot-private/pilot-timeout-staging-acceptance.py --private-dir /private/queuego/timeout-001 capture --phase before (then after, repeat); finally use verify. No raw outputs leave private storage.
