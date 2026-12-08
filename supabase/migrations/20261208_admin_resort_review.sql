-- Admin review of "Official badge" requests inside the app.
-- Admins are listed in private.admins (not reachable from the app). Add yourself once with:
--   insert into private.admins (user_id) select id from auth.users where email = '<your email>' on conflict do nothing;
-- Safe to run more than once.

create table if not exists private.admins (
  user_id uuid primary key references auth.users(id) on delete cascade
);

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from private.admins where user_id = auth.uid())
$$;
revoke execute on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated;

-- Pending requests first, then the last 30 days of decided ones. Empty for non-admins.
create or replace function public.admin_resort_requests()
returns table (id uuid, business text, contact text, phone text, website text, lakes text, note text,
               status text, created_at timestamptz, decided_at timestamptz, email text, display_name text, markup_count int)
language sql stable security definer set search_path = '' as $$
  select r.id, r.business, r.contact, r.phone, r.website, r.lakes, r.note, r.status, r.created_at, r.decided_at,
         u.email::text, p.display_name,
         (select count(*)::int from public.markups m where m.user_id = r.user_id)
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

-- Approve, decline, or put back to pending. The resort_requests trigger turns the badge on or off.
create or replace function public.admin_decide_resort(req uuid, decision text) returns text
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from private.admins where user_id = auth.uid()) then
    raise exception 'Only admins can do that.';
  end if;
  if decision not in ('approved','declined','pending') then raise exception 'Unknown decision'; end if;
  update public.resort_requests set status = decision where id = req;
  if not found then raise exception 'No such request.'; end if;
  return decision;
end $$;
revoke execute on function public.admin_decide_resort(uuid, text) from public, anon;
grant execute on function public.admin_decide_resort(uuid, text) to authenticated;
