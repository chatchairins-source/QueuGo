-- Allow signed-in merchant app requests to reach the existing owner-scoped RLS policy.
-- The pos_staff_read policy still limits visible rows to the caller's own user or shop.
begin;
grant select on table public.pos_staff to authenticated;
commit;
