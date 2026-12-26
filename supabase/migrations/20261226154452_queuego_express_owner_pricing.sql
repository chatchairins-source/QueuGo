-- Owner-approved Express policy: 25 THB / first 2 km, then 5 THB/km;
-- platform fee 10% of fare, deducted from Rider. This does NOT enable Express.
-- Preserve the existing platform-rule validator and all existing rule history.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

do $patch$
declare source text;
begin
 source := pg_get_functiondef('public.queuego_platform_rule_guard()'::regprocedure);
 if md5(source) <> '56acd870dc1b8298edcc0f6b940204f0' then
  raise exception 'platform rule guard differs from reviewed Production source';
 end if;
 source := replace(source, '''feature.market_multi_shop'',', '''feature.express'',''feature.market_multi_shop'',');
 source := replace(source, '''ride.base_fare'',''ride.included_km'',''ride.per_km'',''ride.minimum_fare'',',
  '''express.base_fare'',''express.included_km'',''express.per_km'',''express.minimum_fare'',''express.platform_fee_percent'',''ride.base_fare'',''ride.included_km'',''ride.per_km'',''ride.minimum_fare'',');
 source := replace(source, 'if new.rule_key=''ride.platform_fee_percent'' and n>=100',
  'if new.rule_key in (''ride.platform_fee_percent'',''express.platform_fee_percent'') and n>=100');
 execute source;
end $patch$;

-- A locked, append-only policy change; never rewrite orders, payment rows or
-- previously quoted fares. Reject unexpected scheduled pricing, do not delete it.
lock table public.queuego_platform_rules in share row exclusive mode;
do $policy$
declare at_time timestamptz := transaction_timestamp();
begin
 if exists (select 1 from public.queuego_platform_rules
   where rule_key in ('express.base_fare','express.included_km','express.per_km',
     'express.minimum_fare','express.platform_fee_percent') and effective_from > at_time)
 then raise exception 'review scheduled Express pricing before rollout'; end if;
 insert into public.queuego_platform_rules(rule_key,value,effective_from,note)
 select key,to_jsonb(amount),at_time,'Owner-approved Express pricing; service activation is separate'
 from (values ('express.base_fare',25),('express.included_km',2),
   ('express.per_km',5),('express.minimum_fare',25),('express.platform_fee_percent',10)) p(key,amount);
end $policy$;
commit;
