do $guard$ begin if not (select relrowsecurity from pg_class where oid='public.pos_staff'::regclass) or not exists(select 1 from pg_policies where schemaname='public' and tablename='pos_staff' and policyname='pos_staff_read' and cmd='SELECT') then raise exception 'Existing POS staff RLS required'; end if; end $guard$;
grant select (user_id, shop_id, active) on public.pos_staff to authenticated;
