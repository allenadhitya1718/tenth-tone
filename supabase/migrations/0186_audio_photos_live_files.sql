-- ============================================================
-- 0186 - client items 3, 4 and 5 (Fahad, 28 Dec 2026)
--
-- MUMBAI PROJECT ONLY (vfkwipvinmnybilcrdzr). Apply AFTER 0185. Safe to
-- re-run. Deploy media-upload and media-delete-queue right after it (they
-- learn mp3, and the two new places that can hold a media URL).
--
--   1. A story can carry audio from the person's own phone (item 5).
--      An upload is a sounds row with is_upload = true, made by
--      add_my_sound(). It is private: it is never listed in the sound
--      library or on a profile, and other people can read it only while a
--      story they can see is using it.
--   2. A voice clip can have up to 10 photos (item 4). live_highlights
--      .photo_urls holds them in order; cover_url stays the first one, so
--      older app versions simply show that photo. highlight_photos is the
--      same list one row per photo, for the media clean-up's reference check.
--   3. The host of a live can send a photo or a file into the live chat
--      (item 3). Columns on live_comments, host only, enforced here.
-- ============================================================

begin;

-- ── 1. Own audio on a story ─────────────────────────────────
alter table public.sounds
  add column if not exists is_upload boolean not null default false;

create index if not exists stories_sound_idx on public.stories (sound_id) where sound_id is not null;
create index if not exists sounds_my_uploads_idx on public.sounds (created_by, created_at desc) where is_upload;

-- 0184's rule plus one branch for uploads. The stories sub-select runs under
-- the reader's own story policy, so audience, blocks and expiry all apply.
drop policy if exists "sounds read visible" on public.sounds;
create policy "sounds read visible" on public.sounds
  for select using (
    (is_original is distinct from true and not is_upload)
    or (created_by = auth.uid())
    or exists (select 1 from public.videos v
                where v.id = sounds.origin_video_id
                  and v.privacy = 'public'
                  and v.is_draft = false
                  and v.is_hidden = false)
    or exists (select 1 from public.live_highlights h
                where h.id = sounds.origin_highlight_id
                  and not h.is_hidden
                  and not public.is_blocked_between(h.host_id, auth.uid()))
    or (is_upload and exists (select 1 from public.stories s
                               where s.sound_id = sounds.id
                                 and s.expires_at > now()))
  );

create or replace function public.add_my_sound(p_audio_url text, p_title text, p_duration integer)
returns public.sounds
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_me    uuid := auth.uid();
  v_name  text;
  v_title text := left(btrim(coalesce(p_title, '')), 100);
  s       public.sounds%rowtype;
begin
  if v_me is null then
    raise exception 'not_signed_in' using errcode = '28000';
  end if;
  if p_duration is null or p_duration < 1 or p_duration > 900 then
    raise exception 'bad_duration' using errcode = '22023';
  end if;
  -- The file must be one this person uploaded (audio, or a video whose sound
  -- is used), never a link to somewhere else.
  if not exists (
    select 1 from public.media_objects m
     where m.user_id = v_me and m.status = 'stored'
       and (m.content_type like 'audio/%' or m.content_type like 'video/%')
       and right(p_audio_url, char_length(m.key) + 1) = '/' || m.key
  ) then
    raise exception 'audio_not_uploaded' using errcode = '42501';
  end if;
  if (select count(*) from public.sounds where created_by = v_me and is_upload) >= 100 then
    raise exception 'sound_limit' using errcode = '23514';
  end if;
  select coalesce(nullif(btrim(name), ''), handle, '') into v_name from public.profiles where id = v_me;
  insert into public.sounds (title, author_name, audio_url, duration, created_by, is_original, is_upload)
  values (v_title, coalesce(v_name, ''), p_audio_url, p_duration, v_me, true, true)
  returning * into s;
  return s;
end;
$fn$;
revoke all on function public.add_my_sound(text, text, integer) from public, anon;
grant execute on function public.add_my_sound(text, text, integer) to authenticated;

-- Removing one of your uploads releases its file.
create or replace function public.queue_upload_sound_media()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
begin
  if old.is_upload and coalesce(old.audio_url, '') <> '' then
    insert into public.media_delete_queue (url, source)
    values (old.audio_url, 'sounds')
    on conflict (url) do nothing;
  end if;
  return null;
end;
$fn$;
drop trigger if exists trg_queue_upload_sound_media on public.sounds;
create trigger trg_queue_upload_sound_media after delete on public.sounds
  for each row execute function public.queue_upload_sound_media();

-- ── 2. Up to 10 photos on a voice clip ──────────────────────
alter table public.live_highlights
  add column if not exists photo_urls text[];
alter table public.live_highlights drop constraint if exists live_highlights_photos_check;
alter table public.live_highlights add constraint live_highlights_photos_check
  check (photo_urls is null or cardinality(photo_urls) between 1 and 10);

create table if not exists public.highlight_photos (
  id           uuid primary key default gen_random_uuid(),
  highlight_id uuid not null references public.live_highlights (id) on delete cascade,
  position     smallint not null,
  url          text not null,
  unique (highlight_id, position)
);
alter table public.highlight_photos enable row level security;
revoke all on public.highlight_photos from public, anon, authenticated;

create or replace function public.queue_highlight_photo_media()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
begin
  insert into public.media_delete_queue (url, source)
  values (old.url, 'live_highlights')
  on conflict (url) do nothing;
  return null;
end;
$fn$;
drop trigger if exists trg_queue_highlight_photo_media on public.highlight_photos;
create trigger trg_queue_highlight_photo_media after delete on public.highlight_photos
  for each row execute function public.queue_highlight_photo_media();

-- One function with an optional fifth argument: app versions that send four
-- keep working. The four-argument one has to go, or the call is ambiguous.
drop function if exists public.create_voice_clip(text, text, integer, text);
create or replace function public.create_voice_clip(
  p_audio_url text,
  p_title text,
  p_duration_ms integer,
  p_cover_url text default null,
  p_photos text[] default null
)
returns public.live_highlights
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_me     uuid := auth.uid();
  v_avatar text;
  v_cover  text := nullif(btrim(coalesce(p_cover_url, '')), '');
  v_title  text := nullif(btrim(coalesce(p_title, '')), '');
  v_photos text[];
  v_count  integer;
  v_row    public.live_highlights;
begin
  if v_me is null then
    raise exception 'not_signed_in' using errcode = '42501';
  end if;
  if p_duration_ms is null or p_duration_ms < 5000 or p_duration_ms > 301000 then
    raise exception 'bad_duration' using errcode = '22023';
  end if;
  if v_title is not null and char_length(v_title) > 150 then
    raise exception 'title_too_long' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.media_objects m
     where m.user_id = v_me and m.status = 'stored'
       and m.content_type like 'audio/%'
       and right(p_audio_url, char_length(m.key) + 1) = '/' || m.key
  ) then
    raise exception 'audio_not_uploaded' using errcode = '42501';
  end if;

  if p_photos is not null and cardinality(p_photos) > 0 then
    if cardinality(p_photos) > 10 then
      raise exception 'too_many_photos' using errcode = '22023';
    end if;
    if exists (
      select 1 from unnest(p_photos) as u(url)
       where u.url is null or not exists (
         select 1 from public.media_objects m
          where m.user_id = v_me and m.status = 'stored'
            and m.content_type like 'image/%'
            and right(u.url, char_length(m.key) + 1) = '/' || m.key)
    ) then
      raise exception 'cover_not_uploaded' using errcode = '42501';
    end if;
    v_photos := p_photos;
    v_cover := p_photos[1];
  end if;

  select avatar_url into v_avatar from public.profiles where id = v_me;
  if v_cover is not null
     and v_cover is distinct from v_avatar
     and not exists (
       select 1 from public.media_objects m
        where m.user_id = v_me and m.status = 'stored'
          and m.content_type like 'image/%'
          and right(v_cover, char_length(m.key) + 1) = '/' || m.key
     ) then
    raise exception 'cover_not_uploaded' using errcode = '42501';
  end if;

  select count(*) into v_count from public.live_highlights
   where host_id = v_me and created_at > now() - interval '1 day';
  if v_count >= 30 then
    raise exception 'highlight_limit_day' using errcode = '23514';
  end if;

  insert into public.live_highlights (kind, live_id, host_id, title, audio_url, cover_url, duration_ms, start_ms, photo_urls)
  values ('voice', null, v_me, v_title, p_audio_url, coalesce(v_cover, nullif(v_avatar, '')), p_duration_ms, 0, v_photos)
  returning * into v_row;

  if v_photos is not null then
    insert into public.highlight_photos (highlight_id, position, url)
    select v_row.id, u.n, u.url from unnest(v_photos) with ordinality as u(url, n);
  end if;
  return v_row;
end;
$fn$;
revoke all on function public.create_voice_clip(text, text, integer, text, text[]) from public, anon;
grant execute on function public.create_voice_clip(text, text, integer, text, text[]) to authenticated;

-- ── 3. The host's photos and files in a live ────────────────
alter table public.live_comments
  add column if not exists media_url  text,
  add column if not exists media_kind text,
  add column if not exists media_name text,
  add column if not exists media_size bigint,
  add column if not exists media_mime text;
alter table public.live_comments drop constraint if exists live_comments_media_check;
alter table public.live_comments add constraint live_comments_media_check check (
  (media_url is null and media_kind is null)
  or (media_url ~ '^https://' and media_kind in ('image', 'file')
      and char_length(coalesce(media_name, '')) <= 255)
);

-- Host only, and only something the host uploaded. A trigger, not a policy,
-- so the refusal has a readable reason and also covers updates.
create or replace function public.check_live_attachment()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
begin
  if new.media_url is null then
    return new;
  end if;
  if not exists (select 1 from public.live_streams ls
                  where ls.id = new.live_stream_id and ls.host_id = new.user_id) then
    raise exception 'not_host' using errcode = '42501';
  end if;
  if new.media_kind = 'image' then
    if not exists (select 1 from public.media_objects m
                    where m.user_id = new.user_id and m.status = 'stored'
                      and m.content_type like 'image/%'
                      and right(new.media_url, char_length(m.key) + 1) = '/' || m.key) then
      raise exception 'attachment_not_uploaded' using errcode = '42501';
    end if;
  elsif position('/storage/v1/object/public/live-files/' || new.user_id::text || '/' in new.media_url) = 0 then
    raise exception 'attachment_not_uploaded' using errcode = '42501';
  end if;
  return new;
end;
$fn$;
drop trigger if exists trg_live_attachment on public.live_comments;
create trigger trg_live_attachment before insert or update of media_url, media_kind on public.live_comments
  for each row execute function public.check_live_attachment();

create or replace function public.queue_live_comment_media()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
begin
  if old.media_kind = 'image' and old.media_url is not null then
    insert into public.media_delete_queue (url, source)
    values (old.media_url, 'live_comments')
    on conflict (url) do nothing;
  end if;
  return null;
end;
$fn$;
drop trigger if exists trg_queue_live_comment_media on public.live_comments;
create trigger trg_queue_live_comment_media after delete on public.live_comments
  for each row execute function public.queue_live_comment_media();

-- Documents only (the same kinds the chats accept), 25 MB. Nothing a browser
-- would run: no html, svg or scripts.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('live-files', 'live-files', true, 26214400, array[
  'application/pdf', 'text/plain', 'text/csv', 'application/rtf', 'text/rtf',
  'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint', 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/zip', 'application/x-zip-compressed', 'audio/*'
])
on conflict (id) do update
  set public = excluded.public, file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "live files insert own" on storage.objects;
create policy "live files insert own" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'live-files' and (storage.foldername(name))[1] = auth.uid()::text
              and public.within_upload_quota(auth.uid()));
drop policy if exists "live files read own" on storage.objects;
create policy "live files read own" on storage.objects
  for select to authenticated
  using (bucket_id = 'live-files' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "live files delete own" on storage.objects;
create policy "live files delete own" on storage.objects
  for delete to authenticated
  using (bucket_id = 'live-files' and (storage.foldername(name))[1] = auth.uid()::text);

-- ── 4. Uploads per person per day ───────────────────────────
-- A clip with 10 photos is 11 uploads, so the old 20 a day ran out on the
-- second clip. The 500 MB a day ceiling is unchanged and still bounds cost.
update public.app_limits set user_daily_uploads = 60 where id = 1 and user_daily_uploads < 60;

-- The live current version (0118) with the two new buckets counted too:
-- live-files here, ads in 0187.
create or replace function public.user_uploads_today(p_user uuid)
returns table (upload_count integer, upload_bytes bigint)
language sql
stable security definer
set search_path = public, storage
as $fn$
  with supa as (
    select count(*)::integer as n,
           coalesce(sum((metadata->>'size')::bigint), 0)::bigint as b
      from storage.objects
     where bucket_id in ('videos', 'chat-media', 'avatars', 'group-photos', 'live-files', 'ads')
       and (storage.foldername(name))[1] = p_user::text
       and created_at >= date_trunc('day', now())
  ),
  r2 as (
    select count(*)::integer as n,
           coalesce(sum(size_bytes), 0)::bigint as b
      from public.media_objects
     where user_id = p_user
       and created_at >= date_trunc('day', now())
       and status in ('stored', 'rejected', 'deleted', 'pending')
  )
  select (supa.n + r2.n)::integer, (supa.b + r2.b)::bigint
    from supa, r2
   where not public.called_as_rpc('user_uploads_today')
      or p_user = auth.uid();
$fn$;

-- ── 5. Files that are still in use ─────────────────────────
-- The orphan scan (media_orphan_scan / _claim) asks this before a stored file
-- is deleted. The live current list plus the two new places: without them a
-- clip's extra photos and the host's live photos would be cleaned away.
create or replace function public.media_key_referenced(p_key text)
returns boolean
language plpgsql
stable security definer
set search_path = public
as $fn$
declare
  v_pairs text[][] := array[
    ['videos','video_url'], ['videos','thumbnail'],
    ['sounds','audio_url'], ['sounds','cover_url'],
    ['live_streams','thumbnail'], ['live_streams','background_image'],
    ['stories','media_url'], ['stories','poster_url'],
    ['profiles','avatar_url'],
    ['messages','attachment_url'],
    ['chats','photo_url'],
    ['chats','wallpaper_url'],
    ['ads','image_url'],
    ['gifts','asset_url'],
    ['live_highlights','audio_url'], ['live_highlights','cover_url'],
    ['highlight_photos','url'], ['live_comments','media_url'],
    ['media_delete_queue','url']
  ];
  i int;
  hit boolean;
begin
  if coalesce(p_key, '') = '' then return true; end if;
  for i in 1 .. array_length(v_pairs, 1) loop
    if to_regclass('public.' || v_pairs[i][1]) is not null
       and exists (select 1 from information_schema.columns
                    where table_schema = 'public' and table_name = v_pairs[i][1]
                      and column_name = v_pairs[i][2]) then
      execute format('select exists (select 1 from public.%I where %I like $1)',
                     v_pairs[i][1], v_pairs[i][2])
        into hit using '%' || p_key;
      if hit then return true; end if;
    end if;
  end loop;
  return false;
end;
$fn$;

commit;

notify pgrst, 'reload schema';

-- VERIFY - every value should be true
select
  exists (select 1 from information_schema.columns where table_schema='public' and table_name='sounds' and column_name='is_upload') as sounds_is_upload,
  exists (select 1 from information_schema.columns where table_schema='public' and table_name='live_highlights' and column_name='photo_urls') as highlight_photo_urls,
  (select count(*) = 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname='public' and p.proname='create_voice_clip') as one_create_voice_clip,
  exists (select 1 from information_schema.columns where table_schema='public' and table_name='live_comments' and column_name='media_url') as live_comment_media,
  exists (select 1 from storage.buckets where id = 'live-files') as live_files_bucket;
