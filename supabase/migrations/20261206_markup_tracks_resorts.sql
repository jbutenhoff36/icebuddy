-- Lake markup, part 2: GPS tracks, Private by default, one-tap reconfirm,
-- resort verification requests and "Official resort markup".
-- Safe to run more than once. Builds on 20261203_markups.sql.

-- 1. A plain "GPS track" kind, and new markup is Private unless the user picks Public.
alter table public.markups drop constraint if exists markups_kind_check;
alter table public.markups add constraint markups_kind_check
  check (kind in ('road','trail','ridge','bridge','hazard','area','label','track'));
alter table public.markups alter column visibility set default 'private';

-- 2. Accounts John has approved. Their markup shows "Official resort markup".
--    Only the dashboard writes here (no policies for app users).
create table if not exists public.official_accounts (
  user_id uuid primary key references auth.users(id) on delete cascade,
  name text not null check (char_length(name) <= 100),
  approved_at timestamptz not null default now()
);
alter table public.official_accounts enable row level security;

-- 3. "Get the Official badge" requests from resorts. John approves them in the
--    dashboard by setting status to 'approved' (or 'declined').
create table if not exists public.resort_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  business text not null check (char_length(business) between 2 and 100),
  contact text check (char_length(contact) <= 100),
  phone text check (char_length(phone) <= 40),
  website text check (char_length(website) <= 200),
  lakes text check (char_length(lakes) <= 300),
  note text check (char_length(note) <= 500),
  status text not null default 'pending' check (status in ('pending','approved','declined')),
  created_at timestamptz not null default now(),
  decided_at timestamptz
);
create unique index if not exists resort_requests_one_pending
  on public.resort_requests (user_id) where status = 'pending';
alter table public.resort_requests enable row level security;
drop policy if exists "See own resort requests" on public.resort_requests;
create policy "See own resort requests" on public.resort_requests for select to authenticated
  using (user_id = (select auth.uid()));
drop policy if exists "Send resort request" on public.resort_requests;
create policy "Send resort request" on public.resort_requests for insert to authenticated
  with check (user_id = (select auth.uid()) and status = 'pending' and decided_at is null);

-- Approving or declining a request adds or removes the official account.
create or replace function private.resort_request_decided() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status is distinct from old.status then
    new.decided_at := case when new.status = 'pending' then null else now() end;
    if new.status = 'approved' then
      insert into public.official_accounts (user_id, name) values (new.user_id, new.business)
      on conflict (user_id) do update set name = excluded.name;
    elsif old.status = 'approved' then
      delete from public.official_accounts where user_id = new.user_id;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists resort_requests_decided on public.resort_requests;
create trigger resort_requests_decided before update on public.resort_requests
  for each row execute function private.resort_request_decided();

-- Adding or removing an official account flips the badge on all of that user's markup.
create or replace function private.official_account_changed() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    update public.markups set official = false where user_id = old.user_id and official;
    return old;
  end if;
  update public.markups set official = true where user_id = new.user_id and not official;
  return new;
end $$;
drop trigger if exists official_accounts_changed on public.official_accounts;
create trigger official_accounts_changed after insert or delete on public.official_accounts
  for each row execute function private.official_account_changed();

-- New markup from an official account is official from the start.
-- Runs after markups_guard (triggers fire in name order), which forces official = false for app users.
create or replace function private.markup_official() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not new.official and new.user_id is not null then
    new.official := exists (select 1 from public.official_accounts o where o.user_id = new.user_id);
  end if;
  return new;
end $$;
drop trigger if exists markups_official on public.markups;
create trigger markups_official before insert on public.markups
  for each row execute function private.markup_official();

-- 4. Shape rules again, now with 'track' (a recorded or imported GPS line).
create or replace function private.markup_guard() returns trigger
language plpgsql set search_path = '' as $$
declare t text; client boolean := current_user in ('anon','authenticated');
begin
  new.geom := extensions.st_setsrid(new.geom, 4326);
  t := extensions.geometrytype(new.geom);
  if not (
       (new.kind in ('road','trail','ridge','track') and t = 'LINESTRING')
    or (new.kind = 'bridge' and t in ('LINESTRING','POINT'))
    or (new.kind = 'hazard' and t in ('POINT','POLYGON'))
    or (new.kind = 'area' and t = 'POLYGON')
    or (new.kind = 'label' and t = 'POINT')) then
    raise exception 'A % can''t be drawn as a %', new.kind, lower(t);
  end if;
  if not extensions.st_isvalid(new.geom) then raise exception 'That shape crosses itself. Redraw it.'; end if;
  if extensions.st_npoints(new.geom) > 5000 then raise exception 'That shape has too many points.'; end if;
  if t = 'LINESTRING' and extensions.st_length(new.geom::extensions.geography) > 80000 then
    raise exception 'Lines can be at most 80 km long.';
  end if;

  if tg_op = 'INSERT' or not extensions.st_equals(new.geom, old.geom) then
    select l.id into new.lake_id from public.lakes l
     where extensions.st_intersects(l.geom, new.geom)
     order by extensions.st_area(extensions.st_intersection(l.geom, extensions.st_envelope(new.geom))) desc
     limit 1;
    if new.lake_id is null then raise exception 'Markup has to be on a lake.'; end if;
  end if;

  if tg_op = 'INSERT' then
    if client then new.user_id := auth.uid(); new.official := false; new.verified_at := now(); end if;
    new.created_at := now(); new.history := '[]';
  else
    if client then
      new.user_id := old.user_id; new.official := old.official; new.created_at := old.created_at;
      new.history := old.history;
      if new.verified_at > now() or new.verified_at < old.verified_at then new.verified_at := old.verified_at; end if;
    end if;
    if not extensions.st_equals(new.geom, old.geom) then
      new.history := (jsonb_build_array(jsonb_build_object('at', old.updated_at, 'geom', extensions.st_asgeojson(old.geom)::jsonb))
                      || old.history) - 10;
    end if;
  end if;
  new.updated_at := now();
  return new;
end $$;

-- 5. "Still good" / "Everything's the same today" for your own markup.
--    Runs as the caller, so RLS keeps it to the caller's own rows. Returns how many were updated.
create or replace function public.markup_reconfirm(ids uuid[]) returns int
language sql set search_path = '' as $$
  with u as (
    update public.markups set verified_at = now()
     where id = any(ids) and user_id = (select auth.uid())
    returning 1)
  select count(*)::int from u
$$;
revoke execute on function public.markup_reconfirm(uuid[]) from public, anon;
grant execute on function public.markup_reconfirm(uuid[]) to authenticated;

-- 6. The map query: official items show the resort's approved name.
create or replace function public.markups_in(w double precision, s double precision, e double precision, n double precision)
returns table (id uuid, lake_id text, kind text, name text, note text, vehicle text, visibility text,
               status text, closed_reason text, official boolean, verified_at timestamptz, updated_at timestamptz,
               mine boolean, by_name text, by_trusted boolean, goods int, problems int, geojson json)
language sql stable security definer set search_path = '' as $$
  select m.id, m.lake_id, m.kind, m.name, m.note, m.vehicle, m.visibility, m.status, m.closed_reason,
         m.official, m.verified_at, m.updated_at,
         m.user_id is not distinct from auth.uid() and m.user_id is not null,
         coalesce(case when m.official then o.name end, p.display_name),
         coalesce(private.is_trusted(m.user_id), false),
         (select count(*)::int from public.markup_checks c where c.markup_id = m.id and c.kind = 'good'),
         (select count(*)::int from public.markup_checks c where c.markup_id = m.id and c.kind = 'problem'
             and c.created_at > m.verified_at),
         extensions.st_asgeojson(m.geom, 6)::json
    from public.markups m
    left join public.profiles p on p.id = m.user_id
    left join public.official_accounts o on o.user_id = m.user_id
   where m.geom operator(extensions.&&) extensions.st_makeenvelope(w, s, e, n, 4326)
     and (m.user_id = auth.uid() or (m.visibility = 'public' and m.verified_at > now() - interval '150 days'))
   order by m.official, m.updated_at
   limit 3000
$$;
grant execute on function public.markups_in(double precision, double precision, double precision, double precision) to anon, authenticated;

-- 7. Is the signed-in user official, or waiting on a request? (for the app's settings)
create or replace function public.my_resort_status() returns text
language sql stable security definer set search_path = '' as $$
  select case
    when exists (select 1 from public.official_accounts where user_id = auth.uid()) then 'official'
    when exists (select 1 from public.resort_requests where user_id = auth.uid() and status = 'pending') then 'pending'
    when exists (select 1 from public.resort_requests where user_id = auth.uid() and status = 'declined') then 'declined'
    else 'none' end
$$;
revoke execute on function public.my_resort_status() from public, anon;
grant execute on function public.my_resort_status() to authenticated;
