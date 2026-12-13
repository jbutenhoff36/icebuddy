-- Admin vs standard users, managed in the app.
--  1. Admins can remove anyone's ice report (and its photo) from the pin popup. A copy and the reason are kept.
--  2. Admins can see the admin list and add or remove admins by email, in the account dialog.
--  3. Everyone else is a standard user (no row in private.admins).
-- Builds on 20261207_moderation.sql, 20261208_admin_resort_review.sql and 20261209_markup_suggestions.sql
-- (private.admins, public.is_admin(), public.admin_remove_markup). Safe to run more than once.

alter table private.admins add column if not exists added_at timestamptz not null default now();
alter table private.admins add column if not exists added_by uuid;

-- 1. Remove any ice report ------------------------------------------------------
create table if not exists private.reading_removals (
  id uuid primary key default gen_random_uuid(),
  reading jsonb not null,
  reason text not null,
  removed_by uuid,
  removed_at timestamptz not null default now()
);
alter table private.reading_removals enable row level security;

-- Returns the photo path (or null) so the app can delete the photo file too.
create or replace function public.admin_remove_reading(rid uuid, reason text) returns text
language plpgsql security definer set search_path = '' as $$
declare row_json jsonb; photo text;
begin
  if not exists (select 1 from private.admins where user_id = auth.uid()) then
    raise exception 'Only admins can do that.';
  end if;
  if char_length(coalesce(trim(reason), '')) < 3 then raise exception 'Give a reason.'; end if;
  select to_jsonb(r) - 'location'
         || jsonb_build_object('lon', extensions.st_x(r.location), 'lat', extensions.st_y(r.location)),
         r.photo_path
    into row_json, photo from public.readings r where r.id = rid;
  if row_json is null then raise exception 'That report is already gone.'; end if;
  insert into private.reading_removals (reading, reason, removed_by) values (row_json, trim(reason), auth.uid());
  delete from public.readings where id = rid;
  update public.flags set resolved_at = now() where kind = 'reading' and target = rid and resolved_at is null;
  return photo;
end $$;
revoke execute on function public.admin_remove_reading(uuid, text) from public, anon;
grant execute on function public.admin_remove_reading(uuid, text) to authenticated;

-- Removed markup also closes its open flags.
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
  update public.flags set resolved_at = now() where kind = 'markup' and target = mid and resolved_at is null;
  return true;
end $$;
revoke execute on function public.admin_remove_markup(uuid, text) from public, anon;
grant execute on function public.admin_remove_markup(uuid, text) to authenticated;

-- Admins may delete any file in the photos bucket (people can already delete their own).
drop policy if exists "Admins delete any photo" on storage.objects;
create policy "Admins delete any photo" on storage.objects for delete to authenticated
  using (bucket_id = 'photos' and (select public.is_admin()));

-- 2. Manage admins ----------------------------------------------------------------
create or replace function public.admin_list()
returns table (user_id uuid, email text, display_name text, added_at timestamptz, me boolean)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select 1 from private.admins where user_id = auth.uid()) then
    raise exception 'Only admins can do that.';
  end if;
  return query
  select a.user_id, u.email::text, p.display_name, a.added_at, a.user_id = auth.uid()
    from private.admins a
    join auth.users u on u.id = a.user_id
    left join public.profiles p on p.id = a.user_id
   order by a.added_at;
end $$;
revoke execute on function public.admin_list() from public, anon;
grant execute on function public.admin_list() to authenticated;

-- make_admin true adds the account with that email; false makes it a standard user again.
-- You can't remove yourself, so there is always at least one admin.
create or replace function public.admin_set(p_email text, make_admin boolean) returns text
language plpgsql security definer set search_path = '' as $$
declare uid uuid;
begin
  if not exists (select 1 from private.admins where user_id = auth.uid()) then
    raise exception 'Only admins can do that.';
  end if;
  select id into uid from auth.users where lower(email) = lower(trim(p_email)) limit 1;
  if uid is null then
    raise exception 'No IceBuddy account uses that email. They need to sign in once first.';
  end if;
  if make_admin then
    insert into private.admins (user_id, added_by) values (uid, auth.uid()) on conflict (user_id) do nothing;
    return 'admin';
  end if;
  if uid = auth.uid() then
    raise exception 'You can''t remove yourself. Ask another admin.';
  end if;
  delete from private.admins where user_id = uid;
  return 'standard';
end $$;
revoke execute on function public.admin_set(text, boolean) from public, anon;
grant execute on function public.admin_set(text, boolean) to authenticated;
