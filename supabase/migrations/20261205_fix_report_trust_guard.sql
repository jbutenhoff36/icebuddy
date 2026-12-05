-- Fix: people could change their own report's flag and vote counts.
-- private.reading_trust is SECURITY DEFINER, so inside it current_user is the
-- function owner, never 'anon' or 'authenticated', and the guard never ran.
-- Now the guard reads the caller's role from the request JWT, and only for a
-- direct update (trigger depth 1). Updates made by the vote_counts trigger
-- and by this trigger's own burst flagging run deeper and still go through.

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

