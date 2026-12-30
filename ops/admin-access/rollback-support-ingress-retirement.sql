-- Undo this retirement only. Keep the stricter hook capability and original registry evidence.
do $$begin
 perform pg_advisory_xact_lock(hashtextextended('queuego-admin-access',0));
 if exists(select 1 from qg_private.admin_memberships m join public.users u on u.id=m.user_id where m.admin_role='limited' and u.role='admin') then raise exception 'withdraw limited Admin roles before rollback';end if;
 update qg_private.admin_access_state set scoped_enforcement_ready=false,updated_at=now() where singleton;
 update qg_private.admin_rpc_ingress_allowlist a set is_retired=(x->>'is_retired')::boolean
 from qg_private.admin_access_prechange_backup b cross join lateral jsonb_array_elements(b.snapshot->'support_retirement_original_flags') x
 where a.signature=x->>'signature' and a.source_sha256=x->>'source_sha256';
end$$;
