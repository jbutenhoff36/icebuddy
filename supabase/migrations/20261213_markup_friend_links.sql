-- Send your private markup on a lake to friends with a private link.
--  * One link per person per lake. It shows all of that person's private markup on the lake,
--    including anything they add or change later.
--  * The link holds a random token (122 bits). Anyone who has the link can see the markup, so it
--    is for friends you send it to. Stopping sharing deletes the token; the old link stops working,
--    and sharing again makes a new one.
--  * Friends only see it: they can't edit, confirm or vouch for it. Hidden (moderated) markup
--    never shows. Public markup is unchanged.
-- Safe to run more than once.

create table if not exists public.markup_shares (
  token uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  lake_id text not null check (char_length(lake_id) <= 40),
  created_at timestamptz not null default now(),
  unique (user_id, lake_id)
);
alter table public.markup_shares enable row level security;
drop policy if exists "See own share links" on public.markup_shares;
create policy "See own share links" on public.markup_shares for select to authenticated
  using ((select auth.uid()) = user_id);
drop policy if exists "Make own share links" on public.markup_shares;
create policy "Make own share links" on public.markup_shares for insert to authenticated
  with check ((select auth.uid()) = user_id);
drop policy if exists "Stop own share links" on public.markup_shares;
create policy "Stop own share links" on public.markup_shares for delete to authenticated
  using ((select auth.uid()) = user_id);
revoke all on public.markup_shares from anon;
revoke update on public.markup_shares from authenticated;

-- The private markup behind up to 20 links, in the same shape as markups_in, plus the link it came by.
-- Anyone may call it, but it only returns markup for tokens they already have.
create or replace function public.shared_markups(tokens uuid[])
returns table (id uuid, lake_id text, kind text, name text, note text, vehicle text, visibility text,
               status text, closed_reason text, official boolean, verified_at timestamptz, updated_at timestamptz,
               mine boolean, by_name text, by_trusted boolean, goods int, problems int, geojson json, share_token uuid)
language sql stable security definer set search_path = '' as $$
  select m.id, m.lake_id, m.kind, m.name, m.note, m.vehicle, m.visibility, m.status, m.closed_reason,
         m.official, m.verified_at, m.updated_at,
         m.user_id is not distinct from auth.uid() and m.user_id is not null,
         coalesce(case when m.official then o.name end, p.display_name),
         coalesce(private.is_trusted(m.user_id), false),
         0, 0,
         extensions.st_asgeojson(m.geom, 6)::json,
         s.token
    from public.markup_shares s
    join public.markups m on m.user_id = s.user_id and m.lake_id = s.lake_id
    left join public.profiles p on p.id = m.user_id
    left join public.official_accounts o on o.user_id = m.user_id
   where s.token = any (tokens[1:20])
     and m.visibility = 'private' and m.hidden_at is null
   order by m.updated_at
   limit 3000
$$;
grant execute on function public.shared_markups(uuid[]) to anon, authenticated;
