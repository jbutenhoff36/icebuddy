-- Video links on ice reports (John, 2026-12-12). Links only, no uploads: free Supabase storage is too small.
-- Run AFTER 20261212_edit_own_reports.sql. Safe to run more than once.
--  1. readings.video_url: an https link to YouTube, TikTok, Facebook or Instagram, at most 300 characters.
--     The app checks the same rule; this keeps anyone calling the API directly to it too.
--  2. Changing the link counts as an edit (shows "edited").
--  3. The report view gains video_url (added last, so the view can be replaced in place).

-- 1.
alter table public.readings add column if not exists video_url text;
alter table public.readings drop constraint if exists readings_video_url_ok;
alter table public.readings add constraint readings_video_url_ok check (
  video_url is null or (
    char_length(video_url) <= 300
    and video_url !~ '[[:space:]<>"]'
    and video_url ~* '^https://([a-z0-9-]+\.)*(youtube\.com|youtu\.be|tiktok\.com|facebook\.com|fb\.watch|instagram\.com)(/[^[:space:]]*)?$'
  )
);

-- 2. Same as in 20261212_edit_own_reports.sql, with video_url added to what counts as an edit.
create or replace function private.reading_edit() returns trigger
language plpgsql set search_path = '' as $$
begin
  if current_user in ('anon','authenticated') then
    new.id := old.id; new.user_id := old.user_id; new.lake_id := old.lake_id; new.location := old.location;
    new.observed_at := old.observed_at; new.created_at := old.created_at; new.edited_at := old.edited_at;
    if (new.inches, new.snow_inches, new.ice, new.note, new.photo_path, new.video_url)
       is distinct from (old.inches, old.snow_inches, old.ice, old.note, old.photo_path, old.video_url) then
      new.edited_at := now();
    end if;
  end if;
  return new;
end $$;

-- 3.
create or replace view public.readings_history with (security_invoker = true) as
 select r.id, r.lake_id, r.user_id, r.inches, r.snow_inches, r.ice, r.note, r.observed_at,
        st_x(r.location) as lon, st_y(r.location) as lat, r.photo_path, p.display_name,
        r.flag, r.confirms, r.disputes, r.hidden_at, r.edited_at, r.video_url
   from public.readings r left join public.profiles p on p.id = r.user_id;

-- 4. Admin review: flagged reports show their video link in the summary, so a bad link can be judged.
--    Same as in 20261207_moderation.sql apart from that one line.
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
                               || coalesce(' · "' || r.note || '"', '') || coalesce(' · video: ' || r.video_url, '')
                               || ' · by ' || coalesce(pr.display_name, 'no name')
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
