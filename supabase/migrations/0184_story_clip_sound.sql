-- ============================================================
-- 0184 - a clip's sound on your story (client item 6, Dec 2026):
-- "voice in status: you can't attach audio from a clip like Snapchat".
--
-- MUMBAI PROJECT ONLY (vfkwipvinmnybilcrdzr). Apply AFTER 0183. Safe to
-- re-run. NOT APPLIED by the agent that wrote it.
--
-- What it does:
--   * A clip (a row of public.live_highlights: a live highlight or a voice
--     clip, 0167 / 0170) can become a story sound. The story keeps pointing
--     at public.sounds (stories.sound_id, 0102), so the story player, the
--     sound picker and fetch_user_stories stay as they are: each clip gets
--     at most ONE sounds row, made on first use, credited to the clip's
--     host (created_by = host, is_original = true, origin_highlight_id).
--   * public.sound_from_highlight(id) finds or makes that row and returns
--     it. Security definer because the row is the host's, not the caller's
--     (the "sounds insert own" policy only lets you insert your own).
--     It refuses (error message = code):
--       clip_not_found  no such clip, hidden, or a block either way
--       clip_private    the host's account is private or deactivated
--                       (as reposts, 0176: it would carry a private
--                       account's voice to people who do not follow them)
--     Your own clip is always allowed.
--   * The sound lives exactly as long as the clip: deleting the clip
--     deletes its sound (on delete cascade), and the stories using it lose
--     the sound (stories.sound_id is on delete set null). Nothing new is
--     uploaded: audio_url is the clip's own file, which the clip's delete
--     trigger (queue_highlight_media, 0167) already releases.
--   * Reading such a sound follows the clip: visible while the clip is not
--     hidden and there is no block between the reader and the host.
--
-- A video story may now carry a sound too. No column is needed: a VIDEO
-- story with a sound_id means "play the sound, mute the video's own audio"
-- (the app's rule since this change). Older app versions ignore the sound
-- on video stories and simply play the video with its own audio.
-- ============================================================

begin;

-- ── 1. sounds.origin_highlight_id ───────────────────────────
alter table public.sounds
  add column if not exists origin_highlight_id uuid
    references public.live_highlights (id) on delete cascade;

create unique index if not exists sounds_origin_highlight_uq
  on public.sounds (origin_highlight_id)
  where origin_highlight_id is not null;

-- ── 2. Who may read a clip's sound ──────────────────────────
-- 0023's rule plus one branch for clip sounds. The original branches are
-- unchanged.
drop policy if exists "sounds read visible" on public.sounds;
create policy "sounds read visible" on public.sounds
  for select using (
    (is_original is distinct from true)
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
  );

-- ── 3. sound_from_highlight ─────────────────────────────────
create or replace function public.sound_from_highlight(p_highlight_id uuid)
returns public.sounds
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_me     uuid := auth.uid();
  h        public.live_highlights%rowtype;
  v_name   text;
  v_avatar text;
  v_priv   boolean;
  v_gone   boolean;
  s        public.sounds%rowtype;
begin
  if v_me is null then
    raise exception 'not_signed_in' using errcode = '28000';
  end if;

  select * into h from public.live_highlights where id = p_highlight_id;
  if not found
     or (h.host_id <> v_me and (h.is_hidden or public.is_blocked_between(h.host_id, v_me))) then
    raise exception 'clip_not_found' using errcode = '22023';
  end if;

  select coalesce(nullif(trim(p.name), ''), p.handle, ''), p.avatar_url,
         coalesce(p.is_private, false), p.deactivated_at is not null
    into v_name, v_avatar, v_priv, v_gone
    from public.profiles p where p.id = h.host_id;
  if h.host_id <> v_me and (coalesce(v_priv, true) or coalesce(v_gone, true)) then
    raise exception 'clip_private' using errcode = '22023';
  end if;

  select * into s from public.sounds where origin_highlight_id = h.id;
  if found then
    return s;
  end if;

  -- title: the clip's own title; empty when it has none (the app then
  -- shows "Original sound · <host>" in the reader's language).
  insert into public.sounds (title, author_name, cover_url, audio_url, duration,
                             created_by, is_original, origin_highlight_id)
  values (coalesce(left(trim(h.title), 200), ''),
          coalesce(v_name, ''),
          case when coalesce(h.cover_url, '') ~* '^https?://' then h.cover_url
               when coalesce(v_avatar, '') ~* '^https?://' then v_avatar end,
          h.audio_url,
          greatest(1, ceil(h.duration_ms / 1000.0)::integer),
          h.host_id,
          true,
          h.id)
  on conflict (origin_highlight_id) where origin_highlight_id is not null do nothing
  returning * into s;

  -- Two people at once: the other insert won; read its row.
  if s.id is null then
    select * into s from public.sounds where origin_highlight_id = h.id;
  end if;
  return s;
end;
$fn$;

revoke all on function public.sound_from_highlight(uuid) from public, anon;
grant execute on function public.sound_from_highlight(uuid) to authenticated;

commit;

-- ============================================================
-- VERIFY - every row should read OK
-- ============================================================
select 'sounds.origin_highlight_id exists' as check,
       case when exists (select 1 from information_schema.columns
                          where table_schema = 'public' and table_name = 'sounds'
                            and column_name = 'origin_highlight_id')
            then 'OK' else 'MISSING' end as result
union all
select 'one sound per clip',
       case when to_regclass('public.sounds_origin_highlight_uq') is not null
            then 'OK' else 'MISSING' end
union all
select 'sound_from_highlight exists',
       case when to_regprocedure('public.sound_from_highlight(uuid)') is not null
            then 'OK' else 'MISSING' end
union all
select 'clip sounds are readable while the clip is',
       case when exists (select 1 from pg_policies
                          where tablename = 'sounds' and policyname = 'sounds read visible'
                            and qual like '%origin_highlight_id%')
            then 'OK' else 'MISSING' end;
