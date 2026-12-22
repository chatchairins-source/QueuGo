-- Reconcile shop assignment validation with the canonical QueueGo Delivery GP snapshot.
-- The canonical trigger stores 10% of gross merchandise subtotal (10/100).
-- This guarded additive correction preserves deployed migration history, function ACLs,
-- SECURITY DEFINER, and search_path. No order rows or financial records are changed.
begin;

do $migration$
declare
  v_signature constant text := 'public.qg_shop_assign_orders(uuid,uuid,uuid[],boolean)';
  v_definition text;
  v_before_acl aclitem[];
  v_after_acl aclitem[];
  v_before_config text[];
  v_after_config text[];
  v_before_security boolean;
  v_after_security boolean;
  v_old_count integer;
begin
  if to_regprocedure(v_signature) is null then
    raise exception 'canonical shop assignment RPC is missing';
  end if;

  select pg_get_functiondef(p.oid), p.proacl, p.proconfig, p.prosecdef
    into v_definition, v_before_acl, v_before_config, v_before_security
  from pg_proc p
  where p.oid = v_signature::regprocedure;

  if v_before_security is distinct from true
     or not ('search_path=public, pg_temp' = any(coalesce(v_before_config, array[]::text[]))) then
    raise exception 'shop assignment RPC security configuration drifted; refusing automatic correction';
  end if;

  -- Only the known, reviewed inclusive-price validation may be changed.
  select count(*) into v_old_count
  from regexp_matches(v_definition, '10::numeric[[:space:]]*/[[:space:]]*110::numeric', 'g');

  if v_old_count <> 1 then
    if v_old_count = 0 and v_definition ~ '10::numeric[[:space:]]*/[[:space:]]*100::numeric' then
      raise notice 'shop assignment GP validation is already corrected';
      return;
    end if;
    raise exception 'expected exactly one reviewed 10/110 GP validation; found %', v_old_count;
  end if;

  v_definition := regexp_replace(
    v_definition,
    '10::numeric[[:space:]]*/[[:space:]]*110::numeric',
    '10::numeric / 100::numeric',
    'g'
  );

  execute v_definition;

  select p.proacl, p.proconfig, p.prosecdef
    into v_after_acl, v_after_config, v_after_security
  from pg_proc p
  where p.oid = v_signature::regprocedure;

  if v_after_acl is distinct from v_before_acl
     or v_after_config is distinct from v_before_config
     or v_after_security is distinct from v_before_security then
    raise exception 'shop assignment RPC security attributes changed unexpectedly';
  end if;

  if pg_get_functiondef(v_signature::regprocedure) ~ '10::numeric[[:space:]]*/[[:space:]]*110::numeric' then
    raise exception 'stale inclusive-price GP validation remains';
  end if;
end
$migration$;

commit;
