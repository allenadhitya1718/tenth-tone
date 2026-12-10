-- 0182_profile_places.sql
--
-- Client item 9: "the way of saving places in the profile is not effective".
-- The profile's Map tab only showed places on old video posts, and those
-- could only be added on the video-post screen, which is gone (0168). So
-- there was no way to put anything on the map any more.
--
-- This adds saved places: a person's own list of places (a travel map),
-- added from the Map tab with a name, an optional address line and an
-- optional short note.
--
--   profile_places              one row per saved place
--   fetch_profile_places_v2     saved places and old post places together,
--                               with a `kind` column ('saved' | 'post')
--
-- Who can read a person's saved places: exactly who can see their posts,
-- public.can_see_posts_of (0122): the owner; otherwise nobody on either side
-- of a block, and for a private profile only followers.
--
-- fetch_profile_places (0101) is left as it is, so an app build that still
-- calls it keeps working.
--
-- Limits: 500 saved places per person, name 1-120 characters (the same as a
-- post's place_name), address up to 200, note up to 200. Names and notes go
-- through public.abuse_match like location notes (0154).
--
-- Errors raised (the app maps them by message):
--   place_limit     the person already has 500 saved places
--   place_blocked   the name or note has words FLYP does not allow
--   Check violations (23514) for out-of-range values.
--
-- Not applied by the author: run it with the other pending migrations.

begin;

-- ── 1. The table ─────────────────────────────────────────
create table if not exists public.profile_places (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null default auth.uid()
             references public.profiles (id) on delete cascade,
  name       text not null,
  address    text,
  lat        double precision not null,
  lng        double precision not null,
  note       text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint profile_places_name_len    check (char_length(name) between 1 and 120),
  constraint profile_places_address_len check (address is null or char_length(address) <= 200),
  constraint profile_places_note_len    check (note is null or char_length(note) <= 200),
  constraint profile_places_lat_range   check (lat between -90 and 90),
  constraint profile_places_lng_range   check (lng between -180 and 180)
);

create index if not exists idx_profile_places_user_created
  on public.profile_places (user_id, created_at desc);

-- ── 2. Tidy, check and cap every write ───────────────────
-- SECURITY DEFINER because abuse_match is not executable by the app's role.
-- It only reads the row being written and the writer's own row count.
create or replace function public.check_profile_place()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_count integer;
begin
  -- One line each, no surrounding spaces; an empty optional field is null.
  new.name    := btrim(regexp_replace(coalesce(new.name, ''), '\s+', ' ', 'g'));
  new.address := nullif(btrim(regexp_replace(coalesce(new.address, ''), '\s+', ' ', 'g')), '');
  new.note    := nullif(btrim(regexp_replace(coalesce(new.note, ''), '\s+', ' ', 'g')), '');

  if public.abuse_match(new.name) is not null
     or (new.note is not null and public.abuse_match(new.note) is not null) then
    raise exception 'place_blocked' using errcode = '23514';
  end if;

  if tg_op = 'INSERT' then
    -- Serialises one person's inserts so two at once cannot pass 500.
    perform pg_advisory_xact_lock(hashtextextended('profile_places:' || new.user_id::text, 0));
    select count(*) into v_count from public.profile_places where user_id = new.user_id;
    if v_count >= 500 then
      raise exception 'place_limit' using errcode = '23514';
    end if;
    new.created_at := now();
  else
    -- A place keeps its owner and its creation time.
    new.user_id := old.user_id;
    new.created_at := old.created_at;
  end if;
  new.updated_at := now();
  return new;
end;
$fn$;

revoke all on function public.check_profile_place() from public, anon, authenticated;

drop trigger if exists trg_check_profile_place on public.profile_places;
create trigger trg_check_profile_place
  before insert or update on public.profile_places
  for each row execute function public.check_profile_place();

-- ── 3. Row security ──────────────────────────────────────
alter table public.profile_places enable row level security;

drop policy if exists profile_places_select on public.profile_places;
create policy profile_places_select on public.profile_places
  for select to authenticated
  using (user_id = auth.uid() or public.can_see_posts_of(user_id, auth.uid()));

drop policy if exists profile_places_insert on public.profile_places;
create policy profile_places_insert on public.profile_places
  for insert to authenticated
  with check (user_id = auth.uid());

drop policy if exists profile_places_update on public.profile_places;
create policy profile_places_update on public.profile_places
  for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists profile_places_delete on public.profile_places;
create policy profile_places_delete on public.profile_places
  for delete to authenticated
  using (user_id = auth.uid());

revoke all on public.profile_places from public, anon, authenticated;
grant select, delete on public.profile_places to authenticated;
grant insert (name, address, lat, lng, note) on public.profile_places to authenticated;
grant update (name, address, lat, lng, note) on public.profile_places to authenticated;

-- ── 4. The profile map's query, both kinds ───────────────
-- Security INVOKER on purpose, like fetch_profile_places (0101): both tables
-- are read under the caller's own row policies, so it can never return a
-- saved place or a post the caller could not read directly. Saved places
-- come first (newest first), then post places.
create or replace function public.fetch_profile_places_v2(
  p_user_id uuid,
  p_limit   integer default 500
)
returns table (
  kind       text,
  id         uuid,
  name       text,
  address    text,
  note       text,
  lat        double precision,
  lng        double precision,
  thumbnail  text,
  video_id   uuid,
  created_at timestamptz
)
language sql
stable
security invoker
set search_path = public
as $fn$
  with lim as (select greatest(1, least(coalesce(p_limit, 500), 500)) as n)
  (select 'saved'::text, s.id, s.name, s.address, s.note, s.lat, s.lng,
          null::text, null::uuid, s.created_at
     from public.profile_places s
    where s.user_id = p_user_id
    order by s.created_at desc
    limit (select n from lim))
  union all
  (select 'post'::text, v.id, v.place_name, null::text, null::text, v.lat, v.lng,
          v.thumbnail, v.id, v.created_at
     from public.videos v
    where v.user_id = p_user_id
      and v.lat is not null and v.lng is not null
      and coalesce(v.is_draft, false) = false
      and coalesce(v.is_archived, false) = false
      and coalesce(v.is_hidden, false) = false
    order by v.created_at desc
    limit (select n from lim));
$fn$;

revoke all on function public.fetch_profile_places_v2(uuid, integer) from public, anon;
grant execute on function public.fetch_profile_places_v2(uuid, integer) to authenticated;

commit;


-- ── Checks (run after applying; every row should read OK) ──
-- select 'profile_places has RLS' as check,
--        case when (select relrowsecurity from pg_class
--                    where oid = 'public.profile_places'::regclass)
--             then 'OK' else 'RLS OFF' end as result
-- union all
-- select 'anon cannot read profile_places',
--        case when not has_table_privilege('anon', 'public.profile_places', 'select')
--             then 'OK' else 'EXPOSED' end
-- union all
-- select 'place check trigger',
--        case when exists (select 1 from pg_trigger
--                           where tgname = 'trg_check_profile_place' and not tgisinternal)
--             then 'OK' else 'MISSING' end
-- union all
-- select 'v2 callable by authenticated only',
--        case when has_function_privilege('authenticated', 'public.fetch_profile_places_v2(uuid, integer)', 'execute')
--              and not has_function_privilege('anon', 'public.fetch_profile_places_v2(uuid, integer)', 'execute')
--             then 'OK' else 'WRONG GRANTS' end
-- union all
-- select 'old fetch_profile_places kept',
--        case when to_regprocedure('public.fetch_profile_places(uuid, integer)') is not null
--             then 'OK' else 'MISSING' end;
