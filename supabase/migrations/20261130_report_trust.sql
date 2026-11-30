-- Report trust: "I saw this too" / "Doesn't match" votes, plus server-set flags for
-- outliers and rapid-fire batches. The app and notify-alerts turn these into weights.

alter table public.readings
  add column if not exists flag text check (flag in ('outlier','burst')),
  add column if not exists confirms int not null default 0,
  add column if not exists disputes int not null default 0;

create table if not exists public.report_votes (
  reading_id uuid not null references public.readings(id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  kind text not null check (kind in ('confirm','dispute')),
  created_at timestamptz not null default now(),
  primary key (reading_id, user_id)
);
create index if not exists report_votes_user on public.report_votes(user_id);
alter table public.report_votes enable row level security;

-- Votes are private; everyone sees only the counts on readings.
create policy "See own votes" on public.report_votes for select to authenticated using ((select auth.uid()) = user_id);
create policy "Vote on others' reports" on public.report_votes for insert to authenticated
  with check ((select auth.uid()) = user_id
    and not exists (select 1 from public.readings r where r.id = reading_id and r.user_id = (select auth.uid())));
create policy "Change own vote" on public.report_votes for update to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "Remove own vote" on public.report_votes for delete to authenticated using ((select auth.uid()) = user_id);

-- Tunable rules
--   outlier: at least 3 reports from other people on the lake in the 72 hours before,
--            and this one is more than max(4 in, 50% of their median) away from that median
--   burst:   more than 10 reports from one person in 10 minutes flags the whole batch
create or replace function private.reading_trust() returns trigger
language plpgsql security definer set search_path = '' as $$
declare n int; med numeric; recent int;
begin
  if tg_op = 'UPDATE' then
    -- people can edit their own report, but never its flag or vote counts
    if current_user in ('anon','authenticated') then
      new.flag := old.flag; new.confirms := old.confirms; new.disputes := old.disputes;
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

drop trigger if exists readings_trust on public.readings;
create trigger readings_trust before insert or update on public.readings
  for each row execute function private.reading_trust();

-- Keep counts in sync with votes. A confirm on one report of a batch clears the
-- burst flag on that person's other reports on the same lake within 12 hours.
create or replace function private.vote_counts() returns trigger
language plpgsql security definer set search_path = '' as $$
declare rid uuid := coalesce(new.reading_id, old.reading_id); rr public.readings;
begin
  update public.readings r set
    confirms = (select count(*) from public.report_votes v where v.reading_id = rid and v.kind = 'confirm'),
    disputes = (select count(*) from public.report_votes v where v.reading_id = rid and v.kind = 'dispute')
   where r.id = rid returning * into rr;
  if tg_op <> 'DELETE' and new.kind = 'confirm' and rr.flag = 'burst' and rr.confirms > rr.disputes then
    update public.readings r set flag = null
     where r.user_id = rr.user_id and r.lake_id = rr.lake_id and r.flag = 'burst'
       and r.observed_at between rr.observed_at - interval '12 hours' and rr.observed_at + interval '12 hours';
  end if;
  return null;
end $$;

drop trigger if exists report_votes_counts on public.report_votes;
create trigger report_votes_counts after insert or update or delete on public.report_votes
  for each row execute function private.vote_counts();

create or replace view public.readings_history with (security_invoker = true) as
 select r.id, r.lake_id, r.user_id, r.inches, r.snow_inches, r.ice, r.note, r.observed_at,
        st_x(r.location) as lon, st_y(r.location) as lat, r.photo_path, p.display_name,
        r.flag, r.confirms, r.disputes
   from public.readings r left join public.profiles p on p.id = r.user_id;
