-- Copyright (DMCA safe harbor) for posts on IceBuddy.
--  1. "Someone else's photo, video or content" is a new reason in Report this.
--  2. Admins can take a post down for copyright from Flagged posts. It's hidden, not deleted, so it can
--     come back if the poster sends a valid counter-notice. Each takedown is a strike against the poster.
--  3. Repeat infringers: after 3 copyright strikes a person can't post or edit reports or markup any more.
--  4. Putting a post back after a counter-notice clears its strike (and the block, if they drop below 3).
-- Builds on 20261207_moderation.sql and 20261213_admin_roles.sql. Safe to run more than once.
-- Nothing here deletes data. Apply it in the Supabase SQL editor (or with the CLI) when you merge.

-- 1. New report reason --------------------------------------------------------------
alter table public.flags drop constraint if exists flags_reason_check;
alter table public.flags add constraint flags_reason_check
  check (reason in ('wrong','dangerous','offensive','photo','spam','private','copyright','other'));

-- 2. Strikes and blocked posters (private: not reachable from the app) ----------------
create table if not exists private.copyright_strikes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('reading','markup')),
  target uuid not null,
  note text,
  photo_path text,
  created_by uuid,
  created_at timestamptz not null default now(),
  cleared_at timestamptz,
  cleared_by uuid
);
create index if not exists copyright_strikes_user on private.copyright_strikes (user_id) where cleared_at is null;
create unique index if not exists copyright_strikes_open_target on private.copyright_strikes (kind, target) where cleared_at is null;
alter table private.copyright_strikes enable row level security;

create table if not exists private.blocked_posters (
  user_id uuid primary key references auth.users(id) on delete cascade,
  reason text not null,
  blocked_at timestamptz not null default now(),
  blocked_by uuid
);
alter table private.blocked_posters enable row level security;

-- Blocked people can't add or edit reports or markup. Checks who is signed in (auth.uid()), not whose post it
-- is, so admins and other people's actions (confirming a report, say) still work on a blocked person's old posts.
-- (current_user can't be used here: inside a security definer function it is the function's owner.)
create or replace function private.not_blocked() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from private.blocked_posters b where b.user_id = auth.uid()) then
    raise exception 'Your account can''t post on IceBuddy any more because of repeated copyright complaints. See icebuddy.onrender.com/copyright.html.';
  end if;
  return new;
end $$;
drop trigger if exists readings_not_blocked on public.readings;
create trigger readings_not_blocked before insert or update on public.readings
  for each row execute function private.not_blocked();
drop trigger if exists markups_not_blocked on public.markups;
create trigger markups_not_blocked before insert or update on public.markups
  for each row execute function private.not_blocked();

-- 3. Copyright takedown -------------------------------------------------------------------
-- Hides the post, closes its flags, records a strike against whoever posted it, and blocks them at 3 strikes.
-- Returns the poster's open strike count and the photo path (the app deletes the photo file, since photos are public links).
create or replace function public.mod_copyright(p_kind text, p_target uuid, p_note text default null)
returns table (strikes int, blocked boolean, photo_path text)
language plpgsql security definer set search_path = '' as $$
declare owner uuid; photo text; n int; is_blocked boolean := false;
begin
  if not public.is_admin() then raise exception 'Admins only'; end if;
  if p_kind = 'reading' then
    select r.user_id, r.photo_path into owner, photo from public.readings r where r.id = p_target;
    if not found then raise exception 'That report is already gone.'; end if;
    update public.readings set hidden_at = coalesce(hidden_at, now()) where id = p_target;
  elsif p_kind = 'markup' then
    select m.user_id into owner from public.markups m where m.id = p_target;
    if not found then raise exception 'That markup is already gone.'; end if;
    update public.markups set hidden_at = coalesce(hidden_at, now()) where id = p_target;
  else
    raise exception 'Copyright takedowns are for ice reports and markup.';
  end if;
  update public.flags set resolved_at = now() where kind = p_kind and target = p_target and resolved_at is null;
  if owner is not null then
    insert into private.copyright_strikes (user_id, kind, target, note, photo_path, created_by)
    values (owner, p_kind, p_target, nullif(btrim(p_note), ''), photo, auth.uid())
    on conflict do nothing;
    select count(*)::int into n from private.copyright_strikes s where s.user_id = owner and s.cleared_at is null;
    if n >= 3 then
      insert into private.blocked_posters (user_id, reason, blocked_by)
      values (owner, 'copyright: ' || n || ' strikes', auth.uid()) on conflict (user_id) do nothing;
      is_blocked := true;
    end if;
  end if;
  return query select coalesce(n, 0), is_blocked, photo;
end $$;
revoke execute on function public.mod_copyright(text, uuid, text) from public, anon;
grant execute on function public.mod_copyright(text, uuid, text) to authenticated;

-- 4. Put a post back after a valid counter-notice ---------------------------------------------
-- Shows the post again, clears its strike, and lifts a copyright block if they're now under 3.
-- A photo removed at takedown doesn't come back; the poster can add it again.
create or replace function public.mod_copyright_restore(p_kind text, p_target uuid) returns int
language plpgsql security definer set search_path = '' as $$
declare owner uuid; n int;
begin
  if not public.is_admin() then raise exception 'Admins only'; end if;
  update private.copyright_strikes set cleared_at = now(), cleared_by = auth.uid()
   where kind = p_kind and target = p_target and cleared_at is null
   returning user_id into owner;
  if p_kind = 'reading' then update public.readings set hidden_at = null where id = p_target;
  elsif p_kind = 'markup' then update public.markups set hidden_at = null where id = p_target;
  else raise exception 'Unknown kind %', p_kind; end if;
  if owner is null then return 0; end if;
  select count(*)::int into n from private.copyright_strikes s where s.user_id = owner and s.cleared_at is null;
  if n < 3 then delete from private.blocked_posters where user_id = owner and reason like 'copyright:%'; end if;
  return n;
end $$;
revoke execute on function public.mod_copyright_restore(text, uuid) from public, anon;
grant execute on function public.mod_copyright_restore(text, uuid) to authenticated;

-- Copyright takedowns waiting on a possible counter-notice: the last 120 days, newest first.
create or replace function public.mod_copyright_list()
returns table (kind text, target uuid, poster text, strikes int, blocked boolean, note text, created_at timestamptz, summary text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admins only'; end if;
  return query
  select s.kind, s.target, coalesce(p.display_name, 'no name'),
         (select count(*)::int from private.copyright_strikes x where x.user_id = s.user_id and x.cleared_at is null),
         exists (select 1 from private.blocked_posters b where b.user_id = s.user_id),
         s.note, s.created_at,
         case s.kind
           when 'reading' then coalesce(l.name, r.lake_id, '(deleted)') || coalesce(': ' || r.inches || ' in', '') || coalesce(' · "' || r.note || '"', '')
           else coalesce(m.kind, 'markup') || coalesce(' "' || m.name || '"', '') || coalesce(' on ' || coalesce(lm.name, m.lake_id), ' (deleted)') end
    from private.copyright_strikes s
    left join public.profiles p on p.id = s.user_id
    left join public.readings r on s.kind = 'reading' and r.id = s.target
    left join public.lakes l on l.id = r.lake_id
    left join public.markups m on s.kind = 'markup' and m.id = s.target
    left join public.lakes lm on lm.id = m.lake_id
   where s.cleared_at is null and s.created_at > now() - interval '120 days'
   order by s.created_at desc
   limit 100;
end $$;
revoke execute on function public.mod_copyright_list() from public, anon;
grant execute on function public.mod_copyright_list() to authenticated;
