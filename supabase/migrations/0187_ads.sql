-- ============================================================
-- 0187 - ads (client item 6, Fahad, 28 Dec 2026): "there is no place to
-- advertise or promote a business or a user, + users upload and edit it from
-- their own web, + its controls in the admin panel".
--
-- MUMBAI PROJECT ONLY (vfkwipvinmnybilcrdzr). Apply AFTER 0186. Safe to re-run.
--
-- A small version of Meta Ads:
--   * Anyone signed in makes ads in the app or at flyp-sa.com/ads: promote a
--     business (picture, text, button, link), their profile, or one of their
--     clips. They choose the dates and the languages, see how many people saw
--     and tapped it, and can edit, pause or delete it.
--   * Nothing shows before an admin approves it. Editing an approved ad sends
--     it back for approval. Admins approve, reject with a reason, stop, change
--     dates and priority, and switch the whole feature on or off.
--   * Approved ads appear in For You, every N clips, marked "Ad".
--
-- ads_settings.enabled starts FALSE: ads can be made and reviewed, but none
-- is shown to anyone until it is switched on in the admin panel.
--
-- No money here. Apple treats paying to promote inside a social app as a
-- digital purchase (App Review 3.1.3(g)): it needs in-app purchase, so the
-- app must not ask for payment or point to one until that exists.
--
-- Every table is closed to clients; reads and writes go through the
-- functions below, which check who is asking.
-- ============================================================

begin;

-- The first version of the project left an ads table of another shape (0002),
-- never used and empty. It is set aside, not dropped.
do $do$
begin
  if to_regclass('public.ads') is not null and not exists (
       select 1 from information_schema.columns
        where table_schema = 'public' and table_name = 'ads' and column_name = 'owner_id') then
    alter table public.ads rename to ads_old_0002;
    revoke all on public.ads_old_0002 from anon, authenticated;
  end if;
end $do$;

create table if not exists public.ads (
  id           uuid primary key default gen_random_uuid(),
  owner_id     uuid not null references public.profiles (id) on delete cascade,
  kind         text not null check (kind in ('business', 'profile', 'clip')),
  headline     text not null check (char_length(headline) between 2 and 60),
  body         text not null default '' check (char_length(body) <= 200),
  image_url    text,
  link_url     text check (link_url is null or (link_url ~* '^https://[^\s/]+\.[^\s]+$' and char_length(link_url) <= 500)),
  cta          text not null default 'more' check (cta in ('more', 'shop', 'book', 'contact', 'download', 'follow', 'listen')),
  highlight_id uuid references public.live_highlights (id) on delete cascade,
  -- App languages it is for (ar, en, ...); null = everyone.
  langs        text[],
  starts_on    date not null default current_date,
  ends_on      date not null,
  status       text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'stopped')),
  -- The owner's own switch, separate from the review.
  paused       boolean not null default false,
  review_note  text check (review_note is null or char_length(review_note) <= 500),
  reviewed_by  uuid references public.profiles (id) on delete set null,
  reviewed_at  timestamptz,
  priority     smallint not null default 1 check (priority between 1 and 10),
  views        bigint not null default 0,
  taps         bigint not null default 0,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  constraint ads_dates check (ends_on >= starts_on and ends_on <= starts_on + 90),
  constraint ads_business_link check (kind <> 'business' or (link_url is not null and image_url is not null)),
  constraint ads_clip check (kind <> 'clip' or highlight_id is not null)
);
create index if not exists ads_owner_idx on public.ads (owner_id, created_at desc);
create index if not exists ads_status_idx on public.ads (status, created_at);

-- One row per person, day and kind: "views" and "taps" are people, not
-- repeats, so the numbers cannot be pumped up by scrolling.
create table if not exists public.ad_events (
  ad_id   uuid not null references public.ads (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  day     date not null default current_date,
  kind    text not null check (kind in ('view', 'tap')),
  primary key (ad_id, user_id, day, kind)
);

create table if not exists public.ads_settings (
  id        smallint primary key default 1 check (id = 1),
  enabled   boolean not null default false,
  every_n   smallint not null default 8 check (every_n between 4 and 50),
  max_open  smallint not null default 10 check (max_open between 1 and 100),
  updated_at timestamptz not null default now()
);
insert into public.ads_settings (id) values (1) on conflict (id) do nothing;

alter table public.ads enable row level security;
alter table public.ad_events enable row level security;
alter table public.ads_settings enable row level security;
revoke all on public.ads, public.ad_events, public.ads_settings from public, anon, authenticated;

-- ── Pictures: public bucket, own folder ─────────────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('ads', 'ads', true, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = excluded.public, file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;
drop policy if exists "ads insert own" on storage.objects;
create policy "ads insert own" on storage.objects for insert to authenticated
  with check (bucket_id = 'ads' and (storage.foldername(name))[1] = auth.uid()::text
              and public.within_upload_quota(auth.uid()));
drop policy if exists "ads read own" on storage.objects;
create policy "ads read own" on storage.objects for select to authenticated
  using (bucket_id = 'ads' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "ads delete own" on storage.objects;
create policy "ads delete own" on storage.objects for delete to authenticated
  using (bucket_id = 'ads' and (storage.foldername(name))[1] = auth.uid()::text);

-- ── What the owner sees ─────────────────────────────────────
-- "running" and "ended" and "scheduled" are worked out from the dates, so
-- nothing has to change them on time.
create or replace function public.ad_state(a public.ads)
returns text language sql stable set search_path = public as $fn$
  select case
    when a.status <> 'approved' then a.status
    when a.ends_on < current_date then 'ended'
    when a.paused then 'paused'
    when a.starts_on > current_date then 'scheduled'
    else 'running' end;
$fn$;

create or replace function public.ad_json(a public.ads)
returns jsonb language sql stable security definer set search_path = public as $fn$
  select jsonb_build_object(
    'id', a.id, 'kind', a.kind, 'headline', a.headline, 'body', a.body, 'image_url', a.image_url,
    'link_url', a.link_url, 'cta', a.cta, 'highlight_id', a.highlight_id, 'langs', a.langs,
    'starts_on', a.starts_on, 'ends_on', a.ends_on, 'status', a.status, 'state', public.ad_state(a),
    'paused', a.paused, 'review_note', a.review_note, 'views', a.views, 'taps', a.taps,
    'created_at', a.created_at, 'updated_at', a.updated_at,
    'owner', (select jsonb_build_object('id', p.id, 'name', p.name, 'handle', p.handle, 'avatar_url', p.avatar_url)
                from public.profiles p where p.id = a.owner_id),
    'clip', (select jsonb_build_object('id', h.id, 'title', h.title, 'cover_url', h.cover_url)
               from public.live_highlights h where h.id = a.highlight_id));
$fn$;
revoke all on function public.ad_json(public.ads) from public, anon, authenticated;
revoke all on function public.ad_state(public.ads) from public, anon, authenticated;

create or replace function public.my_ads()
returns jsonb language plpgsql stable security definer set search_path = public as $fn$
declare v_me uuid := auth.uid();
begin
  if v_me is null then raise exception 'not_signed_in' using errcode = '28000'; end if;
  return coalesce((select jsonb_agg(public.ad_json(a) || jsonb_build_object('days', (
             select coalesce(jsonb_agg(jsonb_build_object('day', d.day, 'views', d.v, 'taps', d.t) order by d.day), '[]'::jsonb)
               from (select e.day, count(*) filter (where e.kind = 'view') as v, count(*) filter (where e.kind = 'tap') as t
                       from public.ad_events e where e.ad_id = a.id and e.day > current_date - 14 group by e.day) d))
           order by a.created_at desc)
      from public.ads a where a.owner_id = v_me), '[]'::jsonb);
end;
$fn$;

-- Makes an ad (p_id null) or edits one of yours. Anything a viewer would see
-- goes back for approval; changing only the dates or languages does too,
-- because an admin approved a particular run.
create or replace function public.save_ad(p_id uuid, p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $fn$
declare
  v_me    uuid := auth.uid();
  v_max   integer;
  v_langs text[];
  v_kind  text := p->>'kind';
  v_image text := nullif(btrim(coalesce(p->>'image_url', '')), '');
  v_link  text := nullif(btrim(coalesce(p->>'link_url', '')), '');
  v_clip  uuid := nullif(p->>'highlight_id', '')::uuid;
  v_head  text := btrim(coalesce(p->>'headline', ''));
  v_body  text := btrim(coalesce(p->>'body', ''));
  v_from  date := coalesce(nullif(p->>'starts_on', '')::date, current_date);
  v_to    date := nullif(p->>'ends_on', '')::date;
  a       public.ads%rowtype;
begin
  if v_me is null then raise exception 'not_signed_in' using errcode = '28000'; end if;
  if exists (select 1 from public.profiles where id = v_me and (banned_until > now() or deactivated_at is not null)) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if v_kind is null or v_kind not in ('business', 'profile', 'clip') then raise exception 'bad_kind' using errcode = '22023'; end if;
  if char_length(v_head) < 2 or char_length(v_head) > 60 then raise exception 'bad_headline' using errcode = '22023'; end if;
  if char_length(v_body) > 200 then raise exception 'body_too_long' using errcode = '22023'; end if;
  if v_to is null or v_to < v_from or v_to > v_from + 90 then raise exception 'bad_dates' using errcode = '22023'; end if;
  if v_to < current_date then raise exception 'bad_dates' using errcode = '22023'; end if;
  if v_kind = 'business' then
    if v_link is null or v_link !~* '^https://[^\s/]+\.[^\s]+$' or char_length(v_link) > 500 then raise exception 'bad_link' using errcode = '22023'; end if;
    if v_image is null then raise exception 'image_required' using errcode = '22023'; end if;
    v_clip := null;
  else
    v_link := null;
  end if;
  if v_image is not null and position('/storage/v1/object/public/ads/' || v_me::text || '/' in v_image) = 0 then
    raise exception 'image_not_uploaded' using errcode = '42501';
  end if;
  if v_kind = 'clip' then
    if v_clip is null or not exists (select 1 from public.live_highlights where id = v_clip and host_id = v_me and not is_hidden) then
      raise exception 'bad_clip' using errcode = '22023';
    end if;
  else
    v_clip := null;
  end if;
  if v_kind <> 'business' and exists (select 1 from public.profiles where id = v_me and is_private) then
    raise exception 'private_account' using errcode = '22023';
  end if;
  if jsonb_typeof(p->'langs') = 'array' and jsonb_array_length(p->'langs') > 0 then
    select array_agg(distinct x) into v_langs from jsonb_array_elements_text(p->'langs') as t(x)
     where x in ('ar', 'en', 'zh', 'hi', 'ur', 'fr', 'es', 'tr', 'id');
  end if;

  if p_id is null then
    select max_open into v_max from public.ads_settings where id = 1;
    if (select count(*) from public.ads where owner_id = v_me and status in ('pending', 'approved') and ends_on >= current_date) >= coalesce(v_max, 10) then
      raise exception 'too_many_ads' using errcode = '23514';
    end if;
    insert into public.ads (owner_id, kind, headline, body, image_url, link_url, cta, highlight_id, langs, starts_on, ends_on)
    values (v_me, v_kind, v_head, v_body, v_image, v_link, coalesce(nullif(p->>'cta', ''), 'more'), v_clip, v_langs, v_from, v_to)
    returning * into a;
  else
    update public.ads
       set kind = v_kind, headline = v_head, body = v_body, image_url = v_image, link_url = v_link,
           cta = coalesce(nullif(p->>'cta', ''), 'more'), highlight_id = v_clip, langs = v_langs,
           starts_on = v_from, ends_on = v_to, status = 'pending', review_note = null,
           reviewed_by = null, reviewed_at = null, updated_at = now()
     where id = p_id and owner_id = v_me and status <> 'stopped'
    returning * into a;
    if not found then raise exception 'ad_not_found' using errcode = '22023'; end if;
  end if;
  return public.ad_json(a);
end;
$fn$;

create or replace function public.set_ad_paused(p_id uuid, p_paused boolean)
returns jsonb language plpgsql security definer set search_path = public as $fn$
declare a public.ads%rowtype;
begin
  update public.ads set paused = coalesce(p_paused, true), updated_at = now()
   where id = p_id and owner_id = auth.uid() returning * into a;
  if not found then raise exception 'ad_not_found' using errcode = '22023'; end if;
  return public.ad_json(a);
end;
$fn$;

create or replace function public.delete_ad(p_id uuid)
returns void language plpgsql security definer set search_path = public as $fn$
begin
  delete from public.ads where id = p_id and owner_id = auth.uid();
  if not found then raise exception 'ad_not_found' using errcode = '22023'; end if;
end;
$fn$;

-- ── What a viewer gets ──────────────────────────────────────
-- Running ads for this language, not your own, no blocks, the ones you have
-- not seen today first, then by priority with a shuffle.
create or replace function public.fetch_feed_ads(p_lang text default null, p_limit integer default 10)
returns jsonb language plpgsql stable security definer set search_path = public as $fn$
declare v_me uuid := auth.uid(); s public.ads_settings%rowtype; v_ads jsonb;
begin
  if v_me is null then return jsonb_build_object('every_n', 0, 'ads', '[]'::jsonb); end if;
  select * into s from public.ads_settings where id = 1;
  if not coalesce(s.enabled, false) then return jsonb_build_object('every_n', 0, 'ads', '[]'::jsonb); end if;
  select coalesce(jsonb_agg((public.ad_json(x.a) - 'views' - 'taps' - 'review_note' - 'status' - 'paused' - 'state') order by x.n), '[]'::jsonb) into v_ads
    from (
      select a, row_number() over (order by
               exists (select 1 from public.ad_events e where e.ad_id = a.id and e.user_id = v_me and e.day = current_date and e.kind = 'view'),
               a.priority * (0.5 + random()) desc) as n
        from public.ads a
        join public.profiles p on p.id = a.owner_id
       where a.status = 'approved' and not a.paused
         and current_date between a.starts_on and a.ends_on
         and a.owner_id <> v_me
         and (a.langs is null or p_lang is null or p_lang = any (a.langs))
         and p.deactivated_at is null and (p.banned_until is null or p.banned_until <= now())
         and not public.is_blocked_between(a.owner_id, v_me)
         and (a.highlight_id is null or exists (select 1 from public.live_highlights h where h.id = a.highlight_id and not h.is_hidden))
       order by n
       limit least(greatest(coalesce(p_limit, 10), 1), 30)
    ) x;
  return jsonb_build_object('every_n', s.every_n, 'ads', v_ads);
end;
$fn$;

create or replace function public.ad_event(p_id uuid, p_kind text)
returns void language plpgsql security definer set search_path = public as $fn$
declare v_me uuid := auth.uid(); v_n integer;
begin
  if v_me is null or p_kind not in ('view', 'tap') then return; end if;
  insert into public.ad_events (ad_id, user_id, kind)
  select a.id, v_me, p_kind from public.ads a
   where a.id = p_id and a.owner_id <> v_me and a.status = 'approved' and not a.paused
     and current_date between a.starts_on and a.ends_on
  on conflict do nothing;
  get diagnostics v_n = row_count;
  if v_n > 0 then
    update public.ads set views = views + (p_kind = 'view')::int, taps = taps + (p_kind = 'tap')::int where id = p_id;
  end if;
end;
$fn$;

-- ── Admin panel ─────────────────────────────────────────────
create or replace function public.admin_v2_ads_overview()
returns jsonb language plpgsql stable security definer set search_path = public as $fn$
begin
  if not public.is_admin() then raise exception 'not permitted' using errcode = '42501'; end if;
  return (select jsonb_build_object(
      'enabled', s.enabled, 'every_n', s.every_n, 'max_open', s.max_open,
      'pending', (select count(*) from public.ads where status = 'pending'),
      'running', (select count(*) from public.ads a where public.ad_state(a) = 'running'),
      'views_7d', (select count(*) from public.ad_events where kind = 'view' and day > current_date - 7),
      'taps_7d', (select count(*) from public.ad_events where kind = 'tap' and day > current_date - 7))
    from public.ads_settings s where s.id = 1);
end;
$fn$;

create or replace function public.admin_v2_list_ads(p_state text default 'pending', p_limit integer default 50, p_offset integer default 0)
returns jsonb language plpgsql stable security definer set search_path = public as $fn$
begin
  if not public.is_admin() then raise exception 'not permitted' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(public.ad_json(x.a) || jsonb_build_object('priority', (x.a).priority, 'reviewed_at', (x.a).reviewed_at,
              'reviewed_by', (select handle from public.profiles where id = (x.a).reviewed_by)) order by x.n)
      from (select a, row_number() over (order by case when p_state = 'pending' then a.updated_at end asc, a.updated_at desc) as n
              from public.ads a
             where p_state = 'all' or public.ad_state(a) = p_state
             order by n
             limit least(greatest(coalesce(p_limit, 50), 1), 200) offset greatest(coalesce(p_offset, 0), 0)) x), '[]'::jsonb);
end;
$fn$;

-- p_action: approve | reject | stop. Dates and priority are kept when null.
create or replace function public.admin_v2_review_ad(
  p_id uuid, p_action text, p_note text default null,
  p_starts date default null, p_ends date default null, p_priority integer default null)
returns jsonb language plpgsql security definer set search_path = public as $fn$
declare
  a      public.ads%rowtype;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_new  text := case p_action when 'approve' then 'approved' when 'reject' then 'rejected' when 'stop' then 'stopped' end;
begin
  if not public.is_admin() then raise exception 'not permitted' using errcode = '42501'; end if;
  if v_new is null then raise exception 'unknown action'; end if;
  if v_new <> 'approved' and v_note is null then raise exception 'a reason is required'; end if;
  -- An ad runs its full length from the day it is approved: days spent
  -- waiting for the review are not lost.
  if v_new = 'approved' and p_starts is null and p_ends is null then
    update public.ads
       set ends_on = current_date + (ends_on - starts_on), starts_on = current_date
     where id = p_id and status = 'pending' and starts_on < current_date;
  end if;
  update public.ads
     set status = v_new, review_note = v_note, reviewed_by = auth.uid(), reviewed_at = now(),
         starts_on = coalesce(p_starts, starts_on), ends_on = coalesce(p_ends, ends_on),
         priority = coalesce(p_priority, priority)
   where id = p_id returning * into a;
  if not found then raise exception 'not found'; end if;
  insert into public.admin_logs (admin_id, action, target_type, target_id, payload)
  values (auth.uid(), 'ad_' || p_action, 'ad', a.id,
          jsonb_build_object('owner', a.owner_id, 'note', v_note, 'starts_on', a.starts_on, 'ends_on', a.ends_on, 'priority', a.priority));
  insert into public.notifications (user_id, actor_id, type, payload)
  values (a.owner_id, null, 'system', jsonb_build_object(
    'kind', 'ad_reviewed', 'outcome', v_new, 'ad_id', a.id, 'headline', a.headline, 'note', v_note,
    'title', case v_new when 'approved' then 'تمت الموافقة على إعلانك' when 'rejected' then 'لم تتم الموافقة على إعلانك' else 'تم إيقاف إعلانك' end,
    'body', case v_new when 'approved' then 'Your ad was approved.' when 'rejected' then 'Your ad was not approved.' else 'Your ad was stopped.' end));
  return public.ad_json(a);
end;
$fn$;

create or replace function public.admin_v2_set_ads_settings(p_enabled boolean default null, p_every_n integer default null, p_max_open integer default null)
returns jsonb language plpgsql security definer set search_path = public as $fn$
begin
  if not public.is_admin() then raise exception 'not permitted' using errcode = '42501'; end if;
  update public.ads_settings
     set enabled = coalesce(p_enabled, enabled), every_n = coalesce(p_every_n, every_n),
         max_open = coalesce(p_max_open, max_open), updated_at = now()
   where id = 1;
  insert into public.admin_logs (admin_id, action, target_type, target_id, payload)
  values (auth.uid(), 'ads_settings', 'ads', null, jsonb_build_object('enabled', p_enabled, 'every_n', p_every_n, 'max_open', p_max_open));
  return public.admin_v2_ads_overview();
end;
$fn$;

do $do$
declare f text;
begin
  foreach f in array array[
    'my_ads()', 'save_ad(uuid, jsonb)', 'set_ad_paused(uuid, boolean)', 'delete_ad(uuid)',
    'fetch_feed_ads(text, integer)', 'ad_event(uuid, text)', 'admin_v2_ads_overview()',
    'admin_v2_list_ads(text, integer, integer)', 'admin_v2_review_ad(uuid, text, text, date, date, integer)',
    'admin_v2_set_ads_settings(boolean, integer, integer)'] loop
    execute 'revoke all on function public.' || f || ' from public, anon';
    execute 'grant execute on function public.' || f || ' to authenticated';
  end loop;
end $do$;

commit;

notify pgrst, 'reload schema';

-- VERIFY - ads_off must be true (nothing shows until the admin turns it on)
select (select not enabled from public.ads_settings where id = 1) as ads_off,
       exists (select 1 from storage.buckets where id = 'ads') as ads_bucket,
       (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public' and p.proname in ('my_ads','save_ad','set_ad_paused','delete_ad','fetch_feed_ads','ad_event',
               'admin_v2_ads_overview','admin_v2_list_ads','admin_v2_review_ad','admin_v2_set_ads_settings')) as functions_10;
