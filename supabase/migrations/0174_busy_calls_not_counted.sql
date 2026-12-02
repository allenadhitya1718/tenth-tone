-- Calls (client report, 3 Dec 2026): after a few tries to reach someone who
-- was already in a call, a group call said "No one in this group can be
-- called right now". The caller had used up the 20-calls-an-hour limit, 11 of
-- them calls the other phone turned down at once because it was busy.
--  1. A call declined within 3 seconds (the busy auto-decline in
--     useIncomingCalls; the app shows "On another call") no longer counts
--     towards the call limits: nobody's phone rang.
--  2. start_group_call says "too many calls, wait a little" when the limit is
--     why nobody could be rung, instead of "no one in this group".
-- Undo: re-run the definitions of check_call_rate and start_group_call from
-- before this migration (0114 / 0145) and drop call_was_busy.

begin;

create or replace function public.call_was_busy(p_status text, p_created timestamptz, p_ended timestamptz)
returns boolean
language sql
immutable
as $$
  select p_status = 'declined'
     and p_ended is not null
     and p_ended - p_created < interval '3 seconds';
$$;

CREATE OR REPLACE FUNCTION public.check_call_rate()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare n_total integer; n_callee integer;
begin
  -- Calls the other phone turned down at once because it was already in a
  -- call (a busy signal, nobody's phone rang) do not count (0174).
  select count(*) into n_total from public.calls
   where caller_id = new.caller_id
     and created_at > now() - interval '1 hour'
     and not public.call_was_busy(status, created_at, ended_at);
  perform public.rate_limit_exceeded(n_total, 20, 'calls');

  if new.root_id is null then
    select count(*) into n_callee from public.calls
     where caller_id = new.caller_id
       and callee_id = new.callee_id
       and root_id is null
       and created_at > now() - interval '1 hour'
       and not public.call_was_busy(status, created_at, ended_at);
    perform public.rate_limit_exceeded(n_callee, 10, 'calls to this person');
  end if;
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION public.start_group_call(p_chat_id uuid, p_kind text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_me      uuid := auth.uid();
  v_root    public.calls;
  v_cap     integer;
  v_rung    integer := 0;
  v_skipped integer := 0;
  v_member  record;
  v_limited boolean := false;
begin
  if v_me is null then
    raise exception 'not signed in';
  end if;
  if p_kind is null or p_kind not in ('audio', 'video') then
    raise exception 'invalid call kind';
  end if;
  if not exists (select 1 from public.chats c where c.id = p_chat_id and c.type = 'group') then
    raise exception 'no such group';
  end if;
  if not exists (select 1 from public.chat_members cm where cm.chat_id = p_chat_id and cm.user_id = v_me) then
    raise exception 'you are not in this group';
  end if;

  -- People in the call, the caller included (the app's GROUP_LIMIT).
  v_cap := case when p_kind = 'video' then 4 else 8 end;

  perform set_config('flyp.group_call_root', 'on', true);
  insert into public.calls (caller_id, callee_id, chat_id, kind, status, channel, group_chat_id)
  values (v_me, v_me, p_chat_id, p_kind, 'accepted', 'pending', p_chat_id)
  returning * into v_root;
  perform set_config('flyp.group_call_root', 'off', true);

  -- Members who accepted the group first, then by how long they have been in it.
  for v_member in
    select cm.user_id
      from public.chat_members cm
     where cm.chat_id = p_chat_id and cm.user_id <> v_me
     order by cm.accepted_at nulls last, cm.joined_at
  loop
    if v_rung >= v_cap - 1 then
      v_skipped := v_skipped + 1;
      continue;
    end if;
    begin
      insert into public.calls (caller_id, callee_id, chat_id, kind, status, channel, root_id)
      values (v_me, v_member.user_id, null, p_kind, 'ringing', v_root.channel, v_root.id);
      v_rung := v_rung + 1;
    exception when others then
      -- may_ring said no ('blocked'), a block with someone in the call, or the
      -- rate limit: this member is not rung.
      v_skipped := v_skipped + 1;
      if sqlerrm like 'too many%' then
        v_limited := true;
      end if;
    end;
  end loop;

  if v_rung = 0 then
    -- Over the caller's own call limit: say that, not "no one can be called"
    -- (0174; the app shows its "too many calls, wait a little" text).
    if v_limited then
      perform public.rate_limit_exceeded(1, 1, 'calls');
    end if;
    raise exception 'no one in this group can be called';
  end if;

  return jsonb_build_object(
    'call_id', v_root.id,
    'channel', v_root.channel,
    'rung',    v_rung,
    'skipped', v_skipped
  );
end;
$function$;

revoke all on function public.start_group_call(uuid, text) from public, anon;
grant execute on function public.start_group_call(uuid, text) to authenticated;

commit;
