-- Applied to the live database only after John says yes. Safe to run twice.
--
-- 1. Phone alerts for the Android and iPhone apps. The apps store a phone as "fcm:<token>" or "apns:<token>"
--    (src/native.js), but the table only took https:// addresses, so saving an alert in an app always failed.
alter table public.push_subscriptions drop constraint if exists push_subscriptions_endpoint_check;
alter table public.push_subscriptions add constraint push_subscriptions_endpoint_check
  check (char_length(endpoint) <= 2048
         and (endpoint ~ '^https://' or endpoint ~ '^(fcm|apns):[A-Za-z0-9_:%.-]{20,}$'));

-- 2. At most 20 phones or browsers per account. Every alert goes to each one, so without a limit one account
--    could make a single report send thousands of requests.
create or replace function private.limit_push_subscriptions() returns trigger
language plpgsql security definer set search_path to '' as $$
begin
  if (select count(*) from public.push_subscriptions where user_id = new.user_id and endpoint <> new.endpoint) >= 20 then
    raise exception 'You can have alerts on up to 20 phones and browsers.' using errcode = 'check_violation';
  end if;
  return new;
end $$;
revoke all on function private.limit_push_subscriptions() from public, anon, authenticated;
drop trigger if exists push_subscriptions_limit on public.push_subscriptions;
create trigger push_subscriptions_limit before insert on public.push_subscriptions
  for each row execute function private.limit_push_subscriptions();

-- 3. The hourly and daily report limits, and the "lots of reports quickly" flag, count by created_at. A caller could
--    send its own created_at with an old date and never reach them. The server now always writes it.
--    observed_at (when the ice was measured) can still be sent: reports written without signal need it.
create or replace function private.reading_created_now() returns trigger
language plpgsql set search_path to '' as $$
begin
  if current_user in ('anon', 'authenticated') then
    new.created_at := now(); new.updated_at := now(); new.edited_at := null;
  end if;
  return new;
end $$;
revoke all on function private.reading_created_now() from public;
-- Triggers run in name order, so this one goes before readings_rate_limit and readings_trust.
drop trigger if exists readings_created_now on public.readings;
create trigger readings_created_now before insert on public.readings
  for each row execute function private.reading_created_now();

-- 4. The moderation functions already refuse anyone who isn't an admin. Signed-out visitors no longer reach them at all.
revoke execute on function public.mod_act(text, uuid, text) from public, anon;
revoke execute on function public.mod_queue() from public, anon;
grant execute on function public.mod_act(text, uuid, text) to authenticated;
grant execute on function public.mod_queue() to authenticated;
