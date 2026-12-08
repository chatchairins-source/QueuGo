# Private age backup and isolated restore (not CI)

Use this script only on an owner-controlled machine, on a private encrypted disk with outbound network access restricted (restore cluster must have no external network/worker/cron). Do not upload dump, identity, credentials or inventory to the public repo, CI, or chat. No backup execution is claimed.

Prerequisites: pg_dump/pg_restore matching the Production server major version, age, Python 3.11+ and psycopg 3, owner-only local pg_service.conf + pgpass, the age recipient and a separately safeguarded private identity. Production service queuego_production_readonly must use the direct db.pkypiqhlrmzocysgeqew.supabase.co endpoint with TLS verify-full, a read-only credential able to dump every required table (RLS bypass for complete counts), not a write-enabled service role. Staging service queuego_staging_restore must point to a NEW empty local database named queuego_restore_<label> on an isolated Unix-socket PostgreSQL cluster with compatible extensions and prerequisite roles. Do not use the shared QueueGo-Testing database, enable external notification/cron workers, or expose production customer data to testers. The private directory must exist, mode 0700, outside the checkout.

Commands (substitute local placeholders; no secrets in CLI):
```sh
python3 ops/pilot-private/age-backup-restore.py --private-dir /private/queuego --label drill-001 backup --recipient AGE_PUBLIC_RECIPIENT
python3 ops/pilot-private/age-backup-restore.py --private-dir /private/queuego --label drill-001 restore --identity /private/keys/age.key --confirm-isolated OFFLINE-DISPOSABLE-STAGING
```

Inventory uses existing ops/backup-inventory.sql within the same exported read-only snapshot as pg_dump. Missing tables fail closed. Both the dump and source inventory are streamed through authenticated age encryption; the private manifest binds ciphertext SHA-256. Restore is transactional and compares the exact inventory (including orders, payments, cash/credit, stock and dispatch) without outputting counts. Restore report stays on private disk. The script does not back up Supabase Storage object contents or cluster globals, and is not complete Supabase disaster recovery; existing storage/roles/restore gates remain mandatory. Full database restore may fail on incompatible Supabase managed schemas/extensions; provision a compatible private isolated cluster before claiming success. Do not substitute a live row count taken after the dump. A failed restore/compare is not a pass; use a fresh staging database for each drill.
