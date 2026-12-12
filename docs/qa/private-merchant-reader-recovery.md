# Private Merchant order-reader recovery — operator handoff

Scope: restore the existing function only; do not substitute a new implementation. Do not run against Production or expose raw SQL, account records or credentials in GitHub, CI, or chat.

Prerequisite: successful encrypted Production backup and a separately restored, local PostgreSQL instance. Never connect the staging helper to Production via a local tunnel. Keep the decrypted archive and all derived SQL in private local storage, outside Git. The expected original reader SHA-256 is a40b9b02a6309c6b58203064edd25ac1ca536ba60f4bc13eb0abc4b681fe25f7.

From the reviewed source checkout, with the isolated restore on loopback port 54322:

```sh
umask 077
mkdir -m 700 "$HOME/queuego-reader-private"
python3 scripts/stage_merchant_order_reader.py "$HOME/queuego-reader-private" --port 54322
python3 scripts/prepare_merchant_reader_rehearsal.py "$HOME/queuego-reader-private" installed ops/testing/pilot-merchant-order-reader-review-only.sql
```

The second command requires an independently prepared **separate local disposable target** that lacks the reader but already has the reviewed Pilot columns and inactive enrollment. The source restore, which contains the reader, is not that target. Review the resulting private rollback-only SQL and run it only on that disposable target using a verified local connection. Suppress raw SQL and error details from shared logs. The script only composes SQL; it does not run the rehearsal or authorize a hosted installation.

After verifying the rollback-only rehearsal, review shop-scoped visibility, JSON shape, ACL and both enrolled/non-enrolled cases. Hosted Testing installation and real authenticated three-role acceptance are separate approval gates. Never run this patch alone when the original function is absent. No Production write or release certification is authorized by this toolkit.
