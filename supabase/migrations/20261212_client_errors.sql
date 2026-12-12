-- App error log: the web app writes crashes here so we can see problems after launch.
-- Anyone can add a row (signed in or not); nobody can read rows through the app.
-- Read them in the Supabase SQL editor:
--   select * from public.client_errors order by created_at desc limit 50;
-- Safe to run more than once.

create table if not exists public.client_errors (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  user_id uuid default auth.uid(),
  message text not null check (char_length(message) <= 500),
  source text check (char_length(source) <= 300),
  stack text check (char_length(stack) <= 2000),
  page text check (char_length(page) <= 300),
  agent text check (char_length(agent) <= 300),
  app_version text check (char_length(app_version) <= 40)
);
alter table public.client_errors enable row level security;

revoke all on public.client_errors from anon, authenticated;
grant insert (message, source, stack, page, agent, app_version) on public.client_errors to anon, authenticated;

drop policy if exists "Anyone can log an error" on public.client_errors;
create policy "Anyone can log an error" on public.client_errors
  for insert to anon, authenticated
  with check (user_id is not distinct from auth.uid());

-- Flood guard and cleanup: at most 300 rows an hour across everyone (extra rows are
-- dropped quietly), and rows older than 30 days are removed as new ones arrive.
create or replace function private.client_errors_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (select count(*) from public.client_errors where created_at > now() - interval '1 hour') >= 300 then
    return null;
  end if;
  delete from public.client_errors where created_at < now() - interval '30 days';
  return new;
end $$;
revoke execute on function private.client_errors_guard() from public, anon, authenticated;

drop trigger if exists client_errors_guard on public.client_errors;
create trigger client_errors_guard before insert on public.client_errors
  for each row execute function private.client_errors_guard();

create index if not exists client_errors_created_at on public.client_errors (created_at desc);
select 'client_errors ready' as status;
