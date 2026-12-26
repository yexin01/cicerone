-- Checks that one account cannot reach another's data or fill the database. Run it after the
-- migrations, as the database owner (the SQL editor, or psql with the direct connection string):
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/policies.sql
--
-- It stops at the first failed check with a message starting "FAILED". Everything, including the two
-- test users, happens in one transaction that is rolled back at the end.

begin;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-00000000000a', 'policy-test-a@example.com'),
  ('00000000-0000-4000-8000-00000000000b', 'policy-test-b@example.com');

-- Signed in as A -------------------------------------------------------------------------------
set local role authenticated;
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-00000000000a","role":"authenticated"}';

insert into public.travels (id, destination, trip_data, client_id)
values ('policy-test-trip', 'Lisbon', '{"secret":"A"}', 'policy-local-1');

insert into public.traveler_profiles (data) values ('{"who":"A"}');

do $$
declare
  chosen constant uuid := '11111111-1111-4111-8111-111111111111';
  given uuid;
  before_stamp timestamptz;
  after_stamp timestamptz;
begin
  select updated_at into before_stamp from public.travels where id = 'policy-test-trip';

  update public.travels set share_token = chosen, share_data = '{"shared":"only this"}'
  where id = 'policy-test-trip';
  select share_token, updated_at into given, after_stamp
  from public.travels where id = 'policy-test-trip';
  if given is null or given = chosen then
    raise exception 'FAILED: the server must choose share tokens';
  end if;
  if after_stamp is distinct from before_stamp then
    raise exception 'FAILED: sharing must not change the trip''s version';
  end if;
  perform set_config('cicerone.test_token', given::text, true);

  update public.travels set destination = 'Porto' where id = 'policy-test-trip';
  select updated_at into after_stamp from public.travels where id = 'policy-test-trip';
  if after_stamp <= before_stamp then
    raise exception 'FAILED: a change must move updated_at forward';
  end if;

  begin
    insert into public.travels (id, user_id, destination)
    values ('policy-test-other', '00000000-0000-4000-8000-00000000000b', 'x');
    raise exception 'FAILED: A inserted a trip for B';
  exception when insufficient_privilege then null;
  end;

  begin
    update public.travels set user_id = '00000000-0000-4000-8000-00000000000b'
    where id = 'policy-test-trip';
    raise exception 'FAILED: A handed a trip to B';
  exception when insufficient_privilege then null;
  end;
end
$$;

-- What an account may store ---------------------------------------------------------------------
do $$
declare
  one_megabyte constant text := repeat('0123456789abcdef', 65536);
  largest constant jsonb := jsonb_build_object('text', repeat(one_megabyte, 4));
begin
  insert into public.travels (id, destination, trip_data) values ('policy-test-large', '', largest);
  begin
    insert into public.travels (id, destination, trip_data)
    values ('policy-test-too-large', '', jsonb_build_object('text', repeat(one_megabyte, 6)));
    raise exception 'FAILED: a trip may be of any size';
  exception when sqlstate 'PT413' then null;
  end;
  begin
    -- A table made by hand may take rows with nothing in them.
    insert into public.travels (id, destination, trip_data)
    select 'policy-test-' || n, null, null from generate_series(1, 10500) as n;
    raise exception 'FAILED: an account may have any number of trips';
  exception when sqlstate 'PT403' or not_null_violation then null;
  end;
  begin
    update public.traveler_profiles set data = jsonb_build_object('text', repeat(one_megabyte, 2));
    raise exception 'FAILED: a profile may be of any size';
  exception when sqlstate 'PT413' then null;
  end;
  update public.travels set trip_data = '{}', deleted_at = now() where id = 'policy-test-large';
end
$$;

-- Signed in as B -------------------------------------------------------------------------------
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-00000000000b","role":"authenticated"}';

do $$
declare
  touched integer;
begin
  if exists (select 1 from public.travels) then
    raise exception 'FAILED: B can read A''s trips';
  end if;
  if exists (select 1 from public.traveler_profiles) then
    raise exception 'FAILED: B can read A''s profile';
  end if;

  update public.travels set destination = 'stolen' where id = 'policy-test-trip';
  get diagnostics touched = row_count;
  if touched <> 0 then raise exception 'FAILED: B updated A''s trip'; end if;

  delete from public.travels where id = 'policy-test-trip';
  get diagnostics touched = row_count;
  if touched <> 0 then raise exception 'FAILED: B deleted A''s trip'; end if;

  update public.traveler_profiles set data = '{"who":"B"}';
  get diagnostics touched = row_count;
  if touched <> 0 then raise exception 'FAILED: B updated A''s profile'; end if;

  begin
    insert into public.traveler_profiles (user_id, data)
    values ('00000000-0000-4000-8000-00000000000a', '{}');
    raise exception 'FAILED: B wrote a profile for A';
  exception when insufficient_privilege then null;
  end;
end
$$;

-- Not signed in --------------------------------------------------------------------------------
reset role;
set local role anon;
set local request.jwt.claims = '';

do $$
declare
  shared jsonb;
begin
  begin
    perform 1 from public.travels;
    raise exception 'FAILED: anonymous visitors can read trips';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.traveler_profiles;
    raise exception 'FAILED: anonymous visitors can read profiles';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.travels (id, user_id, destination)
    values ('policy-test-anon', '00000000-0000-4000-8000-00000000000a', 'x');
    raise exception 'FAILED: anonymous visitors can write trips';
  exception when insufficient_privilege then null;
  end;

  shared := public.get_shared_travel(current_setting('cicerone.test_token')::uuid);
  if shared is distinct from '{"shared":"only this"}'::jsonb then
    raise exception 'FAILED: a share link must return the shared copy and nothing else';
  end if;
  if public.get_shared_travel(gen_random_uuid()) is not null then
    raise exception 'FAILED: an unknown token returned something';
  end if;
  if public.get_shared_travel(null) is not null then
    raise exception 'FAILED: an empty token returned something';
  end if;
end
$$;

-- A deletes the trip: the link stops working ----------------------------------------------------
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-00000000000a","role":"authenticated"}';

update public.travels set deleted_at = now(), trip_data = '{}' where id = 'policy-test-trip';

reset role;
set local role anon;

do $$
begin
  if public.get_shared_travel(current_setting('cicerone.test_token')::uuid) is not null then
    raise exception 'FAILED: a deleted trip is still shared';
  end if;
end
$$;

-- Deleting the account takes its rows with it ---------------------------------------------------
reset role;
delete from auth.users where id = '00000000-0000-4000-8000-00000000000a';

do $$
begin
  if exists (select 1 from public.travels where id = 'policy-test-trip') then
    raise exception 'FAILED: trips outlive their account';
  end if;
  if exists (
    select 1 from public.traveler_profiles where user_id = '00000000-0000-4000-8000-00000000000a'
  ) then
    raise exception 'FAILED: the profile outlives its account';
  end if;
  raise notice 'All policy checks passed.';
end
$$;

rollback;
