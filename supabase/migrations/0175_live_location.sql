-- 0175 - Live location for a set time (client request, 3 Dec 2026)
--
-- WhatsApp-style live location: someone who already shares their location
-- can choose to share it LIVE for 15 minutes, 1 hour or 8 hours. During that
-- time the app keeps sending fixes from the background (phone locked, app
-- minimised), and friends see a "Live" badge with the time left. It ends by
-- itself when the time runs out, or when they stop it.
--
--   user_locations.live_until   when the live period ends; null = not live
--
-- Nothing about WHO can see a location changes. live_until is a column on
-- the same row, so it is readable exactly where the position is: through the
-- "locations read" policy (0105 / 0113) with its sharing switch, 8-hour
-- freshness window, visibility and block guards. Realtime applies the same
-- policy, so a friend's map gets the badge and the moves straight away.
--
-- start_live_location(p_minutes)  15, 60 or 480 only. Only while sharing is
--                                 on and visibility is not 'none' (raises
--                                 not_sharing otherwise). Returns live_until.
-- stop_live_location()            clears it. Always allowed.
--
-- The app cannot set live_until directly (a trigger refuses it, like the note
-- in 0154), so a period can never be longer than 8 hours. Clearing it is
-- allowed. Turning sharing off clears it too (clear_location_when_off,
-- restated from 0154 with live_until added).
--
-- Fixes keep going through update_my_location (0105): it only moves the pin,
-- and only while sharing is on, so a background fix arriving after sharing was
-- switched off still writes nothing.
--
-- Needs 0032, 0105, 0154. Safe to re-run.
--
-- Undo (run in this order):
--   drop function if exists public.start_live_location(int);
--   drop function if exists public.stop_live_location();
--   drop trigger if exists trg_zz_guard_live_until on public.user_locations;
--   drop function if exists public.guard_live_until();
--   re-run 0154's clear_location_when_off() definition (without live_until);
--   alter table public.user_locations drop column if exists live_until;
-- Apps that already read live_until fall back to reading without it (42703),
-- so the map keeps working after an undo; there is simply no badge.

begin;

alter table public.user_locations add column if not exists live_until timestamptz;

-- 0154's trigger function, plus live_until: stopping sharing ends live too.
create or replace function public.clear_location_when_off()
returns trigger
language plpgsql
as $fn$
begin
  if coalesce(new.sharing_enabled, false) = false or new.visibility = 'none' then
    new.lat := null;
    new.lng := null;
    new.accuracy := null;
    new.note := null;
    new.note_at := null;
    new.live_until := null;
  end if;
  return new;
end;
$fn$;

-- Only start_live_location sets live_until; the app may only clear it.
-- SECURITY INVOKER on purpose: current_user is the role that issued the
-- write, while the RPC below runs as its owner.
create or replace function public.guard_live_until()
returns trigger
language plpgsql
set search_path = public
as $fn$
begin
  if current_user in ('authenticated', 'anon')
     and new.live_until is not null
     and new.live_until is distinct from (case when tg_op = 'UPDATE' then old.live_until end) then
    raise exception 'live location is started through start_live_location'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$fn$;
revoke all on function public.guard_live_until() from public, anon, authenticated;

-- Runs after the clearing trigger (triggers fire in name order).
drop trigger if exists trg_zz_guard_live_until on public.user_locations;
create trigger trg_zz_guard_live_until
  before insert or update on public.user_locations
  for each row execute function public.guard_live_until();

create or replace function public.start_live_location(p_minutes int)
returns timestamptz
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_until timestamptz;
begin
  if auth.uid() is null then
    raise exception 'not_signed_in' using errcode = '42501';
  end if;
  if p_minutes is null or p_minutes not in (15, 60, 480) then
    raise exception 'invalid_duration' using errcode = '22023';
  end if;
  -- updated_at moves too, so friends' maps get a realtime event (and the
  -- badge) at once, before the first fix arrives.
  update public.user_locations
     set live_until = now() + make_interval(mins => p_minutes),
         updated_at = now()
   where user_id = auth.uid()
     and coalesce(sharing_enabled, false) = true
     and visibility <> 'none'
  returning live_until into v_until;
  if v_until is null then
    raise exception 'not_sharing' using errcode = '22023';
  end if;
  return v_until;
end;
$fn$;
revoke all on function public.start_live_location(int) from public, anon;
grant execute on function public.start_live_location(int) to authenticated;

create or replace function public.stop_live_location()
returns void
language sql
security definer
set search_path = public
as $fn$
  update public.user_locations
     set live_until = null
   where user_id = auth.uid()
     and live_until is not null;
$fn$;
revoke all on function public.stop_live_location() from public, anon;
grant execute on function public.stop_live_location() to authenticated;

commit;


-- ============================================================
-- VERIFY - every row should read OK
-- ============================================================
select 'live_until column exists' as check,
       case when exists (select 1 from information_schema.columns
                          where table_schema = 'public' and table_name = 'user_locations'
                            and column_name = 'live_until')
            then 'OK' else 'MISSING' end as result
union all
select 'stopping sharing ends live',
       case when pg_get_functiondef('public.clear_location_when_off()'::regprocedure) like '%new.live_until := null%'
            then 'OK' else 'NOT UPDATED' end
union all
select 'live_until cannot be set around the RPC',
       case when exists (select 1 from pg_trigger
                          where tgrelid = 'public.user_locations'::regclass
                            and tgname = 'trg_zz_guard_live_until' and not tgisinternal)
            then 'OK' else 'MISSING' end
union all
select 'live RPCs callable by the app only',
       case when has_function_privilege('authenticated', 'public.start_live_location(int)', 'execute')
             and has_function_privilege('authenticated', 'public.stop_live_location()', 'execute')
             and not has_function_privilege('anon', 'public.start_live_location(int)', 'execute')
            then 'OK' else 'WRONG' end
union all
select 'locations read policy unchanged (still has the block guard)',
       case when (select qual from pg_policies where tablename = 'user_locations'
                   and policyname = 'locations read') like '%is_blocked_between%'
            then 'OK' else 'CHECK' end
order by 1;
