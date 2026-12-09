-- Suggested edits: markup stays locked to the person who drew it. Anyone signed in can suggest
-- a change to someone else's public markup; the creator accepts or declines it.
-- Also: resort badge requests need a phone number. Safe to run more than once.

create table if not exists public.markup_suggestions (
  id uuid primary key default gen_random_uuid(),
  markup_id uuid not null references public.markups(id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  geom extensions.geometry(Geometry,4326),               -- proposed shape (null = keep the shape)
  name text check (char_length(name) <= 60),             -- proposed name and note (what the item would say)
  note text check (char_length(note) <= 280),
  message text check (char_length(message) <= 280),     -- "what changed?" from the suggester
  status text not null default 'pending' check (status in ('pending','accepted','declined')),
  created_at timestamptz not null default now(),
  decided_at timestamptz
);
create index if not exists markup_suggestions_markup on public.markup_suggestions (markup_id) where status = 'pending';
create index if not exists markup_suggestions_user on public.markup_suggestions (user_id);
alter table public.markup_suggestions enable row level security;

drop policy if exists "See own and received suggestions" on public.markup_suggestions;
create policy "See own and received suggestions" on public.markup_suggestions for select to authenticated
  using (user_id = (select auth.uid())
     or exists (select 1 from public.markups m where m.id = markup_id and m.user_id = (select auth.uid())));
drop policy if exists "Suggest on others' public markup" on public.markup_suggestions;
create policy "Suggest on others' public markup" on public.markup_suggestions for insert to authenticated
  with check (user_id = (select auth.uid()) and status = 'pending' and decided_at is null
    and exists (select 1 from public.markups m where m.id = markup_id
                and m.visibility = 'public' and m.user_id is distinct from (select auth.uid())));
drop policy if exists "Withdraw own suggestion" on public.markup_suggestions;
create policy "Withdraw own suggestion" on public.markup_suggestions for delete to authenticated
  using (user_id = (select auth.uid()) and status = 'pending');

-- One open suggestion per person per item: a new one replaces your earlier pending one.
create or replace function private.markup_suggestion_added() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.geom is not null then
    new.geom := extensions.st_setsrid(new.geom, 4326);
    if extensions.st_npoints(new.geom) > 5000 or not extensions.st_isvalid(new.geom) then
      raise exception 'That shape can''t be used.';
    end if;
  end if;
  delete from public.markup_suggestions
   where markup_id = new.markup_id and user_id = new.user_id and status = 'pending';
  return new;
end $$;
drop trigger if exists markup_suggestions_added on public.markup_suggestions;
create trigger markup_suggestions_added before insert on public.markup_suggestions
  for each row execute function private.markup_suggestion_added();

-- Pending suggestions on my markup (with both shapes, for review).
create or replace function public.my_markup_suggestions()
returns table (id uuid, markup_id uuid, lake_id text, kind text, cur_name text, cur_note text,
               name text, note text, message text, created_at timestamptz, by_name text,
               cur_geojson json, geojson json)
language sql stable security definer set search_path = '' as $$
  select s.id, m.id, m.lake_id, m.kind, m.name, m.note, s.name, s.note, s.message, s.created_at,
         coalesce(p.display_name, 'An IceBuddy user'),
         extensions.st_asgeojson(m.geom, 6)::json,
         case when s.geom is null then null else extensions.st_asgeojson(s.geom, 6)::json end
    from public.markup_suggestions s
    join public.markups m on m.id = s.markup_id
    left join public.profiles p on p.id = s.user_id
   where s.status = 'pending' and m.user_id = auth.uid()
   order by s.created_at desc
   limit 100
$$;
revoke execute on function public.my_markup_suggestions() from public, anon;
grant execute on function public.my_markup_suggestions() to authenticated;

-- The creator accepts (applies it, keeping the old shape in history) or declines.
create or replace function public.decide_markup_suggestion(sid uuid, accept boolean) returns text
language plpgsql security definer set search_path = '' as $$
declare s public.markup_suggestions; owner uuid;
begin
  select * into s from public.markup_suggestions where id = sid and status = 'pending';
  if not found then raise exception 'That suggestion is no longer waiting.'; end if;
  select user_id into owner from public.markups where id = s.markup_id;
  if owner is distinct from auth.uid() then raise exception 'Only the person who drew it can decide.'; end if;
  if accept then
    update public.markups
       set geom = coalesce(s.geom, geom), name = s.name, note = s.note, verified_at = now()
     where id = s.markup_id;
  end if;
  update public.markup_suggestions set status = case when accept then 'accepted' else 'declined' end, decided_at = now()
   where id = sid;
  return case when accept then 'accepted' else 'declined' end;
end $$;
revoke execute on function public.decide_markup_suggestion(uuid, boolean) from public, anon;
grant execute on function public.decide_markup_suggestion(uuid, boolean) to authenticated;

-- Resort badge requests: a phone number is required so John can call to verify.
drop policy if exists "Send resort request" on public.resort_requests;
create policy "Send resort request" on public.resort_requests for insert to authenticated
  with check (user_id = (select auth.uid()) and status = 'pending' and decided_at is null
              and char_length(regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g')) >= 10);

-- Admin override: remove someone's markup (spam, abuse, dangerous). Logged with the reason and
-- a copy of what was removed, in private.markup_removals (dashboard only).
create table if not exists private.markup_removals (
  id uuid primary key default gen_random_uuid(),
  markup jsonb not null,
  reason text not null,
  removed_by uuid,
  removed_at timestamptz not null default now()
);
alter table private.markup_removals enable row level security;
create or replace function public.admin_remove_markup(mid uuid, reason text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare row_json jsonb;
begin
  if not exists (select 1 from private.admins where user_id = auth.uid()) then
    raise exception 'Only admins can do that.';
  end if;
  if char_length(coalesce(trim(reason), '')) < 3 then raise exception 'Give a reason.'; end if;
  select to_jsonb(m) - 'geom' || jsonb_build_object('geojson', extensions.st_asgeojson(m.geom)::jsonb)
    into row_json from public.markups m where m.id = mid;
  if row_json is null then raise exception 'No such markup.'; end if;
  insert into private.markup_removals (markup, reason, removed_by) values (row_json, trim(reason), auth.uid());
  delete from public.markups where id = mid;
  return true;
end $$;
revoke execute on function public.admin_remove_markup(uuid, text) from public, anon;
grant execute on function public.admin_remove_markup(uuid, text) to authenticated;

-- Verification + advertising: resorts post an IceBuddy link or shout-out and share the post's link.
alter table public.resort_requests add column if not exists shoutout_url text check (char_length(shoutout_url) <= 300);
drop function if exists public.admin_resort_requests();
create function public.admin_resort_requests()
returns table (id uuid, business text, contact text, phone text, website text, lakes text, note text,
               status text, created_at timestamptz, decided_at timestamptz, email text, display_name text, markup_count int,
               shoutout_url text)
language sql stable security definer set search_path = '' as $$
  select r.id, r.business, r.contact, r.phone, r.website, r.lakes, r.note, r.status, r.created_at, r.decided_at,
         u.email::text, p.display_name,
         (select count(*)::int from public.markups m where m.user_id = r.user_id),
         r.shoutout_url
    from public.resort_requests r
    join auth.users u on u.id = r.user_id
    left join public.profiles p on p.id = r.user_id
   where exists (select 1 from private.admins a where a.user_id = auth.uid())
     and (r.status = 'pending' or r.decided_at > now() - interval '30 days')
   order by (r.status = 'pending') desc, coalesce(r.decided_at, r.created_at) desc
   limit 200
$$;
revoke execute on function public.admin_resort_requests() from public, anon;
grant execute on function public.admin_resort_requests() to authenticated;
