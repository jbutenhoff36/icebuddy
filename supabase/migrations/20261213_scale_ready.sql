-- Getting ready for a fast jump in users (Dec 13 2026). Applied to project icebuddy the same day.
--
-- 1. readings.updated_at, kept current by a trigger (vote counts, edits and flags all touch it), and shown in
--    readings_history. The app's 2-minute refresh asks only for reports changed since its last look instead of
--    downloading every report in Minnesota again. Old app versions ignore the new column.
-- 2. Indexes for the queries every visitor and every new report run:
--    readings_history by observed_at (the statewide "last 30 days" list), and the per-person rate limit and
--    burst checks (user_id + created_at).
-- 3. client_errors insert policy reads auth.uid() once per statement instead of once per row (advisor 0003).
--
-- Undo:
--   drop index if exists public.readings_observed_at_idx, public.readings_user_created_idx, public.readings_updated_at_idx;
--   drop trigger if exists readings_touch on public.readings; drop function if exists private.touch_updated_at();
--   (recreate readings_history without updated_at, then) alter table public.readings drop column updated_at;
--   recreate the client_errors policy with auth.uid() in place of (select auth.uid()).

alter table public.readings add column if not exists updated_at timestamptz not null default now();

create or replace function private.touch_updated_at() returns trigger
language plpgsql security definer set search_path to '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists readings_touch on public.readings;
create trigger readings_touch before update on public.readings
  for each row execute function private.touch_updated_at();

create index if not exists readings_observed_at_idx on public.readings (observed_at desc);
create index if not exists readings_user_created_idx on public.readings (user_id, created_at desc);
create index if not exists readings_updated_at_idx on public.readings (updated_at);

create or replace view public.readings_history with (security_invoker = true) as
 select r.id, r.lake_id, r.user_id, r.inches, r.snow_inches, r.ice, r.note, r.observed_at,
    extensions.st_x(r.location) as lon, extensions.st_y(r.location) as lat, r.photo_path, p.display_name, r.flag,
    r.confirms, r.disputes, r.hidden_at, r.edited_at, r.video_url, r.updated_at
   from public.readings r
   left join public.profiles p on p.id = r.user_id;

drop policy if exists "Anyone can log an error" on public.client_errors;
create policy "Anyone can log an error" on public.client_errors for insert to anon, authenticated
  with check (not (user_id is distinct from (select auth.uid())));
