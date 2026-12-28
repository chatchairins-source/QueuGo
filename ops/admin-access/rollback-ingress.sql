do $restore$
declare settings jsonb;previous text;
begin
 perform pg_advisory_xact_lock(hashtextextended('queuego-admin-access',0));
 if exists(select 1 from qg_private.admin_memberships m join public.users u on u.id=m.user_id where m.admin_role='limited' and u.role='admin') then raise exception 'cannot remove ingress while limited administrators retain Admin role';end if;
 update qg_private.admin_access_state set scoped_enforcement_ready=false,updated_at=now() where singleton;
 select snapshot->'ingress_authenticator_settings' into settings from qg_private.admin_access_prechange_backup limit 1;
 if settings is null then raise exception 'original ingress settings snapshot missing';end if;
 select split_part(value,'=',2) into previous from jsonb_array_elements_text(case when settings='null'::jsonb then '[]'::jsonb else settings end) value where value like 'pgrst.db_pre_request=%';
 if previous is null then execute 'alter role authenticator reset pgrst.db_pre_request';
 else execute format('alter role authenticator set pgrst.db_pre_request=%L',previous);end if;
end $restore$;
notify pgrst,'reload config';
-- Keep self-user RPC for deployed Admin login, as well as all review snapshots.
