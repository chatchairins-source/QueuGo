-- Stop expired Rider offers/claims at the owner's fixed 600-second boundary.
-- No order/payment mutation, backfill, new scheduler, or dispatcher replacement.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

do $preflight$
begin
 if to_regprocedure('qg_private.guard_rider_offer_deadline()') is not null
 or to_regprocedure('qg_private.guard_rider_assignment_600s()') is not null then
  raise exception 'review existing Rider deadline guards before rollout';
 end if;
 if md5(pg_get_functiondef('public.qg_dispatch_rider_offers()'::regprocedure))
    <> '1c43901aae55e1b74711665af97f8c2a' then
  raise exception 'Rider dispatcher differs from reviewed Production source';
 end if;
end $preflight$;

create function qg_private.guard_rider_offer_deadline()
returns trigger language plpgsql security invoker set search_path = '' as $guard$
declare o record; checked_at timestamptz; deadline timestamptz;
begin
 -- Serialize with assignment/cancellation on the same existing order row.
 select status,rider_id,rider_assigned_at,created_at,merchant_accepted_at,
   rider_search_started_at into o
 from public.orders where id=new.order_id for update;
 checked_at := pg_catalog.clock_timestamp();
 if not found or o.status is distinct from 'searching_rider'
 or o.rider_id is not null or o.rider_assigned_at is not null
 or o.created_at is null or not pg_catalog.isfinite(o.created_at)
 or o.rider_search_started_at is null or not pg_catalog.isfinite(o.rider_search_started_at)
 or o.rider_search_started_at < o.created_at or o.rider_search_started_at > checked_at
 or (o.merchant_accepted_at is not null and o.rider_search_started_at < o.merchant_accepted_at)
 then return null; end if;
 deadline := o.rider_search_started_at + interval '600 seconds';
 if checked_at >= deadline or new.attempt is null or new.attempt not between 1 and 120
 or new.offered_at is null or not pg_catalog.isfinite(new.offered_at)
 or new.expires_at is null or not pg_catalog.isfinite(new.expires_at)
 or new.offered_at > checked_at then return null; end if;
 new.expires_at := least(new.expires_at,new.offered_at+interval '30 seconds',deadline);
 if new.expires_at <= checked_at or new.expires_at <= new.offered_at then return null; end if;
 return new;
end $guard$;
revoke all on function qg_private.guard_rider_offer_deadline() from public,anon,authenticated,service_role;
create trigger qg_rider_offer_deadline_guard before insert on public.qg_rider_order_offers
 for each row execute function qg_private.guard_rider_offer_deadline();

create function qg_private.guard_rider_assignment_600s()
returns trigger language plpgsql security invoker set search_path = '' as $guard$
declare checked_at timestamptz := pg_catalog.clock_timestamp();
begin
 -- UPDATE already owns the order lock. Use wall time AFTER lock acquisition,
 -- so a long transaction cannot claim using an expired transaction timestamp.
 if old.status='searching_rider' and old.rider_id is null and new.rider_id is not null then
  if old.created_at is null or not pg_catalog.isfinite(old.created_at)
  or old.rider_search_started_at is null or not pg_catalog.isfinite(old.rider_search_started_at)
  or old.rider_search_started_at < old.created_at or old.rider_search_started_at > checked_at
  or (old.merchant_accepted_at is not null and old.rider_search_started_at < old.merchant_accepted_at)
  or checked_at >= old.rider_search_started_at+interval '600 seconds' then
   raise exception 'Rider search deadline elapsed or clock invalid';
  end if;
 end if;
 return new;
end $guard$;
revoke all on function qg_private.guard_rider_assignment_600s() from public,anon,authenticated,service_role;
create trigger qg_rider_assignment_600s_guard before update of rider_id on public.orders
 for each row execute function qg_private.guard_rider_assignment_600s();
commit;
