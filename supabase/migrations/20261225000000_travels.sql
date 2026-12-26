-- Cicerone cloud storage, part 1: the trips table.
--
-- Safe on an empty project, on a project that already has the first version's `travels` table with
-- rows in it, and safe to run again. No row is deleted or has its content changed.

-- Refuse before changing anything if owners cannot be told apart.
do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'travels' and column_name = 'user_id'
      and data_type <> 'uuid'
  ) then
    if exists (
      select 1 from public.travels
      where user_id is not null
        and user_id::text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    ) then
      raise exception 'public.travels.user_id holds values that are not user ids. Fix those rows first; nothing was changed.';
    end if;
  end if;
end
$$;

create table if not exists public.travels (
  id text primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  destination text not null default '',
  trip_data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

-- Policies are permissive by default, so any policy left from before would add to the ones below.
do $$
declare
  existing record;
begin
  for existing in
    select policyname from pg_policies where schemaname = 'public' and tablename = 'travels'
  loop
    execute format('drop policy %I on public.travels', existing.policyname);
  end loop;
end
$$;

-- Keeps text that is not JSON as a JSON string, so that changing the column type loses nothing.
create or replace function pg_temp.cicerone_jsonb(value text)
returns jsonb
language plpgsql
immutable
as $$
begin
  return value::jsonb;
exception when others then
  return to_jsonb(value);
end
$$;

-- Bring a hand-made table to the column types the app uses.
do $$
declare
  kind text;
begin
  select data_type into kind from information_schema.columns
  where table_schema = 'public' and table_name = 'travels' and column_name = 'id';
  if kind <> 'text' then
    alter table public.travels alter column id drop identity if exists;
    alter table public.travels alter column id drop default;
    alter table public.travels alter column id type text using id::text;
  end if;

  select data_type into kind from information_schema.columns
  where table_schema = 'public' and table_name = 'travels' and column_name = 'user_id';
  if kind is null then
    alter table public.travels add column user_id uuid;
  elsif kind <> 'uuid' then
    alter table public.travels alter column user_id drop default;
    alter table public.travels alter column user_id type uuid using user_id::text::uuid;
  end if;

  select data_type into kind from information_schema.columns
  where table_schema = 'public' and table_name = 'travels' and column_name = 'trip_data';
  if kind is null then
    alter table public.travels add column trip_data jsonb not null default '{}'::jsonb;
  elsif kind <> 'jsonb' then
    alter table public.travels alter column trip_data drop default;
    alter table public.travels
      alter column trip_data type jsonb using pg_temp.cicerone_jsonb(trip_data::text);
  end if;
end
$$;

alter table public.travels
  add column if not exists destination text not null default '',
  add column if not exists created_at timestamptz not null default now(),
  add column if not exists updated_at timestamptz not null default now(),
  add column if not exists deleted_at timestamptz,
  add column if not exists schema_version integer not null default 1,
  add column if not exists archived boolean not null default false,
  add column if not exists client_id text,
  add column if not exists share_token uuid,
  add column if not exists share_data jsonb;

alter table public.travels alter column user_id set default auth.uid();

-- The app leaves created_at to the database. A hand-made table may require it and fill in nothing.
do $$
begin
  alter table public.travels alter column created_at set default now();
exception when datatype_mismatch then
  alter table public.travels alter column created_at drop not null;
end
$$;

update public.travels set updated_at = now() where updated_at is null;

-- A table made without a primary key: give duplicate or missing ids their own, then add one.
do $$
begin
  if exists (
    select 1 from pg_constraint where conrelid = 'public.travels'::regclass and contype = 'p'
  ) then
    return;
  end if;
  update public.travels set id = gen_random_uuid()::text where id is null;
  with numbered as (
    select ctid as row_at, row_number() over (partition by id order by ctid) as n
    from public.travels
  )
  update public.travels as t
  set id = t.id || '~' || numbered.n
  from numbered
  where t.ctid = numbered.row_at and numbered.n > 1;
  alter table public.travels add primary key (id);
end
$$;

-- Deleting an account deletes its trips; without "cascade" the trips keep the account from being
-- deleted at all. NOT VALID: rows whose user is already gone stay as they are.
do $$
declare
  existing record;
begin
  for existing in
    select conname from pg_constraint
    where conrelid = 'public.travels'::regclass and contype = 'f'
      and confrelid = 'auth.users'::regclass and confdeltype <> 'c'
  loop
    execute format('alter table public.travels drop constraint %I', existing.conname);
  end loop;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.travels'::regclass and contype = 'f' and confrelid = 'auth.users'::regclass
  ) then
    alter table public.travels
      add constraint travels_user_id_fkey foreign key (user_id)
      references auth.users (id) on delete cascade not valid;
  end if;
end
$$;

-- One index for each way the app looks rows up.
create index if not exists travels_user_idx on public.travels (user_id, id);
create unique index if not exists travels_user_client_key on public.travels (user_id, client_id);
create unique index if not exists travels_share_token_key on public.travels (share_token);

-- The server owns the version stamp and chooses share tokens.
create or replace function public.travels_touch()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.updated_at := clock_timestamp();
    if new.share_token is not null then
      new.share_token := gen_random_uuid();
    end if;
  else
    -- Sharing and revoking do not change the trip, so they do not make other devices download it.
    if (new.destination, new.trip_data, new.deleted_at, new.archived, new.client_id)
      is distinct from (old.destination, old.trip_data, old.deleted_at, old.archived, old.client_id)
    then
      new.updated_at := greatest(clock_timestamp(), old.updated_at + interval '1 microsecond');
    else
      new.updated_at := old.updated_at;
    end if;
    -- A new token is always random: a revoked link cannot be brought back or chosen.
    if new.share_token is not null and new.share_token is distinct from old.share_token then
      new.share_token := gen_random_uuid();
    end if;
  end if;
  if new.deleted_at is not null then
    new.share_token := null;
    new.share_data := null;
  end if;
  return new;
end
$$;

revoke all on function public.travels_touch() from public, anon, authenticated;

drop trigger if exists travels_touch on public.travels;
create trigger travels_touch
  before insert or update on public.travels
  for each row execute function public.travels_touch();

alter table public.travels enable row level security;

create policy travels_select_own on public.travels
  for select to authenticated
  using ((select auth.uid()) = user_id);

create policy travels_insert_own on public.travels
  for insert to authenticated
  with check ((select auth.uid()) = user_id);

create policy travels_update_own on public.travels
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy travels_delete_own on public.travels
  for delete to authenticated
  using ((select auth.uid()) = user_id);

-- Row-level security decides which rows; grants decide who may touch the table at all.
revoke all on table public.travels from public, anon, authenticated;
grant select, insert, update, delete on table public.travels to authenticated, service_role;

-- The API goes on with what it knew of the database until it is told. Most projects do that by themselves.
notify pgrst, 'reload schema';
