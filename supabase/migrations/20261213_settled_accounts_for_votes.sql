-- Applied to the live database on 2026-12-13 (Supabase migration settled_accounts_for_votes_and_flags).
-- Kept here so rebuilding the database from these files brings it back. Safe to run more than once.
-- IceBuddy: only settled accounts can sway community signals
-- "Settled" = email confirmed, not anonymous, not banned, account at least 3 days old.
-- Effects:
--   * Confirm/dispute votes on reports and good/problem checks on markups are refused
--     from accounts that aren't settled yet, with a friendly message.
--   * Anyone signed in can still flag a post (admins still see it in the mod queue),
--     but only settled accounts count toward the 3 flags that hide a post automatically.

begin;

-- 1. Who counts
create or replace function private.counts_as_voter(uid uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from auth.users u
     where u.id = uid
       and u.email_confirmed_at is not null
       and not coalesce(u.is_anonymous, false)
       and (u.banned_until is null or u.banned_until < now())
       and u.created_at <= now() - interval '3 days'
  )
$$;
revoke all on function private.counts_as_voter(uuid) from public, anon, authenticated;

-- 2. Refuse votes and markup checks from accounts that aren't settled
create or replace function private.require_settled_account()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare caller text := coalesce(nullif(current_setting('request.jwt.claim.role', true), ''),
                                nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role');
begin
  if caller in ('anon', 'authenticated') and not private.counts_as_voter(new.user_id) then
    raise exception 'You can vote on reports and markups once your account is 3 days old and your email is confirmed.'
      using errcode = 'check_violation';
  end if;
  return new;
end $$;
revoke all on function private.require_settled_account() from public, anon, authenticated;

drop trigger if exists report_votes_settled on public.report_votes;
create trigger report_votes_settled
  before insert or update of kind on public.report_votes
  for each row execute function private.require_settled_account();

drop trigger if exists markup_checks_settled on public.markup_checks;
create trigger markup_checks_settled
  before insert or update of kind on public.markup_checks
  for each row execute function private.require_settled_account();

-- 3. Auto-hide counts only settled flaggers (rest of the function unchanged)
create or replace function private.flag_added()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare n int;
begin
  if (select count(*) from public.flags f where f.user_id = new.user_id and f.created_at > now() - interval '1 hour') > 30 then
    raise exception 'You''ve reported a lot of posts in the last hour. Try again later.';
  end if;
  select count(distinct f.user_id) into n from public.flags f
   where f.kind = new.kind and f.target = new.target and f.resolved_at is null
     and private.counts_as_voter(f.user_id);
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

commit;

-- ROLLBACK (if needed):
-- drop trigger if exists report_votes_settled on public.report_votes;
-- drop trigger if exists markup_checks_settled on public.markup_checks;
-- drop function if exists private.require_settled_account();
-- then re-create private.flag_added() without the "and private.counts_as_voter(f.user_id)" line,
-- and: drop function if exists private.counts_as_voter(uuid);
