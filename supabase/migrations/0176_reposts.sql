-- ============================================================
-- 0176 - reposts (client, 3 Dec 2026): "a Repost option like TikTok's".
--
-- MUMBAI PROJECT ONLY (vfkwipvinmnybilcrdzr). Apply AFTER 0174 (0175 is
-- live location and does not touch anything here). Safe to re-run.
--
-- What can be reposted: the short content in For You and on profiles, that
-- is live HIGHLIGHTS and VOICE CLIPS. Both are rows of public.live_highlights
-- (kind 'live' / 'voice', 0170), so one foreign key covers both and the kind
-- is read from the original. Photo / video posts are gone (0168).
--
-- How it works:
--   * public.highlight_reposts: one row per (reposter, highlight). The app
--     inserts and deletes its own rows directly (like highlight_saves, 0171).
--   * The reposter's followers see it in their Following feed with
--     "<name> reposted" above it; the item stays credited to its creator and
--     opens the original. The reposter's profile gets a Reposts tab.
--   * The creator gets a notification (type 'repost'), at most one per
--     reposter per item per day, so repost / undo / repost does not spam.
--
-- Rules:
--   * only your own reposts can be written or removed;
--   * never your own highlight, never a hidden one, never one you cannot see
--     (a block either way: the live_highlights read policy applies inside the
--     check), and never one whose creator has a PRIVATE account (TikTok does
--     not allow it either: it would show a private account's clip to people
--     who do not follow them);
--   * a repost is readable when the reader may see the reposter's posts
--     (can_see_posts_of: their own, or not blocked and not private / followed)
--     AND may still see the original (not hidden, not blocked, creator not
--     private or followed), and the reposter and creator have not blocked
--     each other since. Whatever no longer passes simply disappears;
--   * a deleted original takes its reposts with it (on delete cascade);
--   * 120 reposts an hour per person (rate_limit_exceeded, 0050), counted on
--     server time (created_at is stamped here, as 0115 does elsewhere).
--
--   * live_highlights.reposts_count, kept by a trigger, is the number under
--     the Repost button on the feed card (next to likes, comments and saves,
--     0177). Before this migration the column is missing and the app shows
--     no number.
--
-- Undo (in this order):
--   drop trigger if exists trg_reposts_count on public.highlight_reposts;
--   drop function if exists public.bump_highlight_reposts();
--   alter table public.live_highlights drop column if exists reposts_count;
--   drop trigger if exists trg_notify_on_repost on public.highlight_reposts;
--   drop trigger if exists trg_repost_rate on public.highlight_reposts;
--   drop function if exists public.notify_on_repost();
--   drop function if exists public.check_repost_rate();
--   drop table if exists public.highlight_reposts;
--   delete from public.notifications where type = 'repost';   -- optional
-- The app hides every repost control when the table is missing, so undoing
-- this needs no app release.
-- ============================================================

begin;

create table if not exists public.highlight_reposts (
  user_id      uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  highlight_id uuid not null references public.live_highlights(id) on delete cascade,
  created_at   timestamptz not null default now(),
  primary key (user_id, highlight_id)
);
-- Profile Reposts tab and the Following feed (newest first per reposter).
create index if not exists highlight_reposts_user_idx on public.highlight_reposts (user_id, created_at desc);
-- The cascade from live_highlights and "who reposted this".
create index if not exists highlight_reposts_highlight_idx on public.highlight_reposts (highlight_id);

alter table public.highlight_reposts enable row level security;
revoke all on public.highlight_reposts from anon, authenticated;
grant select, insert, delete on public.highlight_reposts to authenticated;

-- ---------- read ----------
-- The live_highlights read policy runs inside the subquery (hidden, blocked
-- with the reader). The rest is checked here.
drop policy if exists "reposts read" on public.highlight_reposts;
create policy "reposts read" on public.highlight_reposts
  for select to authenticated
  using (
    user_id = (select auth.uid())
    or (
      public.can_see_posts_of(highlight_reposts.user_id, (select auth.uid()))
      and exists (
        select 1
          from public.live_highlights h
          join public.profiles p on p.id = h.host_id
         where h.id = highlight_reposts.highlight_id
           and not h.is_hidden
           and not public.is_blocked_between(h.host_id, highlight_reposts.user_id)
           and (not coalesce(p.is_private, false)
                or public.can_see_posts_of(h.host_id, (select auth.uid())))
      )
    )
  );

-- ---------- write: only your own, only something you may repost ----------
drop policy if exists "reposts insert own" on public.highlight_reposts;
create policy "reposts insert own" on public.highlight_reposts
  for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and exists (
      select 1
        from public.live_highlights h
        join public.profiles p on p.id = h.host_id
       where h.id = highlight_reposts.highlight_id
         and h.host_id <> (select auth.uid())
         and not h.is_hidden
         and not coalesce(p.is_private, false)
    )
  );

drop policy if exists "reposts delete own" on public.highlight_reposts;
create policy "reposts delete own" on public.highlight_reposts
  for delete to authenticated
  using (user_id = (select auth.uid()));
-- No update policy: a repost is only added or removed.

-- ---------- rate limit + server time ----------
create or replace function public.check_repost_rate()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
declare n integer;
begin
  -- Server time, so the count below cannot be dodged by back-dating (0115).
  new.created_at := now();
  select count(*) into n from public.highlight_reposts
   where user_id = new.user_id
     and created_at > now() - interval '1 hour';
  perform public.rate_limit_exceeded(n, 120, 'reposts');
  return new;
end;
$fn$;
revoke all on function public.check_repost_rate() from public, anon, authenticated;

drop trigger if exists trg_repost_rate on public.highlight_reposts;
create trigger trg_repost_rate
  before insert on public.highlight_reposts
  for each row execute function public.check_repost_rate();

-- ---------- the count on the card ----------
alter table public.live_highlights add column if not exists reposts_count integer not null default 0;

create or replace function public.bump_highlight_reposts()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
begin
  if tg_op = 'INSERT' then
    update public.live_highlights set reposts_count = reposts_count + 1 where id = new.highlight_id;
  else
    update public.live_highlights set reposts_count = greatest(reposts_count - 1, 0) where id = old.highlight_id;
  end if;
  return null;
end;
$fn$;
revoke all on function public.bump_highlight_reposts() from public, anon, authenticated;

drop trigger if exists trg_reposts_count on public.highlight_reposts;
create trigger trg_reposts_count
  after insert or delete on public.highlight_reposts
  for each row execute function public.bump_highlight_reposts();

-- Re-running fixes any drift.
update public.live_highlights h
   set reposts_count = coalesce((select count(*) from public.highlight_reposts r where r.highlight_id = h.id), 0)
 where h.reposts_count is distinct from coalesce((select count(*) from public.highlight_reposts r where r.highlight_id = h.id), 0);

-- ---------- the creator hears about it ----------
-- type 'repost', payload { highlight_id, kind ('live' | 'voice'), title }.
-- send-push groups them per highlight ("Sara and 3 more reposted your
-- highlight") once its 'repost' case is deployed; until then the row still
-- shows in the app's notifications list and no push is sent.
-- Follows the likes switch (notif_likes): TikTok files reposts with likes.
create or replace function public.notify_on_repost()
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
  -- One notification per reposter per item per day (same as likes, 0121).
  if exists (select 1 from public.notifications n
              where n.user_id = v_h.host_id
                and n.actor_id = new.user_id
                and n.type = 'repost'
                and n.payload->>'highlight_id' = new.highlight_id::text
                and n.created_at > now() - interval '24 hours') then
    return null;
  end if;
  insert into public.notifications (user_id, actor_id, type, payload)
  values (v_h.host_id, new.user_id, 'repost',
          jsonb_build_object('highlight_id', new.highlight_id,
                             'kind', coalesce(v_h.kind, 'live'),
                             'title', left(coalesce(v_h.title, ''), 80)));
  return null;
exception when others then
  -- A notification problem must never undo the repost itself.
  raise warning 'notify_on_repost: % (%)', sqlerrm, sqlstate;
  return null;
end;
$fn$;
revoke all on function public.notify_on_repost() from public, anon, authenticated;

drop trigger if exists trg_notify_on_repost on public.highlight_reposts;
create trigger trg_notify_on_repost
  after insert on public.highlight_reposts
  for each row execute function public.notify_on_repost();

commit;

-- Checks (SELECT only)
select 'highlight_reposts table' as check,
       case when to_regclass('public.highlight_reposts') is not null then 'OK' else 'MISSING' end as result
union all
select 'row level security on',
       case when (select relrowsecurity from pg_class where oid = 'public.highlight_reposts'::regclass) then 'OK' else 'OFF' end
union all
select 'three policies',
       case when (select count(*) from pg_policies where schemaname = 'public' and tablename = 'highlight_reposts') = 3 then 'OK' else 'WRONG' end
union all
select 'no update from the app',
       case when not has_table_privilege('authenticated', 'public.highlight_reposts', 'update') then 'OK' else 'EXPOSED' end
union all
select 'rate + count + notify triggers',
       case when (select count(*) from pg_trigger
                   where tgrelid = 'public.highlight_reposts'::regclass and not tgisinternal) = 3 then 'OK' else 'MISSING' end
union all
select 'reposts_count column',
       case when exists (select 1 from information_schema.columns
                          where table_schema = 'public' and table_name = 'live_highlights' and column_name = 'reposts_count') then 'OK' else 'MISSING' end;
