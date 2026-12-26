-- Cicerone cloud storage, part 4: how much one account may store.
--
-- Far more than the app can produce: a browser keeps about 5 MB in all, and the largest trips measured
-- (30 days, 600 stops, every route) take 1 to 2 MB. The limits keep one account, or one mistake, from
-- filling the database for everybody.
--
-- Safe to run again. Rows already stored stay as they are, and can always be deleted.
--
-- The error codes tell the app what happened: PT413 (too large) and PT403 (account full) reach it as
-- the HTTP status in their last three digits.

create or replace function public.travels_limits()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  largest_document constant bigint := 5 * 1024 * 1024;
  largest_account constant bigint := 50 * 1024 * 1024;
  -- Counted for every row: at most ten thousand, also of empty ones.
  row_itself constant bigint := 5000;
  trip bigint := coalesce(pg_column_size(new.destination), 0) + coalesce(pg_column_size(new.trip_data), 0);
  shared bigint := coalesce(pg_column_size(new.share_data), 0);
  stored bigint := 0;
  others bigint;
begin
  if tg_op = 'UPDATE' then
    stored := coalesce(pg_column_size(old.destination), 0) + coalesce(pg_column_size(old.trip_data), 0)
      + coalesce(pg_column_size(old.share_data), 0);
  end if;
  -- A new row counts even when there is nothing in it, which a hand-made table may allow.
  if tg_op = 'UPDATE' and trip + shared <= stored then
    return new;
  end if;

  if greatest(trip, shared) > largest_document then
    raise exception using errcode = 'PT413', message = 'This trip is too large to store.';
  end if;

  select coalesce(sum(
    row_itself + coalesce(pg_column_size(t.destination), 0) + coalesce(pg_column_size(t.trip_data), 0)
      + coalesce(pg_column_size(t.share_data), 0)
  ), 0)
  into others
  from public.travels as t
  where t.user_id = new.user_id and t.id <> new.id;
  if others + trip + shared > largest_account then
    raise exception using errcode = 'PT403', message = 'This account is full.';
  end if;
  return new;
end
$$;

create or replace function public.traveler_profiles_limits()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if pg_column_size(new.data) > 1024 * 1024
    and (tg_op = 'INSERT' or pg_column_size(new.data) > pg_column_size(old.data))
  then
    raise exception using errcode = 'PT413', message = 'This profile is too large to store.';
  end if;
  return new;
end
$$;

revoke all on function public.travels_limits() from public, anon, authenticated;
revoke all on function public.traveler_profiles_limits() from public, anon, authenticated;

drop trigger if exists travels_limits on public.travels;
create trigger travels_limits
  before insert or update on public.travels
  for each row execute function public.travels_limits();

drop trigger if exists traveler_profiles_limits on public.traveler_profiles;
create trigger traveler_profiles_limits
  before insert or update on public.traveler_profiles
  for each row execute function public.traveler_profiles_limits();
