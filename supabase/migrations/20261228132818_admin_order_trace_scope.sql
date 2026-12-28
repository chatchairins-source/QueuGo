-- Order access must not implicitly grant daily settlements, audit or support access.
create function qg_private.admin_scope_order_trace(payload jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare result jsonb:=payload;hidden text[]:='{}';key text;allow_keys text[];part jsonb;
begin
 if not qg_private.admin_is_limited() then return payload;end if;
 -- Archived snapshots may contain historical payload formats. Expose only reviewed sections.
 if result ? 'archived' then
  select coalesce(jsonb_object_agg(k,v),'{}'::jsonb) into part from jsonb_each(result->'archived') e(k,v)
   where k=any(array['order','items','payments','cash_advance','merchant_receipt','deliveries','proof','settlement','audit','tickets']);
  result:=jsonb_set(result,'{archived}',part);
 end if;
 foreach key in array array['settlement','audit','tickets'] loop
  if not qg_private.admin_has_permission(case key when 'settlement' then 'reports.view' when 'audit' then 'audit.view' else 'support.view' end) then
   result:=result-key;
   if result ? 'archived' then result:=jsonb_set(result,'{archived}',(result->'archived')-key);end if;
   hidden:=array_append(hidden,key);
  end if;
 end loop;
 -- Account deletion attribution belongs to the audit permission.
 if not qg_private.admin_has_permission('audit.view') then result:=result-'deleted_by';end if;
 return result||jsonb_build_object('scope_redactions',to_jsonb(hidden));
end$$;
revoke all on function qg_private.admin_scope_order_trace(jsonb) from public,anon,authenticated,service_role;
create table qg_private.admin_trace_scope_backup(signature text primary key,definition text not null,source text not null);
alter table qg_private.admin_trace_scope_backup enable row level security;
revoke all on qg_private.admin_trace_scope_backup from public,anon,authenticated,service_role;
do $$declare fn record;patched text;begin
 select p.oid,p.prosrc,pg_get_functiondef(p.oid) definition into strict fn from pg_proc p where p.oid='public.qg_admin_order_trace(uuid)'::regprocedure;
 if (length(fn.prosrc)-length(replace(fn.prosrc,'return v_result;','')))/length('return v_result;')<>1 then raise exception 'trace return anchor mismatch';end if;
 if position('admin_require_permission(''orders.view'')' in fn.prosrc)=0 then raise exception 'trace permission guard missing';end if;
 insert into qg_private.admin_trace_scope_backup values('public.qg_admin_order_trace(uuid)',fn.definition,fn.prosrc);
 patched:=replace(fn.prosrc,'return v_result;','return qg_private.admin_scope_order_trace(v_result);');
 execute replace(fn.definition,fn.prosrc,patched);
 update qg_private.admin_rpc_ingress_allowlist set source_sha256=encode(sha256(convert_to(patched,'UTF8')),'hex') where function_oid=fn.oid;
 if not found then raise exception 'trace ingress registration missing';end if;
end$$;
