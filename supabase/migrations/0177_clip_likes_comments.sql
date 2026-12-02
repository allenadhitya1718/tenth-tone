-- ============================================================
-- 0177 - likes, comments and counts on highlights and voice clips (client,
--        3 Dec 2026): the feed card gets a TikTok-style action column
--        (creator + follow, Like, Comment, Save, Repost, Share) with counts.
--
-- MUMBAI PROJECT ONLY (vfkwipvinmnybilcrdzr). Apply AFTER 0176. Safe to
-- re-run.
--
-- Highlights and voice clips are rows of public.live_highlights (0167 /
-- 0170). Until now they had saves (0171) and plays, nothing else. The old
-- video tables (likes, comments, saves) all hang off public.videos and its
-- triggers (counts, notifications, screening), so these get their own small
-- tables instead of a nullable video_id:
--
--   1. Counters on live_highlights: likes_count, comments_count, saves_count
--      (reposts_count is 0176), each kept by a trigger. The app shows a
--      number only when the column exists.
--   2. public.highlight_likes (user, highlight): like / unlike. Read your own
--      only (the heart); the number is the counter.
--   3. public.highlight_comments: text (max 500) or a GIF, one level of
--      replies (parent_id), the same word filter as video comments
--      (check_comment_words, 0135), server time (stamp_server_time, 0115).
--   4. highlight_saves (0171) gets its counter and a rate limit.
--   5. Notifications to the creator: type 'clip_like' (at most one per person
--      per clip per day, as 0121 does for likes) and 'clip_comment' (each
--      comment; a reply also tells the person replied to). Payload
--      { highlight_id, kind ('live' | 'voice'), comment_id, parent_id, text }.
--      They follow the existing switches (notif_likes / notif_comments).
--      send-push needs its 'clip_like' / 'clip_comment' cases deployed for a
--      push; without them the rows still show in the app's list.
--
-- Rules (the same people who may see the clip may act on it):
--   * like / comment / save only a clip that is not hidden and whose creator
--     you may see: can_see_posts_of(host, you) = not blocked either way, and
--     the account is public or you follow it. Blocks are also checked by the
--     live_highlights read policy inside every check;
--   * comments are readable under the same rule, minus hidden ones and the
--     comments of anyone blocked with the reader; your own always;
--   * a comment is deleted by its author, the clip's creator (TikTok lets
--     creators remove comments on their own posts) or an admin; its replies
--     go with it;
--   * rate limits (rate_limit_exceeded, 0050): 500 likes, 500 saves and 40
--     comments an hour per person.
--
-- Not included: likes on these comments, reporting them (the reports table
-- only takes video comments; the creator can delete them, anyone can block),
-- @mention notifications.
--
-- Undo (in this order):
--   drop table if exists public.highlight_comments;   -- its triggers go too
--   drop table if exists public.highlight_likes;
--   drop trigger if exists trg_highlight_saves_count on public.highlight_saves;
--   drop trigger if exists trg_highlight_saves_rate on public.highlight_saves;
--   drop function if exists public.bump_highlight_likes(), public.bump_highlight_saves(),
--     public.bump_highlight_comments(), public.check_highlight_like_rate(),
--     public.check_highlight_save_rate(), public.check_highlight_comment_rate(),
--     public.check_highlight_comment_parent(), public.notify_on_highlight_like(),
--     public.notify_on_highlight_comment();
--   alter table public.live_highlights drop column if exists likes_count,
--     drop column if exists comments_count, drop column if exists saves_count;
--   delete from public.notifications where type in ('clip_like', 'clip_comment');  -- optional
-- The app hides these controls and numbers when the tables / columns are
-- missing, so undoing needs no app release.
-- ============================================================

begin;

-- ============================================================
-- 1. counters
-- ============================================================
alter table public.live_highlights add column if not exists likes_count    integer not null default 0;
alter table public.live_highlights add column if not exists comments_count integer not null default 0;
alter table public.live_highlights add column if not exists saves_count    integer not null default 0;

-- ============================================================
-- 2. likes
-- ============================================================
create table if not exists public.highlight_likes (
  user_id      uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  highlight_id uuid not null references public.live_highlights(id) on delete cascade,
  created_at   timestamptz not null default now(),
  primary key (user_id, highlight_id)
);
create index if not exists highlight_likes_user_idx on public.highlight_likes (user_id, created_at desc);
create index if not exists highlight_likes_highlight_idx on public.highlight_likes (highlight_id);

alter table public.highlight_likes enable row level security;
revoke all on public.highlight_likes from anon, authenticated;
grant select, insert, delete on public.highlight_likes to authenticated;

drop policy if exists "highlight likes read own" on public.highlight_likes;
create policy "highlight likes read own" on public.highlight_likes
  for select to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists "highlight likes insert own" on public.highlight_likes;
create policy "highlight likes insert own" on public.highlight_likes
  for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and exists (
      select 1 from public.live_highlights h
       where h.id = highlight_likes.highlight_id
         and not h.is_hidden
         and public.can_see_posts_of(h.host_id, (select auth.uid()))
    )
  );

drop policy if exists "highlight likes delete own" on public.highlight_likes;
create policy "highlight likes delete own" on public.highlight_likes
  for delete to authenticated
  using (user_id = (select auth.uid()));

create or replace function public.check_highlight_like_rate()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
declare n integer;
begin
  new.created_at := now();
  select count(*) into n from public.highlight_likes
   where user_id = new.user_id and created_at > now() - interval '1 hour';
  perform public.rate_limit_exceeded(n, 500, 'likes');
  return new;
end;
$fn$;
revoke all on function public.check_highlight_like_rate() from public, anon, authenticated;
drop trigger if exists trg_highlight_like_rate on public.highlight_likes;
create trigger trg_highlight_like_rate
  before insert on public.highlight_likes
  for each row execute function public.check_highlight_like_rate();

create or replace function public.bump_highlight_likes()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
begin
  if tg_op = 'INSERT' then
    update public.live_highlights set likes_count = likes_count + 1 where id = new.highlight_id;
  else
    update public.live_highlights set likes_count = greatest(likes_count - 1, 0) where id = old.highlight_id;
  end if;
  return null;
end;
$fn$;
revoke all on function public.bump_highlight_likes() from public, anon, authenticated;
drop trigger if exists trg_highlight_likes_count on public.highlight_likes;
create trigger trg_highlight_likes_count
  after insert or delete on public.highlight_likes
  for each row execute function public.bump_highlight_likes();

create or replace function public.notify_on_highlight_like()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
declare v_h record;
begin
  select id, host_id, kind, title into v_h from public.live_highlights where id = new.highlight_id;
  if v_h.id is null or v_h.host_id = new.user_id then return null; end if;
  if not public.setting_bool(v_h.host_id, 'notif_likes') then return null; end if;
  -- One per liker per clip per day: like / unlike loops do not spam (0121).
  if exists (select 1 from public.notifications n
              where n.user_id = v_h.host_id
                and n.actor_id = new.user_id
                and n.type = 'clip_like'
                and n.payload->>'highlight_id' = new.highlight_id::text
                and n.created_at > now() - interval '24 hours') then
    return null;
  end if;
  insert into public.notifications (user_id, actor_id, type, payload)
  values (v_h.host_id, new.user_id, 'clip_like',
          jsonb_build_object('highlight_id', new.highlight_id,
                             'kind', coalesce(v_h.kind, 'live'),
                             'title', left(coalesce(v_h.title, ''), 80)));
  return null;
exception when others then
  raise warning 'notify_on_highlight_like: % (%)', sqlerrm, sqlstate;
  return null;
end;
$fn$;
revoke all on function public.notify_on_highlight_like() from public, anon, authenticated;
drop trigger if exists trg_notify_highlight_like on public.highlight_likes;
create trigger trg_notify_highlight_like
  after insert on public.highlight_likes
  for each row execute function public.notify_on_highlight_like();

-- ============================================================
-- 3. comments
-- ============================================================
create table if not exists public.highlight_comments (
  id           uuid primary key default gen_random_uuid(),
  highlight_id uuid not null references public.live_highlights(id) on delete cascade,
  user_id      uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  parent_id    uuid references public.highlight_comments(id) on delete cascade,
  text         text not null default '' check (char_length(text) <= 500),
  gif_url      text check (gif_url is null or char_length(gif_url) <= 1000),
  is_hidden    boolean not null default false,
  created_at   timestamptz not null default now(),
  constraint highlight_comments_not_empty check (btrim(text) <> '' or gif_url is not null)
);
create index if not exists highlight_comments_thread_idx on public.highlight_comments (highlight_id, created_at desc);
create index if not exists highlight_comments_user_idx on public.highlight_comments (user_id, created_at desc);
create index if not exists highlight_comments_parent_idx on public.highlight_comments (parent_id);

alter table public.highlight_comments enable row level security;
revoke all on public.highlight_comments from anon, authenticated;
grant select, insert, delete on public.highlight_comments to authenticated;

drop policy if exists "highlight comments read" on public.highlight_comments;
create policy "highlight comments read" on public.highlight_comments
  for select to authenticated
  using (
    user_id = (select auth.uid())
    or (
      not is_hidden
      and not public.is_blocked_between(highlight_comments.user_id, (select auth.uid()))
      and exists (
        select 1 from public.live_highlights h
         where h.id = highlight_comments.highlight_id
           and (h.host_id = (select auth.uid())
                or (not h.is_hidden and public.can_see_posts_of(h.host_id, (select auth.uid()))))
      )
    )
  );

drop policy if exists "highlight comments insert own" on public.highlight_comments;
create policy "highlight comments insert own" on public.highlight_comments
  for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and not is_hidden
    and exists (
      select 1 from public.live_highlights h
       where h.id = highlight_comments.highlight_id
         and not h.is_hidden
         and public.can_see_posts_of(h.host_id, (select auth.uid()))
    )
  );

-- The author, the clip's creator, or an admin.
drop policy if exists "highlight comments delete" on public.highlight_comments;
create policy "highlight comments delete" on public.highlight_comments
  for delete to authenticated
  using (
    user_id = (select auth.uid())
    or exists (select 1 from public.live_highlights h
                where h.id = highlight_comments.highlight_id and h.host_id = (select auth.uid()))
    or public.is_admin()
  );

-- A reply belongs to a top-level comment of the same clip (one level, as
-- in the video comments sheet).
create or replace function public.check_highlight_comment_parent()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
declare v_parent record;
begin
  if new.parent_id is null then return new; end if;
  select id, highlight_id, parent_id into v_parent from public.highlight_comments where id = new.parent_id;
  if v_parent.id is null or v_parent.highlight_id <> new.highlight_id then
    raise exception 'bad_parent' using errcode = '22023';
  end if;
  -- A reply to a reply hangs under the top-level comment.
  if v_parent.parent_id is not null then new.parent_id := v_parent.parent_id; end if;
  return new;
end;
$fn$;
revoke all on function public.check_highlight_comment_parent() from public, anon, authenticated;
drop trigger if exists trg_highlight_comment_parent on public.highlight_comments;
create trigger trg_highlight_comment_parent
  before insert on public.highlight_comments
  for each row execute function public.check_highlight_comment_parent();

-- Server time, as every app-written table (0115).
drop trigger if exists trg_00_server_time on public.highlight_comments;
create trigger trg_00_server_time
  before insert or update on public.highlight_comments
  for each row execute function public.stamp_server_time('created_at');

-- The blocked-words filter of video and live comments (0135).
drop trigger if exists trg_highlight_comment_words on public.highlight_comments;
create trigger trg_highlight_comment_words
  before insert or update of text on public.highlight_comments
  for each row execute function public.check_comment_words();

create or replace function public.check_highlight_comment_rate()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
declare n integer;
begin
  select count(*) into n from public.highlight_comments
   where user_id = new.user_id and created_at > now() - interval '1 hour';
  perform public.rate_limit_exceeded(n, 40, 'comments');
  return new;
end;
$fn$;
revoke all on function public.check_highlight_comment_rate() from public, anon, authenticated;
drop trigger if exists trg_highlight_comment_rate on public.highlight_comments;
create trigger trg_highlight_comment_rate
  before insert on public.highlight_comments
  for each row execute function public.check_highlight_comment_rate();

create or replace function public.bump_highlight_comments()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
begin
  if tg_op = 'INSERT' then
    update public.live_highlights set comments_count = comments_count + 1 where id = new.highlight_id;
  else
    update public.live_highlights set comments_count = greatest(comments_count - 1, 0) where id = old.highlight_id;
  end if;
  return null;
end;
$fn$;
revoke all on function public.bump_highlight_comments() from public, anon, authenticated;
drop trigger if exists trg_highlight_comments_count on public.highlight_comments;
create trigger trg_highlight_comments_count
  after insert or delete on public.highlight_comments
  for each row execute function public.bump_highlight_comments();

create or replace function public.notify_on_highlight_comment()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_h      record;
  v_to     uuid;
  v_text   text := left(coalesce(nullif(btrim(new.text), ''), case when new.gif_url is not null then 'GIF' else '' end), 80);
  v_payload jsonb;
begin
  select id, host_id, kind into v_h from public.live_highlights where id = new.highlight_id;
  if v_h.id is null then return null; end if;
  v_payload := jsonb_build_object('highlight_id', new.highlight_id, 'kind', coalesce(v_h.kind, 'live'),
                                  'comment_id', new.id, 'text', v_text);
  -- The creator.
  if v_h.host_id <> new.user_id and public.setting_bool(v_h.host_id, 'notif_comments') then
    insert into public.notifications (user_id, actor_id, type, payload)
    values (v_h.host_id, new.user_id, 'clip_comment', v_payload);
  end if;
  -- The person replied to, when that is someone else again.
  if new.parent_id is not null then
    select user_id into v_to from public.highlight_comments where id = new.parent_id;
    if v_to is not null and v_to <> new.user_id and v_to <> v_h.host_id
       and not public.is_blocked_between(v_to, new.user_id)
       and public.setting_bool(v_to, 'notif_comments') then
      insert into public.notifications (user_id, actor_id, type, payload)
      values (v_to, new.user_id, 'clip_comment', v_payload || jsonb_build_object('parent_id', new.parent_id));
    end if;
  end if;
  return null;
exception when others then
  raise warning 'notify_on_highlight_comment: % (%)', sqlerrm, sqlstate;
  return null;
end;
$fn$;
revoke all on function public.notify_on_highlight_comment() from public, anon, authenticated;
drop trigger if exists trg_notify_highlight_comment on public.highlight_comments;
create trigger trg_notify_highlight_comment
  after insert on public.highlight_comments
  for each row execute function public.notify_on_highlight_comment();

-- ============================================================
-- 4. saves (0171): counter and rate limit
-- ============================================================
create or replace function public.bump_highlight_saves()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
begin
  if tg_op = 'INSERT' then
    update public.live_highlights set saves_count = saves_count + 1 where id = new.highlight_id;
  else
    update public.live_highlights set saves_count = greatest(saves_count - 1, 0) where id = old.highlight_id;
  end if;
  return null;
end;
$fn$;
revoke all on function public.bump_highlight_saves() from public, anon, authenticated;
drop trigger if exists trg_highlight_saves_count on public.highlight_saves;
create trigger trg_highlight_saves_count
  after insert or delete on public.highlight_saves
  for each row execute function public.bump_highlight_saves();

create or replace function public.check_highlight_save_rate()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
declare n integer;
begin
  new.created_at := now();
  select count(*) into n from public.highlight_saves
   where user_id = new.user_id and created_at > now() - interval '1 hour';
  perform public.rate_limit_exceeded(n, 500, 'saves');
  return new;
end;
$fn$;
revoke all on function public.check_highlight_save_rate() from public, anon, authenticated;
drop trigger if exists trg_highlight_saves_rate on public.highlight_saves;
create trigger trg_highlight_saves_rate
  before insert on public.highlight_saves
  for each row execute function public.check_highlight_save_rate();

-- Counters from the rows that exist (re-running fixes any drift).
update public.live_highlights h
   set likes_count    = coalesce((select count(*) from public.highlight_likes x where x.highlight_id = h.id), 0),
       comments_count = coalesce((select count(*) from public.highlight_comments x where x.highlight_id = h.id), 0),
       saves_count    = coalesce((select count(*) from public.highlight_saves x where x.highlight_id = h.id), 0);

commit;

-- Checks (SELECT only)
select 'counter columns' as check,
       case when (select count(*) from information_schema.columns
                   where table_schema = 'public' and table_name = 'live_highlights'
                     and column_name in ('likes_count', 'comments_count', 'saves_count')) = 3 then 'OK' else 'MISSING' end as result
union all
select 'highlight_likes with RLS',
       case when (select relrowsecurity from pg_class where oid = 'public.highlight_likes'::regclass) then 'OK' else 'OFF' end
union all
select 'highlight_comments with RLS',
       case when (select relrowsecurity from pg_class where oid = 'public.highlight_comments'::regclass) then 'OK' else 'OFF' end
union all
select 'no update from the app',
       case when not has_table_privilege('authenticated', 'public.highlight_likes', 'update')
             and not has_table_privilege('authenticated', 'public.highlight_comments', 'update') then 'OK' else 'EXPOSED' end
union all
select 'word filter on clip comments',
       case when exists (select 1 from pg_trigger where tgname = 'trg_highlight_comment_words') then 'OK' else 'MISSING' end
union all
select 'saves counted',
       case when exists (select 1 from pg_trigger where tgname = 'trg_highlight_saves_count') then 'OK' else 'MISSING' end;
