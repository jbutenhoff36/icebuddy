-- Edit your own ice report.
-- The "Edit own readings" policy (owner only) already exists. This adds the rules around it:
--  1. An edit can change the thickness, snow, ice type, note and photo. The lake, spot, time and owner stay put.
--  2. Edited reports get edited_at, so the app can show "edited".
--  3. A new thickness clears earlier "I saw this too" votes (they confirmed the old number) and is
--     checked again for being far off the rest of the lake. "Doesn't match" votes stay.
--  4. The trust guard from 20261205 is kept: people still can't set their own flag or vote counts,
--     and hidden_at stays server-only (private.keep_hidden). Rate limits only count new reports.
-- Safe to run more than once.

alter table public.readings add column if not exists edited_at timestamptz;

-- 1 and 2. Runs as the caller, so current_user is the app role for app requests.
-- Fires before readings_inside_lake, readings_keep_hidden and readings_trust (alphabetical order).
create or replace function private.reading_edit() returns trigger
language plpgsql set search_path = '' as $$
begin
  if current_user in ('anon','authenticated') then
    new.id := old.id; new.user_id := old.user_id; new.lake_id := old.lake_id; new.location := old.location;
    new.observed_at := old.observed_at; new.created_at := old.created_at; new.edited_at := old.edited_at;
    if (new.inches, new.snow_inches, new.ice, new.note, new.photo_path)
       is distinct from (old.inches, old.snow_inches, old.ice, old.note, old.photo_path) then
      new.edited_at := now();
    end if;
  end if;
  return new;
end $$;
drop trigger if exists readings_edit on public.readings;
create trigger readings_edit before update on public.readings
  for each row execute function private.reading_edit();

-- 3. The trust guard, as in 20261205, plus: when the owner changes the thickness, confirms count as 0
--    so the outlier check runs on the new number.
create or replace function private.reading_trust() returns trigger
language plpgsql security definer set search_path = '' as $$
declare n int; med numeric; recent int;
  caller text := coalesce(nullif(current_setting('request.jwt.claim.role', true), ''),
                          nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role');
begin
  if tg_op = 'UPDATE' then
    -- people can edit their own report, but never its flag or vote counts
    if pg_trigger_depth() = 1 and caller in ('anon','authenticated') then
      new.flag := old.flag; new.confirms := old.confirms; new.disputes := old.disputes;
      if new.inches is distinct from old.inches then new.confirms := 0; end if;
    end if;
    if new.inches is not distinct from old.inches or new.confirms > new.disputes then return new; end if;
  else
    new.confirms := 0; new.disputes := 0; new.flag := null;
  end if;

  select count(*), percentile_cont(0.5) within group (order by r.inches)
    into n, med
    from public.readings r
   where r.lake_id = new.lake_id and r.id <> new.id
     and r.user_id is distinct from new.user_id
     and r.observed_at between new.observed_at - interval '72 hours' and new.observed_at
     and not (r.disputes >= 3 and r.disputes > r.confirms);
  if n >= 3 and abs(new.inches - med) > greatest(4, 0.5 * med) then
    new.flag := 'outlier';
  elsif tg_op = 'UPDATE' and new.flag = 'outlier' then
    new.flag := null;
  end if;

  if tg_op = 'INSERT' and new.user_id is not null then
    select count(*) into recent from public.readings r
     where r.user_id = new.user_id and r.created_at > now() - interval '10 minutes';
    if recent >= 10 then
      if new.flag is null then new.flag := 'burst'; end if;
      update public.readings r set flag = 'burst'
       where r.user_id = new.user_id and r.created_at > now() - interval '10 minutes'
         and r.flag is null and r.confirms <= r.disputes;
    end if;
  end if;
  return new;
end $$;

-- 3. Drop the confirm votes themselves, so the counts stay in step with the votes table.
create or replace function private.reading_edit_votes() returns trigger
language plpgsql security definer set search_path = '' as $$
declare caller text := coalesce(nullif(current_setting('request.jwt.claim.role', true), ''),
                                nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role');
begin
  if pg_trigger_depth() = 1 and caller in ('anon','authenticated') and new.inches is distinct from old.inches then
    delete from public.report_votes v where v.reading_id = new.id and v.kind = 'confirm';
  end if;
  return null;
end $$;
drop trigger if exists readings_edit_votes on public.readings;
create trigger readings_edit_votes after update of inches on public.readings
  for each row execute function private.reading_edit_votes();

-- 2. The report view gains edited_at (added last, so the view can be replaced in place).
create or replace view public.readings_history with (security_invoker = true) as
 select r.id, r.lake_id, r.user_id, r.inches, r.snow_inches, r.ice, r.note, r.observed_at,
        st_x(r.location) as lon, st_y(r.location) as lat, r.photo_path, p.display_name,
        r.flag, r.confirms, r.disputes, r.hidden_at, r.edited_at
   from public.readings r left join public.profiles p on p.id = r.user_id;
