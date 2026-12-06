-- Lake markup: ice roads, trails, pressure ridges, bridges, hazards, areas and text labels.
-- Step 1 of the ice roads plan. Nothing in existing tables changes.
--
-- Fading is done in the app from verified_at (solid for 3 days, then grey and "old").
-- Nothing is returned to anyone but its owner once it is about 5 months (150 days) unchecked.

create table if not exists public.markups (
  id uuid primary key default gen_random_uuid(),
  lake_id text references public.lakes(id) on delete set null,
  user_id uuid default auth.uid() references auth.users(id) on delete cascade,
  kind text not null check (kind in ('road','trail','ridge','bridge','hazard','area','label')),
  geom extensions.geometry(Geometry,4326) not null,
  name text check (char_length(name) <= 60),
  note text check (char_length(note) <= 280),
  vehicle text check (vehicle in ('walk','atv','car','truck')),
  visibility text not null default 'public' check (visibility in ('private','public')),
  status text not null default 'open' check (status in ('open','closed')),
  closed_reason text check (char_length(closed_reason) <= 120),
  official boolean not null default false,          -- "Official resort markup", set only by John
  verified_at timestamptz not null default now(),   -- last time someone said it is still right
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  history jsonb not null default '[]'               -- up to 10 earlier shapes, newest first, for undo
);
create index if not exists markups_geom on public.markups using gist (geom);
create index if not exists markups_lake on public.markups (lake_id);
create index if not exists markups_user on public.markups (user_id);
alter table public.markups enable row level security;

create policy "See public and own markup" on public.markups for select
  using (user_id = (select auth.uid())
     or (visibility = 'public' and verified_at > now() - interval '150 days'));
create policy "Add own markup" on public.markups for insert to authenticated
  with check (user_id = (select auth.uid()));
create policy "Edit own markup" on public.markups for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "Delete own markup" on public.markups for delete to authenticated
  using (user_id = (select auth.uid()));

-- "Still good" / "Problem here" from other people (buttons come in step 3).
create table if not exists public.markup_checks (
  markup_id uuid not null references public.markups(id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  kind text not null check (kind in ('good','problem')),
  note text check (char_length(note) <= 200),
  created_at timestamptz not null default now(),
  primary key (markup_id, user_id)
);
create index if not exists markup_checks_user on public.markup_checks(user_id);
alter table public.markup_checks enable row level security;
create policy "See own checks" on public.markup_checks for select to authenticated
  using ((select auth.uid()) = user_id);
create policy "Check others' markup" on public.markup_checks for insert to authenticated
  with check ((select auth.uid()) = user_id
    and exists (select 1 from public.markups m where m.id = markup_id
                and m.visibility = 'public' and m.user_id is distinct from (select auth.uid())));
create policy "Change own check" on public.markup_checks for update to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "Remove own check" on public.markup_checks for delete to authenticated
  using ((select auth.uid()) = user_id);

-- Shape rules, lake lookup, server-only columns, edit history.
-- Runs as the caller (not security definer) so current_user tells app users apart from
-- the server-side "Still good" trigger and the dashboard.
create or replace function private.markup_guard() returns trigger
language plpgsql set search_path = '' as $$
declare t text; client boolean := current_user in ('anon','authenticated');
begin
  new.geom := extensions.st_setsrid(new.geom, 4326);
  t := extensions.geometrytype(new.geom);
  if not (
       (new.kind in ('road','trail','ridge') and t = 'LINESTRING')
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
drop trigger if exists markups_guard on public.markups;
create trigger markups_guard before insert or update on public.markups
  for each row execute function private.markup_guard();

-- A "Still good" from someone else counts as a reconfirm.
create or replace function private.markup_check_added() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.kind = 'good' then
    update public.markups set verified_at = now() where id = new.markup_id;
  end if;
  return new;
end $$;
drop trigger if exists markup_checks_added on public.markup_checks;
create trigger markup_checks_added after insert or update of kind on public.markup_checks
  for each row execute function private.markup_check_added();

-- "Trusted user": confirmed by at least 3 different people, across their reports and markup.
create or replace function private.is_trusted(uid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select count(distinct u) >= 3 from (
    select v.user_id u from public.report_votes v join public.readings r on r.id = v.reading_id
     where r.user_id = uid and v.kind = 'confirm' and v.user_id <> uid
    union
    select c.user_id from public.markup_checks c join public.markups m on m.id = c.markup_id
     where m.user_id = uid and c.kind = 'good' and c.user_id <> uid
  ) s
$$;

-- Everything the map needs in one box. Applies the same visibility rule as the table.
create or replace function public.markups_in(w double precision, s double precision, e double precision, n double precision)
returns table (id uuid, lake_id text, kind text, name text, note text, vehicle text, visibility text,
               status text, closed_reason text, official boolean, verified_at timestamptz, updated_at timestamptz,
               mine boolean, by_name text, by_trusted boolean, goods int, problems int, geojson json)
language sql stable security definer set search_path = '' as $$
  select m.id, m.lake_id, m.kind, m.name, m.note, m.vehicle, m.visibility, m.status, m.closed_reason,
         m.official, m.verified_at, m.updated_at,
         m.user_id is not distinct from auth.uid() and m.user_id is not null,
         p.display_name, coalesce(private.is_trusted(m.user_id), false),
         (select count(*)::int from public.markup_checks c where c.markup_id = m.id and c.kind = 'good'),
         (select count(*)::int from public.markup_checks c where c.markup_id = m.id and c.kind = 'problem'
             and c.created_at > m.verified_at),
         extensions.st_asgeojson(m.geom, 6)::json
    from public.markups m left join public.profiles p on p.id = m.user_id
   where m.geom operator(extensions.&&) extensions.st_makeenvelope(w, s, e, n, 4326)
     and (m.user_id = auth.uid() or (m.visibility = 'public' and m.verified_at > now() - interval '150 days'))
   order by m.official, m.updated_at
   limit 3000
$$;
grant execute on function public.markups_in(double precision, double precision, double precision, double precision) to anon, authenticated;
revoke execute on function private.is_trusted(uuid) from public;
