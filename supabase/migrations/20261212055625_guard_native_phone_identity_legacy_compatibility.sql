begin;
create or replace function qg_private.guard_native_phone_identity()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  p text;
  legacy text;
  canonical text;
  alias_email text;
begin
  if tg_op = 'UPDATE' then
    if new.phone is not distinct from old.phone and new.email is not distinct from old.email then
      return new;
    end if;
  end if;
  p := regexp_replace(coalesce(new.phone, ''), '[^0-9]', '', 'g');
  legacy := case when lower(coalesce(new.email,'')) ~ '^0[0-9]{9}@auth[.]queuetech[.]local$'
    then split_part(lower(new.email),'@',1) else null end;
  canonical := case when p ~ '^66[0-9]{9}$' then p
    when p ~ '^0[0-9]{9}$' then '66'||substr(p,2) else null end;
  if legacy is not null then
    if canonical is not null and canonical <> '66'||substr(legacy,2) then
      raise exception using errcode='23505', message='Conflicting QueueGo phone identity';
    end if;
    canonical := '66'||substr(legacy,2);
  end if;
  if canonical is null then return new; end if;
  alias_email := '0'||substr(canonical,3)||'@auth.queuetech.local';
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('queuego:phone:'||canonical,0));
  if exists (
    select 1 from auth.users u where u.id is distinct from new.id
      and (lower(u.email) = alias_email or u.phone in (canonical, '+'||canonical, '0'||substr(canonical,3)))
  ) then
    raise exception using errcode='23505', message='QueueGo phone identity already registered';
  end if;
  return new;
end;
$$;
revoke all on function qg_private.guard_native_phone_identity() from public, anon, authenticated, service_role;
create trigger qg_guard_native_phone_identity
before insert or update of phone,email on auth.users
for each row execute function qg_private.guard_native_phone_identity();
create or replace function public.queuego_phone_signup_ready()
returns boolean language sql stable security invoker set search_path = '' as $$
  select true
$$;
revoke all on function public.queuego_phone_signup_ready() from public;
grant execute on function public.queuego_phone_signup_ready() to anon,authenticated;
commit;
