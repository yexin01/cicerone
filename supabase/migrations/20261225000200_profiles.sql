-- Cicerone cloud storage, part 3: the traveler profile, one row per user.
--
-- Safe to run again.

-- `profiles` is a common name. Say so plainly instead of writing into someone else's table.
do $$
begin
  if to_regclass('public.profiles') is not null and (
    select count(*) from information_schema.columns
    where table_schema = 'public' and table_name = 'profiles'
      and ((column_name = 'user_id' and data_type = 'uuid')
        or (column_name = 'data' and data_type = 'jsonb'))
  ) < 2 then
    raise exception 'public.profiles already exists with other columns. Rename it (alter table public.profiles rename to profiles_before_cicerone) and run this again.';
  end if;
end
$$;

create table if not exists public.profiles (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  data jsonb not null,
  updated_at timestamptz not null default now()
);

do $$
declare
  existing record;
begin
  for existing in
    select policyname from pg_policies where schemaname = 'public' and tablename = 'profiles'
  loop
    execute format('drop policy %I on public.profiles', existing.policyname);
  end loop;
end
$$;

create or replace function public.profiles_touch()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.updated_at := clock_timestamp();
  elsif new.data is distinct from old.data then
    new.updated_at := greatest(clock_timestamp(), old.updated_at + interval '1 microsecond');
  else
    new.updated_at := old.updated_at;
  end if;
  return new;
end
$$;

revoke all on function public.profiles_touch() from public, anon, authenticated;

drop trigger if exists profiles_touch on public.profiles;
create trigger profiles_touch
  before insert or update on public.profiles
  for each row execute function public.profiles_touch();

alter table public.profiles enable row level security;

create policy profiles_select_own on public.profiles
  for select to authenticated
  using ((select auth.uid()) = user_id);

create policy profiles_insert_own on public.profiles
  for insert to authenticated
  with check ((select auth.uid()) = user_id);

create policy profiles_update_own on public.profiles
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy profiles_delete_own on public.profiles
  for delete to authenticated
  using ((select auth.uid()) = user_id);

revoke all on table public.profiles from public, anon, authenticated;
grant select, insert, update, delete on table public.profiles to authenticated, service_role;
