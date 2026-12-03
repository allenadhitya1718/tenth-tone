-- ============================================================
-- 0179 - walkie-talkie heard with the app closed (client request, 3 Dec 2026:
--        "when a friend talks, the receiver hears it even when FLYP is
--        fully closed", like a real walkie-talkie)
--
-- MUMBAI PROJECT ONLY (vfkwipvinmnybilcrdzr). Apply AFTER 0178.
-- Safe to re-run.
--
-- Nothing here records or stores audio. The audio still only flows live
-- through the chat's Agora channel ('walkie_<chat id>', 0106). What is new is
-- a "someone started talking" wake-up:
--
--   walkie_listeners  one row per (chat, person) who switched on "Listen in
--                     the background" in that chat. Members manage their own
--                     row only, and only in a chat where walkie_allowed (0106)
--                     says yes. The row goes with the membership (composite
--                     foreign key to chat_members, ON DELETE CASCADE): leaving
--                     the chat, being removed, or the chat being deleted takes
--                     it away. Blocking someone in a one-to-one chat removes
--                     both people's rows of that chat (trigger below); in a
--                     group, blocks are applied when the ping is sent.
--                     channel_uuid: iPhone only, the Push to Talk channel
--                     (PTChannelManager) the app joined for this chat.
--   push_tokens.kind  'device' (every existing row: the ordinary FCM / APNs
--                     token) or 'ptt' (iPhone Push to Talk token, APNs topic
--                     <bundle>.voip-ptt). send-push sends ordinary pushes to
--                     'device' rows only; walkie-ping sends to 'ptt' rows.
--   walkie_ping_state the last time each talker pinged each chat: ONE row per
--                     (chat, talker), overwritten, never a history. It is the
--                     20-second rate limit and nothing else.
--   walkie_ping_take(chat, talker)  service role only (the walkie-ping Edge
--                     Function). Takes the rate limit and returns who to wake:
--                     opted-in members other than the talker, still members,
--                     no block either way, with their tokens.
--
-- ORDER OF DEPLOYMENT: deploy the new send-push (it skips kind 'ptt') BEFORE
-- any iPhone build registers a 'ptt' token; the old send-push would send an
-- ordinary alert to a PTT token, APNs would answer DeviceTokenNotForTopic and
-- the row would be deleted as dead.
-- ============================================================

begin;

-- ── push_tokens.kind ────────────────────────────────────────────────────
alter table public.push_tokens
  add column if not exists kind text not null default 'device';

alter table public.push_tokens drop constraint if exists push_tokens_kind_check;
alter table public.push_tokens add constraint push_tokens_kind_check
  check (kind in ('device', 'ptt') and (kind <> 'ptt' or platform = 'ios'));

-- ── walkie_listeners ────────────────────────────────────────────────────
create table if not exists public.walkie_listeners (
  chat_id      uuid not null,
  user_id      uuid not null,
  platform     text not null check (platform in ('android', 'ios')),
  channel_uuid uuid,
  created_at   timestamptz not null default now(),
  primary key (chat_id, user_id),
  constraint walkie_listeners_member_fkey
    foreign key (chat_id, user_id) references public.chat_members (chat_id, user_id) on delete cascade
);

create index if not exists walkie_listeners_user_idx on public.walkie_listeners (user_id);

alter table public.walkie_listeners enable row level security;

drop policy if exists "walkie listeners read own" on public.walkie_listeners;
create policy "walkie listeners read own" on public.walkie_listeners
  for select to authenticated
  using (user_id = auth.uid());

-- Opting in needs the same right as listening at all (0106): a member, not
-- an unanswered request, no block in a one-to-one chat.
drop policy if exists "walkie listeners add own" on public.walkie_listeners;
create policy "walkie listeners add own" on public.walkie_listeners
  for insert to authenticated
  with check (user_id = auth.uid() and public.walkie_allowed(chat_id));

drop policy if exists "walkie listeners change own" on public.walkie_listeners;
create policy "walkie listeners change own" on public.walkie_listeners
  for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid() and public.walkie_allowed(chat_id));

drop policy if exists "walkie listeners remove own" on public.walkie_listeners;
create policy "walkie listeners remove own" on public.walkie_listeners
  for delete to authenticated
  using (user_id = auth.uid());

revoke all on public.walkie_listeners from anon;
grant select, insert, update, delete on public.walkie_listeners to authenticated;

-- A block in a one-to-one chat switches background listening off for both.
create or replace function public.walkie_listeners_on_block()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.walkie_listeners l
   using public.chats c
   where c.id = l.chat_id
     and c.type = 'dm'
     and l.user_id in (new.blocker_id, new.blocked_id)
     and exists (select 1 from public.chat_members a where a.chat_id = c.id and a.user_id = new.blocker_id)
     and exists (select 1 from public.chat_members b where b.chat_id = c.id and b.user_id = new.blocked_id);
  return new;
end;
$$;

revoke all on function public.walkie_listeners_on_block() from public, anon, authenticated;

drop trigger if exists tr_walkie_listeners_on_block on public.blocks;
create trigger tr_walkie_listeners_on_block
  after insert on public.blocks
  for each row execute function public.walkie_listeners_on_block();

-- ── walkie_ping_state (the rate limit) ──────────────────────────────────
create table if not exists public.walkie_ping_state (
  chat_id      uuid not null references public.chats (id) on delete cascade,
  talker_id    uuid not null references public.profiles (id) on delete cascade,
  last_ping_at timestamptz not null default now(),
  primary key (chat_id, talker_id)
);

-- Service role only: no policy, so RLS refuses every app request.
alter table public.walkie_ping_state enable row level security;
revoke all on public.walkie_ping_state from anon, authenticated;

-- ── walkie_ping_take ────────────────────────────────────────────────────
-- { limited: true } when this talker pinged this chat in the last 20 s;
-- otherwise { limited: false, targets: [ { user_id, platform, channel_uuid,
-- tokens: [ { token, platform, kind, lang, caps } ] } ] }.
-- The caller (walkie-ping) has already checked walkie_allowed AS the talker.
create or replace function public.walkie_ping_take(p_chat_id uuid, p_talker uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_took boolean;
  v_targets jsonb;
begin
  if p_chat_id is null or p_talker is null then
    return jsonb_build_object('limited', true);
  end if;

  insert into public.walkie_ping_state as s (chat_id, talker_id, last_ping_at)
  values (p_chat_id, p_talker, now())
  on conflict (chat_id, talker_id) do update
     set last_ping_at = excluded.last_ping_at
   where s.last_ping_at < now() - interval '20 seconds'
  returning true into v_took;

  if v_took is distinct from true then
    return jsonb_build_object('limited', true);
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'user_id', l.user_id,
           'platform', l.platform,
           'channel_uuid', l.channel_uuid,
           'tokens', (
             select coalesce(jsonb_agg(jsonb_build_object(
                      'token', t.token, 'platform', t.platform, 'kind', t.kind,
                      'lang', t.lang, 'caps', t.caps)), '[]'::jsonb)
               from public.push_tokens t
              where t.user_id = l.user_id
                and t.platform in ('android', 'ios')
           )
         )), '[]'::jsonb)
    into v_targets
    from public.walkie_listeners l
    join public.chat_members m on m.chat_id = l.chat_id and m.user_id = l.user_id
   where l.chat_id = p_chat_id
     and l.user_id <> p_talker
     and not exists (
       select 1 from public.blocks b
        where (b.blocker_id = l.user_id and b.blocked_id = p_talker)
           or (b.blocker_id = p_talker and b.blocked_id = l.user_id)
     );

  return jsonb_build_object('limited', false, 'targets', v_targets);
end;
$$;

revoke all on function public.walkie_ping_take(uuid, uuid) from public, anon, authenticated;
grant execute on function public.walkie_ping_take(uuid, uuid) to service_role;

commit;

-- ── Verification (SELECT only) ─────────────────────────────────────────
-- Every row should read OK.
select 'push_tokens.kind' as check,
       case when exists (select 1 from information_schema.columns
                          where table_schema = 'public' and table_name = 'push_tokens' and column_name = 'kind')
            then 'OK' else 'MISSING' end as result
union all select 'existing tokens are device',
       case when not exists (select 1 from public.push_tokens where kind <> 'device') then 'OK' else 'HAS PTT ROWS' end
union all select 'walkie_listeners RLS',
       case when (select relrowsecurity from pg_class where oid = 'public.walkie_listeners'::regclass) then 'OK' else 'RLS OFF' end
union all select 'walkie_ping_state RLS',
       case when (select relrowsecurity from pg_class where oid = 'public.walkie_ping_state'::regclass) then 'OK' else 'RLS OFF' end
union all select 'walkie_ping_take not callable by the app',
       case when not has_function_privilege('authenticated', 'public.walkie_ping_take(uuid,uuid)', 'execute')
             and not has_function_privilege('anon', 'public.walkie_ping_take(uuid,uuid)', 'execute')
            then 'OK' else 'EXPOSED' end
union all select 'block trigger',
       case when exists (select 1 from pg_trigger where tgname = 'tr_walkie_listeners_on_block') then 'OK' else 'MISSING' end;
