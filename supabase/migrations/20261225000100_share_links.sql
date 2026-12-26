-- Cicerone cloud storage, part 2: opening a share link without an account.
--
-- A share link holds a random token. This function is the only thing an anonymous visitor can call:
-- it returns the copy that was prepared for sharing (`share_data`, personal details already removed)
-- for exactly that token, never the trip itself, its owner, or a list of anything.

drop function if exists public.get_shared_travel(uuid);

create function public.get_shared_travel(p_token uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select t.share_data
  from public.travels as t
  where t.share_token = p_token
    and t.deleted_at is null
    and t.share_data is not null
  limit 1
$$;

revoke all on function public.get_shared_travel(uuid) from public;
grant execute on function public.get_shared_travel(uuid) to anon, authenticated, service_role;

-- The API goes on with what it knew of the database until it is told. Most projects do that by themselves.
notify pgrst, 'reload schema';
