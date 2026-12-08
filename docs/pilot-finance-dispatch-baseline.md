# #1444: narrow Production catalog baseline, not historical replay

Run on an owner-controlled machine only, with the same private directory requirements as the age backup drill. The SQL is authored catalog inspection, not a Production SQL export. Read-only transaction; only hashed object identities and definitions are returned. The same query can be run against QueueGo-Testing (read-only) and an isolated restored Staging database. Do not apply any historical migration from the ledger automatically.

```sh
python3 ops/pilot-private/compare-finance-dispatch-catalog.py --private-dir /private/queuego --target restored --label baseline-001
```

Review RLS flags, policy role/expression hashes, explicit/default object ACLs (including columns, schemas, functions), function definitions/owners/security mode/config, and noninternal triggers on scoped relations. Scope is name-based plus trigger-function references, not a complete dependency closure. Role memberships, default privileges for future objects, dynamic SQL dependencies, unrelated schemas and semantic equivalence require separate private review. Different PG major versions or deparser settings may yield text differences; do not normalize SQL or auto-apply changes. Any differences exit 2. No customer rows, raw production SQL, credentials, or result file belong in public repo, CI or chat. A live Testing comparison is NOT a restored Staging result. Do not close #1444 until a real isolated restore, private review of missing/changed objects, financial/dispatch tests and operator approval exist.
