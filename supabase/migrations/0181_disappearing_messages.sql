-- ============================================================
-- 0181 (NOT APPLIED YET) - disappearing messages, as on WhatsApp
--
-- MUMBAI PROJECT ONLY (vfkwipvinmnybilcrdzr). Apply after 0180.
-- Safe to re-run. Nothing existing is changed or deleted: the setting
-- starts 'off' for every chat and only messages sent AFTER it is turned on
-- disappear (WhatsApp does the same).
--
-- Client request (10 Dec 2026): "now / 24 hours / always". Mapped to:
--   always    -> 'off'   messages stay (the default)
--   24 hours  -> '24h'   each message goes 24 hours after it was sent
--   (added)   -> '7d'    each message goes 7 days after it was sent
--   now       -> 'seen'  each message goes once everyone else has read it
--
-- ============================================================
-- WHAT THIS ADDS
-- ============================================================
-- 1. chats.disappearing_mode ('off' | '24h' | '7d' | 'seen', default 'off'),
--    chats.disappearing_set_by, chats.disappearing_set_at. Changed only
--    through set_chat_disappearing(); a direct UPDATE from the app is refused
--    by guard_chat_disappearing (as guard_chat_theme does for themes).
--
-- 2. messages.expires_at (null = stays) and messages.expires_on_seen.
--    trg_zz_message_expiry (BEFORE INSERT) stamps them from the chat's mode
--    at the moment of sending; whatever the app sent in those columns is
--    overwritten, so a client cannot opt a message out. System lines (the
--    "turned on disappearing messages" notice itself, group changes) and
--    call records never disappear.
--
-- 3. 'seen' mode. The read receipt is chat_members.last_read_at, moved
--    forward by mark_chat_read() (0041) whenever someone has the thread open.
--    tr_expire_seen_messages (AFTER UPDATE OF last_read_at) finds this chat's
--    messages still waiting (expires_on_seen) that EVERY member other than
--    the sender has now read (created_at <= the smallest last_read_at of the
--    others) and gives them expires_at = now() + 5 minutes.
--      Why 5 minutes: the reader has the thread open when the stamp moves, so
--      the message must not vanish under their eyes the moment they see it;
--      five minutes is enough to read a long message or look at a photo, and
--      the sender's phone picks up the change on its next refresh. Together
--      with the 5-minute purge the message is gone 5-10 minutes after the
--      last person saw it.
--      A safety cap: a 'seen' message nobody reads (a member who never opens
--      the chat) still goes after 7 days, so 'now' is never "forever".
--
-- 4. Hidden at once, deleted soon after. The "messages members read" policy
--    now also requires expires_at is null or in the future, so an expired
--    message drops out of every read (thread, inbox preview via
--    chat_latest_messages, which is SECURITY INVOKER) the moment it expires.
--    chat_unread_counts is SECURITY DEFINER, so it gets the same filter.
--    purge_expired_messages() (pg_cron 'purge-expired-messages', every 5
--    minutes) deletes the rows (reactions and polls cascade; replies to them
--    keep their text, reply_to_id goes null), deletes their message
--    notifications (which hold a text preview), and queues their own
--    attachments in media_delete_queue, as story deletes do (0102 / 0110).
--
-- ── KNOWN GAP: attachment bytes ──
-- Chat photos, videos, voice notes and documents live in the PRIVATE
-- Supabase Storage bucket chat-media (signed URLs), not in R2. The current
-- media-delete-queue function handles R2 URLs only and will settle these
-- rows as 'skipped' / 'not_r2_media'. Storage refuses deletes made with SQL
-- (storage.protect_delete), so the bytes can only be removed through the
-- Storage API: media-delete-queue needs a branch that turns a
-- /storage/v1/object/sign/chat-media/<path> URL into <path> and calls
-- storage.from('chat-media').remove([path]) with the service role. The
-- rows are queued now (source 'messages') so nothing is lost meanwhile; the
-- files are already unreachable to members because the message rows that
-- carried their links are gone and links expire after 7 days.
-- Shared links that do not belong to the message (a shared video's link,
-- a story reply's picture, a KLIPY GIF) are never queued.
-- ============================================================

begin;

-- ── 1. The setting ─────────────────────────────────────────────────────
alter table public.chats add column if not exists disappearing_mode text not null default 'off';
alter table public.chats add column if not exists disappearing_set_by uuid;
alter table public.chats add column if not exists disappearing_set_at timestamptz;

do $c$
begin
  if not exists (select 1 from pg_constraint
                  where conname = 'chats_disappearing_mode_check'
                    and conrelid = 'public.chats'::regclass) then
    alter table public.chats
      add constraint chats_disappearing_mode_check
      check (disappearing_mode in ('off', '24h', '7d', 'seen'));
  end if;
end;
$c$;

create or replace function public.guard_chat_disappearing()
returns trigger
language plpgsql
set search_path = public
as $fn$
begin
  if current_user in ('authenticated', 'anon')
     and (new.disappearing_mode is distinct from old.disappearing_mode
          or new.disappearing_set_by is distinct from old.disappearing_set_by
          or new.disappearing_set_at is distinct from old.disappearing_set_at) then
    raise exception 'disappearing messages are changed through set_chat_disappearing'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$fn$;
revoke all on function public.guard_chat_disappearing() from public, anon, authenticated;

drop trigger if exists tr_guard_chat_disappearing on public.chats;
create trigger tr_guard_chat_disappearing
  before update on public.chats
  for each row execute function public.guard_chat_disappearing();


-- ── 2. Per message ─────────────────────────────────────────────────────
alter table public.messages add column if not exists expires_at timestamptz;
alter table public.messages add column if not exists expires_on_seen boolean not null default false;

create index if not exists idx_messages_expires_at
  on public.messages (expires_at) where expires_at is not null;
create index if not exists idx_messages_waiting_seen
  on public.messages (chat_id, created_at) where expires_on_seen;

create or replace function public.stamp_message_expiry()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
declare v_mode text;
begin
  new.expires_at := null;
  new.expires_on_seen := false;
  if new.type in ('system', 'call') then
    return new;
  end if;
  select disappearing_mode into v_mode from public.chats where id = new.chat_id;
  if v_mode = '24h' then
    new.expires_at := now() + interval '24 hours';
  elsif v_mode = '7d' then
    new.expires_at := now() + interval '7 days';
  elsif v_mode = 'seen' then
    new.expires_on_seen := true;
    new.expires_at := now() + interval '7 days';   -- the cap, see the header
  end if;
  return new;
end;
$fn$;
revoke all on function public.stamp_message_expiry() from public, anon, authenticated;

-- "zz": after trg_00_server_time and the guards (BEFORE triggers run in name order).
drop trigger if exists trg_zz_message_expiry on public.messages;
create trigger trg_zz_message_expiry
  before insert on public.messages
  for each row execute function public.stamp_message_expiry();


-- ── 3. 'seen': start the clock when everyone else has read it ──────────
create or replace function public.expire_seen_messages()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
begin
  if not exists (select 1 from public.messages w
                  where w.chat_id = new.chat_id and w.expires_on_seen
                    and w.created_at <= new.last_read_at) then
    return null;
  end if;
  update public.messages m
     set expires_at      = least(coalesce(m.expires_at, 'infinity'::timestamptz), now() + interval '5 minutes'),
         expires_on_seen = false
   where m.chat_id = new.chat_id
     and m.expires_on_seen
     and m.created_at <= (
           select min(coalesce(o.last_read_at, '-infinity'::timestamptz))
             from public.chat_members o
            where o.chat_id = m.chat_id and o.user_id <> m.from_user_id);
  return null;
exception when others then
  -- A read receipt must never fail because of this.
  raise warning 'expire_seen_messages: % (%)', sqlerrm, sqlstate;
  return null;
end;
$fn$;
revoke all on function public.expire_seen_messages() from public, anon, authenticated;

drop trigger if exists tr_expire_seen_messages on public.chat_members;
create trigger tr_expire_seen_messages
  after update of last_read_at on public.chat_members
  for each row
  when (new.last_read_at is distinct from old.last_read_at
        and (old.last_read_at is null or new.last_read_at > old.last_read_at))
  execute function public.expire_seen_messages();


-- ── 4. Change it ───────────────────────────────────────────────────────
-- Any member of a direct chat (not while it is still an unanswered request
-- from you, not when either side blocked the other: the rules set_chat_theme
-- uses). In a group, admins and the owner only, like the group's name and
-- photo (0147 group_caller_role). Writes a system line both sides see.
create or replace function public.set_chat_disappearing(p_chat_id uuid, p_mode text)
returns text
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_me   uuid := auth.uid();
  v_mode text := lower(btrim(coalesce(p_mode, '')));
  v_type text;
  v_old  text;
begin
  if v_me is null then
    raise exception 'not_signed_in' using errcode = '42501';
  end if;
  if v_mode not in ('off', '24h', '7d', 'seen') then
    raise exception 'bad_mode' using errcode = '22023';
  end if;
  select type, disappearing_mode into v_type, v_old from public.chats where id = p_chat_id;
  if v_type is null then
    raise exception 'chat_not_found' using errcode = 'P0002';
  end if;

  if v_type = 'group' then
    perform public.group_caller_role(p_chat_id, true);   -- not_member / not_admin
  else
    if not exists (select 1 from public.chat_members
                    where chat_id = p_chat_id and user_id = v_me) then
      raise exception 'not_member' using errcode = '42501';
    end if;
    if exists (select 1 from public.chat_members o
                where o.chat_id = p_chat_id and o.user_id <> v_me
                  and public.is_blocked_between(o.user_id, v_me)) then
      raise exception 'blocked' using errcode = '42501';
    end if;
    if exists (select 1 from public.chat_members o
                where o.chat_id = p_chat_id and o.user_id <> v_me
                  and o.accepted_at is null
                  and not exists (select 1 from public.follows f
                                   where f.follower_id = o.user_id and f.followed_id = v_me)
                  and not exists (select 1 from public.messages m
                                   where m.chat_id = p_chat_id and m.from_user_id = o.user_id)) then
      raise exception 'not_accepted' using errcode = '42501';
    end if;
  end if;

  if v_old is not distinct from v_mode then
    return v_mode;
  end if;

  update public.chats
     set disappearing_mode   = v_mode,
         disappearing_set_by = v_me,
         disappearing_set_at = now()
   where id = p_chat_id;

  -- {"group":"disappearing","mode":"24h","actor":...,"actor_name":...}; the
  -- app turns it into "Allen turned on disappearing messages: 24 hours".
  perform public.group_system_message(p_chat_id, v_me,
    jsonb_build_object('group', 'disappearing', 'mode', v_mode));
  return v_mode;
end;
$fn$;
revoke all on function public.set_chat_disappearing(uuid, text) from public, anon;
grant execute on function public.set_chat_disappearing(uuid, text) to authenticated;


-- ── 5. Expired = invisible ─────────────────────────────────────────────
drop policy if exists "messages members read" on public.messages;
create policy "messages members read" on public.messages
  for select
  using (public.is_chat_member(chat_id) and (expires_at is null or expires_at > now()));

create or replace function public.chat_unread_counts()
returns table(chat_id uuid, unread_count integer)
language sql
stable
security definer
set search_path = public
as $fn$
  select cm.chat_id,
         count(m.id)::integer as unread_count
    from public.chat_members cm
    left join public.messages m
           on m.chat_id = cm.chat_id
          and m.from_user_id <> cm.user_id
          and m.type <> 'call'                      -- call log rows are not messages
          and m.created_at > coalesce(cm.last_read_at, cm.joined_at)
          and (m.expires_at is null or m.expires_at > now())
   where cm.user_id = auth.uid()
   group by cm.chat_id;
$fn$;


-- ── 6. The purge ───────────────────────────────────────────────────────
-- At most 5000 rows a run so one run never holds locks for long; a backlog
-- clears over a few runs.
create or replace function public.purge_expired_messages()
returns integer
language plpgsql
security definer
set search_path = public
as $fn$
declare n integer;
begin
  with gone as (
    delete from public.messages
     where id in (select id from public.messages
                   where expires_at is not null and expires_at <= now()
                   order by expires_at
                   limit 5000)
    returning id, chat_id, type, attachment_url
  ),
  notes as (
    delete from public.notifications nt
     using gone g
     where nt.type = 'message'
       and nt.payload->>'message_id' = g.id::text
    returning nt.id
  ),
  queued as (
    insert into public.media_delete_queue as q (url, source)
    select distinct g.attachment_url, 'messages'
      from gone g
     where g.type in ('image', 'video', 'voice', 'file')
       and g.attachment_url like '%/storage/v1/object/sign/chat-media/%'
    on conflict (url) do nothing
    returning q.id
  )
  select count(*) into n from gone;
  return n;
end;
$fn$;
revoke all on function public.purge_expired_messages() from public, anon, authenticated;
grant execute on function public.purge_expired_messages() to service_role;

commit;


-- ── Schedule the purge ─────────────────────────────────────────────────
-- Every 5 minutes. Outside the transaction and guarded, as in 0102 / 0110.
do $sched$
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    raise notice 'pg_cron is not enabled - NOTHING HAS BEEN SCHEDULED. Enable it (Database -> Extensions) and run this file again.';
    return;
  end if;
  begin perform cron.unschedule('purge-expired-messages'); exception when others then null; end;
  perform cron.schedule('purge-expired-messages', '*/5 * * * *',
    $job$ select public.purge_expired_messages(); $job$);
end;
$sched$;


-- Checks (SELECT only)
select 'chats.disappearing_mode' as check,
       case when exists (select 1 from information_schema.columns
                          where table_schema = 'public' and table_name = 'chats' and column_name = 'disappearing_mode')
            then 'OK' else 'MISSING' end as result
union all
select 'messages.expires_at',
       case when exists (select 1 from information_schema.columns
                          where table_schema = 'public' and table_name = 'messages' and column_name = 'expires_at')
            then 'OK' else 'MISSING' end
union all
select 'expiry trigger',
       case when exists (select 1 from pg_trigger where tgname = 'trg_zz_message_expiry') then 'OK' else 'MISSING' end
union all
select 'seen trigger',
       case when exists (select 1 from pg_trigger where tgname = 'tr_expire_seen_messages') then 'OK' else 'MISSING' end
union all
select 'read policy hides expired',
       case when (select pg_get_expr(polqual, polrelid) from pg_policy
                   where polrelid = 'public.messages'::regclass and polname = 'messages members read') like '%expires_at%'
            then 'OK' else 'MISSING' end
union all
select 'purge private',
       case when not has_function_privilege('authenticated', 'public.purge_expired_messages()', 'execute') then 'OK' else 'EXPOSED' end
union all
select 'purge scheduled',
       case when exists (select 1 from pg_extension where extname = 'pg_cron')
                 and exists (select 1 from cron.job where jobname = 'purge-expired-messages')
            then 'OK' else 'NOT SCHEDULED' end;
