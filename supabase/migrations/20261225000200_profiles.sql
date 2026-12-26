-- Cicerone cloud storage, part 3: the traveler profile, one row per user.
--
-- Safe to run again. The table does not take the common name `profiles`: many projects already have
-- one of their own, often filled by a trigger at sign-up.

-- An earlier form of this file did take it. Its table, known by the trigger, is kept under the new name.
do $$
begin
  if to_regclass('public.traveler_profiles') is null and exists (
    select 1 from pg_trigger
    where tgrelid = to_regclass('public.profiles') and tgname = 'profiles_touch'
  ) then
    alter table public.profiles rename to traveler_profiles;
    drop trigger profiles_touch on public.traveler_profiles;
    drop function public.profiles_touch();
  end if;
end
$$;

create table if not exists public.traveler_profiles (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  data jsonb not null,
  updated_at timestamptz not null default now()
);

do $$
declare
  existing record;
begin
  for existing in
    select policyname from pg_policies where schemaname = 'public' and tablename = 'traveler_profiles'
  loop
    execute format('drop policy %I on public.traveler_profiles', existing.policyname);
  end loop;
end
$$;

create or replace function public.traveler_profiles_touch()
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

revoke all on function public.traveler_profiles_touch() from public, anon, authenticated;

drop trigger if exists traveler_profiles_touch on public.traveler_profiles;
create trigger traveler_profiles_touch
  before insert or update on public.traveler_profiles
  for each row execute function public.traveler_profiles_touch();

alter table public.traveler_profiles enable row level security;

create policy traveler_profiles_select_own on public.traveler_profiles
  for select to authenticated
  using ((select auth.uid()) = user_id);

create policy traveler_profiles_insert_own on public.traveler_profiles
  for insert to authenticated
  with check ((select auth.uid()) = user_id);

create policy traveler_profiles_update_own on public.traveler_profiles
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy traveler_profiles_delete_own on public.traveler_profiles
  for delete to authenticated
  using ((select auth.uid()) = user_id);

revoke all on table public.traveler_profiles from public, anon, authenticated;
grant select, insert, update, delete on table public.traveler_profiles to authenticated, service_role;

-- The API goes on with what it knew of the database until it is told. Most projects do that by themselves.
notify pgrst, 'reload schema';
