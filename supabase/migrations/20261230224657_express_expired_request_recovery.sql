-- Preserve all order and payment behavior; make the quote expiry check use actual
-- time after the customer advisory lock, including transactions that waited.
do $patch$
declare def text; old_check text := $old$if not public.queuego_feature_enabled('express',now()) or q.expires_at<=now() then raise exception 'express disabled or quote expired'; end if;$old$;
begin
 if to_regprocedure('public.queuego_express_recover_request(uuid,uuid)') is not null then raise exception 'recovery function already exists'; end if;
 def := pg_get_functiondef('public.queuego_request_express(uuid,uuid)'::regprocedure);
 if md5(def) <> '5b0bd6606512635a1b7a1aad244bc59b' or strpos(def,old_check)=0 then raise exception 'express request source changed'; end if;
 execute replace(def,old_check,$new$if not public.queuego_feature_enabled('express',now()) or q.expires_at<=clock_timestamp() then raise exception 'express disabled or quote expired'; end if;$new$);
end $patch$;

-- The same per-customer advisory lock and quote row lock as request creation
-- distinguish a committed order from a definitely expired, unused quote.
create function public.queuego_express_recover_request(p_request_id uuid,p_quote_id uuid)
returns jsonb language plpgsql security definer set search_path to public,pg_temp as $function$
declare v_customer uuid; q qg_private.express_quotes%rowtype;
begin
 perform qg_private.assert_live_session();
 select id into v_customer from public.users where auth_user_id=auth.uid() and role='customer' and status='active';
 if v_customer is null or p_request_id is null or p_quote_id is null then raise exception 'active customer and request required'; end if;
 perform pg_advisory_xact_lock(hashtextextended(v_customer::text,8361));
 select * into q from qg_private.express_quotes where id=p_quote_id and customer_id=v_customer for update;
 if not found then return jsonb_build_object('state','unknown'); end if;
 if q.order_id is not null then
  if q.order_id=p_request_id then return jsonb_build_object('state','committed'); end if;
  return jsonb_build_object('state','conflict');
 end if;
 if exists(select 1 from public.orders where id=p_request_id) then return jsonb_build_object('state','conflict'); end if;
 if q.expires_at<=clock_timestamp() then return jsonb_build_object('state','expired'); end if;
 return jsonb_build_object('state','pending');
end $function$;
revoke all on function public.queuego_express_recover_request(uuid,uuid) from public,anon;
grant execute on function public.queuego_express_recover_request(uuid,uuid) to authenticated;
