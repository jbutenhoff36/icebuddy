-- Moderation and limits for launch.
--  1. "Report this" flags on ice reports, photos, names and markup.
--  2. Three flags from different people hide a post until an admin looks.
--  3. Admins (John) review flags in the app: hide, restore or delete.
--  4. Rate limits and length limits.
-- Safe to run more than once. Builds on 20261130_report_trust.sql and the markup migrations.
-- Admins are added separately (not in this file, which is public):
--   insert into private.admins (user_id) select id from auth.users where email = '...';

-- 1. Admins -------------------------------------------------------------------
create table if not exists private.admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  added_at timestamptz not null default now()
);

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from private.admins a where a.user_id = auth.uid())
$$;
grant execute on function public.is_admin() to authenticated;

-- 2. Hidden posts ---------------------------------------------------------------
alter table public.readings add column if not exists hidden_at timestamptz;
alter table public.markups  add column if not exists hidden_at timestamptz;

-- Everyone sees reports that aren't hidden. Signed-in people also see their own hidden ones,
-- and admins see all. Two policies so signed-out visitors never call is_admin(), which they can't run.
drop policy if exists "Readings are public" on public.readings;
create policy "Readings are public" on public.readings for select using (hidden_at is null);
drop policy if exists "See own and admin readings" on public.readings;
create policy "See own and admin readings" on public.readings for select to authenticated
  using (user_id = (select auth.uid()) or (select public.is_admin()));

drop policy if exists "See public and own markup" on public.markups;
create policy "See public and own markup" on public.markups for select
  using (user_id = (select auth.uid())
     or (hidden_at is null and visibility = 'public' and verified_at > now() - interval '150 days'));

-- Only the server and admins change hidden_at. Runs as the caller, so current_user is the app role
-- for app requests and the function owner inside the security definer moderation functions.
create or replace function private.keep_hidden() returns trigger
language plpgsql set search_path = '' as $$
begin
  if current_user in ('anon','authenticated') then
    if tg_op = 'INSERT' then new.hidden_at := null; else new.hidden_at := old.hidden_at; end if;
  end if;
  return new;
end $$;
drop trigger if exists readings_keep_hidden on public.readings;
create trigger readings_keep_hidden before insert or update on public.readings
  for each row execute function private.keep_hidden();
drop trigger if exists markups_keep_hidden on public.markups;
create trigger markups_keep_hidden before insert or update on public.markups
  for each row execute function private.keep_hidden();

-- The map query skips hidden markup (except your own).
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
     and (m.user_id = auth.uid()
          or (m.hidden_at is null and m.visibility = 'public' and m.verified_at > now() - interval '150 days'))
   order by m.official, m.updated_at
   limit 3000
$$;
grant execute on function public.markups_in(double precision, double precision, double precision, double precision) to anon, authenticated;

-- The report view now says whether a report is hidden (owners and admins still see it).
create or replace view public.readings_history with (security_invoker = true) as
 select r.id, r.lake_id, r.user_id, r.inches, r.snow_inches, r.ice, r.note, r.observed_at,
        st_x(r.location) as lon, st_y(r.location) as lat, r.photo_path, p.display_name,
        r.flag, r.confirms, r.disputes, r.hidden_at
   from public.readings r left join public.profiles p on p.id = r.user_id;

-- 3. Flags ----------------------------------------------------------------------
-- kind: 'reading' (the report and its photo), 'markup', or 'name' (target is the person's id).
create table if not exists public.flags (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('reading','markup','name')),
  target uuid not null,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  reason text not null check (reason in ('wrong','dangerous','offensive','photo','spam','private','other')),
  note text check (char_length(note) <= 200),
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  unique (kind, target, user_id)
);
create index if not exists flags_open on public.flags (kind, target) where resolved_at is null;
create index if not exists flags_user on public.flags (user_id, created_at);
alter table public.flags enable row level security;
drop policy if exists "See own flags" on public.flags;
create policy "See own flags" on public.flags for select to authenticated
  using ((select auth.uid()) = user_id);
drop policy if exists "Flag a post" on public.flags;
create policy "Flag a post" on public.flags for insert to authenticated
  with check ((select auth.uid()) = user_id and resolved_at is null);

-- After a flag: rate limit, and hide the post at 3 open flags from different people.
create or replace function private.flag_added() returns trigger
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  if (select count(*) from public.flags f where f.user_id = new.user_id and f.created_at > now() - interval '1 hour') > 30 then
    raise exception 'You''ve reported a lot of posts in the last hour. Try again later.';
  end if;
  select count(distinct f.user_id) into n from public.flags f
   where f.kind = new.kind and f.target = new.target and f.resolved_at is null;
  if n >= 3 then
    if new.kind = 'reading' then
      update public.readings set hidden_at = now() where id = new.target and hidden_at is null;
    elsif new.kind = 'markup' then
      update public.markups set hidden_at = now() where id = new.target and hidden_at is null;
    elsif new.kind = 'name' then
      update public.profiles set display_name = null where id = new.target;
    end if;
  end if;
  return null;
end $$;
drop trigger if exists flags_added on public.flags;
create trigger flags_added after insert on public.flags
  for each row execute function private.flag_added();

-- 4. Admin review ----------------------------------------------------------------
-- Everything with open flags, most flagged first, plus enough to judge it.
create or replace function public.mod_queue()
returns table (kind text, target uuid, flags int, reasons text, notes text, last_flag timestamptz,
               hidden boolean, summary text, photo_path text, lon double precision, lat double precision)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admins only'; end if;
  return query
  with open as (
    select f.kind, f.target, count(*)::int n,
           string_agg(distinct f.reason, ', ') reasons,
           string_agg(f.note, ' | ') filter (where f.note is not null and f.note <> '') notes,
           max(f.created_at) last_flag
      from public.flags f where f.resolved_at is null group by f.kind, f.target)
  select o.kind, o.target, o.n, o.reasons, o.notes, o.last_flag,
         case o.kind when 'reading' then r.hidden_at is not null when 'markup' then m.hidden_at is not null else false end,
         case o.kind
           when 'reading' then coalesce(l.name, r.lake_id) || ': ' || r.inches || ' in'
                               || coalesce(' · "' || r.note || '"', '') || ' · by ' || coalesce(pr.display_name, 'no name')
           when 'markup' then m.kind || coalesce(' "' || m.name || '"', '') || coalesce(' · "' || m.note || '"', '')
                              || ' on ' || coalesce(lm.name, m.lake_id, 'a lake')
           else 'Name: ' || coalesce(pn.display_name, '(already removed)') end,
         r.photo_path,
         coalesce(extensions.st_x(r.location), extensions.st_x(extensions.st_pointonsurface(m.geom))),
         coalesce(extensions.st_y(r.location), extensions.st_y(extensions.st_pointonsurface(m.geom)))
    from open o
    left join public.readings r on o.kind = 'reading' and r.id = o.target
    left join public.lakes l on l.id = r.lake_id
    left join public.profiles pr on pr.id = r.user_id
    left join public.markups m on o.kind = 'markup' and m.id = o.target
    left join public.lakes lm on lm.id = m.lake_id
    left join public.profiles pn on o.kind = 'name' and pn.id = o.target
   order by o.n desc, o.last_flag desc
   limit 200;
end $$;
grant execute on function public.mod_queue() to authenticated;

-- action: 'hide' (keep hidden, close flags), 'restore' (show again, close flags), 'delete' (remove the post).
create or replace function public.mod_act(p_kind text, p_target uuid, p_action text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admins only'; end if;
  if p_action not in ('hide','restore','delete') then raise exception 'Unknown action %', p_action; end if;
  if p_kind = 'reading' then
    if p_action = 'delete' then delete from public.readings where id = p_target;
    else update public.readings set hidden_at = case when p_action = 'hide' then coalesce(hidden_at, now()) end where id = p_target; end if;
  elsif p_kind = 'markup' then
    if p_action = 'delete' then delete from public.markups where id = p_target;
    else update public.markups set hidden_at = case when p_action = 'hide' then coalesce(hidden_at, now()) end where id = p_target; end if;
  elsif p_kind = 'name' then
    if p_action in ('hide','delete') then update public.profiles set display_name = null where id = p_target; end if;
  else raise exception 'Unknown kind %', p_kind;
  end if;
  update public.flags set resolved_at = now() where kind = p_kind and target = p_target and resolved_at is null;
end $$;
grant execute on function public.mod_act(text, uuid, text) to authenticated;
revoke execute on function public.mod_queue() from anon;
revoke execute on function public.mod_act(text, uuid, text) from anon;

-- 5. Limits ---------------------------------------------------------------------
-- Guides can post up to about 100 holes in a session; more than that is a bot or a mistake.
create or replace function private.rate_limit() returns trigger
language plpgsql security definer set search_path = '' as $$
declare n_hour int; n_day int; lim_hour int; lim_day int; what text;
begin
  if new.user_id is null then return new; end if;
  if tg_table_name = 'readings' then
    lim_hour := 150; lim_day := 400; what := 'ice reports';
    select count(*) filter (where created_at > now() - interval '1 hour'), count(*) into n_hour, n_day
      from public.readings where user_id = new.user_id and created_at > now() - interval '1 day';
  else
    lim_hour := 60; lim_day := 300; what := 'markup items';
    select count(*) filter (where created_at > now() - interval '1 hour'), count(*) into n_hour, n_day
      from public.markups where user_id = new.user_id and created_at > now() - interval '1 day';
  end if;
  if n_hour >= lim_hour then
    raise exception 'That''s % % in the last hour, the most IceBuddy takes. Try again a bit later.', n_hour, what;
  end if;
  if n_day >= lim_day then
    raise exception 'That''s % % today, the most IceBuddy takes in a day. Try again tomorrow.', n_day, what;
  end if;
  return new;
end $$;
drop trigger if exists readings_rate_limit on public.readings;
create trigger readings_rate_limit before insert on public.readings
  for each row execute function private.rate_limit();
drop trigger if exists markups_rate_limit on public.markups;
create trigger markups_rate_limit before insert on public.markups
  for each row execute function private.rate_limit();

-- Length limits the app already enforces, now also in the database.
-- NOT VALID: checks new and edited rows without failing on anything already saved.
alter table public.readings drop constraint if exists readings_note_len;
alter table public.readings add constraint readings_note_len check (char_length(note) <= 140) not valid;
alter table public.readings drop constraint if exists readings_inches_range;
alter table public.readings add constraint readings_inches_range check (inches >= 0 and inches <= 60) not valid;
alter table public.readings drop constraint if exists readings_snow_range;
alter table public.readings add constraint readings_snow_range check (snow_inches >= 0 and snow_inches <= 48) not valid;
alter table public.profiles drop constraint if exists profiles_name_len;
alter table public.profiles add constraint profiles_name_len check (char_length(display_name) <= 40) not valid;

-- Public names: no web links, emails or phone numbers, and a short list of slurs and obscenities.
create or replace function private.name_ok() returns trigger
language plpgsql set search_path = '' as $$
declare v text := lower(coalesce(new.display_name, ''));
begin
  new.display_name := nullif(btrim(new.display_name), '');
  if v ~ '(https?:|www\.|\.com\b|@|\d{3}\D?\d{3}\D?\d{4})' then
    raise exception 'Names can''t include links, emails or phone numbers.';
  end if;
  if v ~ '\m(fuck\w*|shit\w*|cunt\w*|nigg\w*|fag\w*|retard\w*|whore\w*|bitch\w*|kike\w*|spic\w*|chink\w*|tranny\w*)\M' then
    raise exception 'Please pick a different name.';
  end if;
  return new;
end $$;
drop trigger if exists profiles_name_ok on public.profiles;
create trigger profiles_name_ok before insert or update of display_name on public.profiles
  for each row execute function private.name_ok();
