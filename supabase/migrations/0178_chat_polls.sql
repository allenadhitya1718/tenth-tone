-- 0178 (NOT APPLIED YET) - polls, contact cards and documents in chats
--
-- Client request (3 Dec 2026): the chat "+" sheet offers Poll, Contact and
-- Document as well as Camera, Photos, Video and Location, like WhatsApp.
--
-- Apply after 0177 (0176/0177 do not touch messages). Safe to re-run.
-- Nothing is back-filled or deleted. send-push does NOT need redeploying:
-- a poll's and a contact's push body is the payload text written below
-- ("📊 <question>", "👤 <name>"), which every send-push already shows for a
-- kind it has no label for; a document keeps send-push's own "📎 File".
--
-- ============================================================
-- HOW IT IS STORED
-- ============================================================
-- A poll, a contact card and a document are ordinary chat messages, so they
-- keep everything messages already have: the "messages members insert"
-- policy (membership, blocks and who-can-message via may_message_in_chat),
-- the 0050/0115 rate limits (check_message_rate), notifications, replies,
-- reactions, delete-own, realtime and the inbox preview.
--
-- 1. messages.meta (jsonb, new): the structured part, written once with the
--    message and never changed (messages has no UPDATE policy):
--      poll     {"question": text, "options": [text, ...], "multi": bool}
--      contact  {"name": text, "phones": [{"label","number"}],
--                "emails": [{"label","address"}]}
--      file     {"name": text, "size": bytes, "mime": text}
--    messages.text carries a readable copy (the question, the contact's name,
--    the file name), which is what an older app shows as a plain bubble and
--    what the inbox preview and pushes read. guard_message_meta (trigger)
--    validates and normalises meta and rewrites text from it, so the two
--    cannot disagree.
-- 2. messages.type gains 'poll' and 'contact'. A document uses the existing
--    'file' type (the web app already shows 'file' rows as a download link);
--    its bytes go to the private chat-media bucket exactly like a photo
--    (<uid>/<chat id>/msg-<ts>.<ext>, signed URLs, "chat media members read"
--    and the daily upload quota). chat-media's size cap goes from 20 MB to
--    25 MB for documents; photos and videos keep the app's own 20 MB check.
-- 3. chat_polls: one row per poll message (created by a trigger from meta):
--    chat id, single/multiple choice, number of options, updated_at. It is
--    what a vote locks, and its UPDATE is the realtime signal ("votes on
--    this poll changed") that the open thread listens to, filtered by chat.
--    Deleted with its message (cascade), and its votes with it.
-- 4. chat_poll_votes: (message, user, option). Readable by chat members,
--    minus people blocked with the reader in either direction. Not writable
--    by the app at all: only vote_chat_poll writes it.
-- 5. vote_chat_poll(message, option, on): votes or unvotes atomically under
--    a lock on the poll row. Only chat members, only while the poll message
--    exists, only where you may message (a block in a 1:1 stops voting as it
--    stops messages), option must exist. Single-choice polls keep one option
--    per person (the RPC swaps it; a partial unique index is the backstop).
--    Rate limited through edge_rate_take (0120): 300 votes an hour, 2000 a
--    day per person. Returns the options you now have chosen.
-- 6. notify_on_message: '📊 <question>' for a poll, '👤 <name>' for a
--    contact, '📎 <file name>' for a document (restated from 0146).
--
-- ============================================================
-- UNDO (run in this order; polls, contact cards and documents already sent
-- become plain text bubbles in the app)
-- ============================================================
--   drop function if exists public.vote_chat_poll(uuid, integer, boolean);
--   alter publication supabase_realtime drop table public.chat_polls;
--   drop table if exists public.chat_poll_votes;
--   drop table if exists public.chat_polls;
--   drop trigger if exists tr_zz_create_chat_poll on public.messages;
--   drop function if exists public.create_chat_poll_row();
--   drop trigger if exists tr_guard_message_meta on public.messages;
--   drop function if exists public.guard_message_meta();
--   re-run 0146's notify_on_message() definition;
--   delete from public.messages where type in ('poll', 'contact');
--   restate messages_type_check without 'poll', 'contact' (list in 0151);
--   alter table public.messages drop constraint if exists messages_meta_check;
--   alter table public.messages drop column if exists meta;
--   update storage.buckets set file_size_limit = 20971520 where id = 'chat-media';
-- The app checks for chat_polls before offering Poll, Contact or Document
-- and reads messages without meta when the column is missing (42703), so an
-- undo hides the three entries and leaves the chat working.

begin;

-- ── 1. messages.meta ────────────────────────────────────────────────────
alter table public.messages add column if not exists meta jsonb;

alter table public.messages drop constraint if exists messages_meta_check;
alter table public.messages
  add constraint messages_meta_check
  check (meta is null
         or (jsonb_typeof(meta) = 'object' and pg_column_size(meta) <= 8192));

-- ── 2. messages.type ────────────────────────────────────────────────────
-- Restated in full (a check constraint cannot be added to); the list is
-- the live one (0151's) plus 'poll' and 'contact'.
alter table public.messages drop constraint if exists messages_type_check;
alter table public.messages
  add constraint messages_type_check
  check (type in ('text', 'voice', 'image', 'video', 'sticker', 'system',
                  'file', 'location', 'call', 'gif', 'video_share',
                  'story_reply', 'poll', 'contact'));

-- ── 3. validating and normalising meta ─────────────────────────────────
-- Runs on every insert. A row without meta of a type that does not need it
-- passes untouched (older apps, the web app's 'file' rows).
create or replace function public.guard_message_meta()
returns trigger
language plpgsql
set search_path = public
as $fn$
declare
  v_q       text;
  v_opts    jsonb := '[]'::jsonb;
  v_el      jsonb;
  v_s       text;
  v_seen    text[] := '{}';
  v_name    text;
  v_phones  jsonb := '[]'::jsonb;
  v_emails  jsonb := '[]'::jsonb;
  v_size    numeric;
  v_mime    text;
  v_ext     text;
begin
  if new.type = 'poll' then
    if new.meta is null or jsonb_typeof(new.meta) <> 'object' then
      raise exception 'poll_invalid' using errcode = '22023';
    end if;
    v_q := btrim(coalesce(new.meta->>'question', ''));
    if char_length(v_q) < 1 or char_length(v_q) > 200 then
      raise exception 'poll_question_length' using errcode = '22023';
    end if;
    if coalesce(jsonb_typeof(new.meta->'options'), '') <> 'array'
       or jsonb_array_length(new.meta->'options') not between 2 and 12 then
      raise exception 'poll_option_count' using errcode = '22023';
    end if;
    for v_el in select value from jsonb_array_elements(new.meta->'options') loop
      if jsonb_typeof(v_el) <> 'string' then
        raise exception 'poll_option_invalid' using errcode = '22023';
      end if;
      v_s := btrim(v_el #>> '{}');
      if char_length(v_s) < 1 or char_length(v_s) > 100 then
        raise exception 'poll_option_length' using errcode = '22023';
      end if;
      if lower(v_s) = any (v_seen) then
        raise exception 'poll_option_duplicate' using errcode = '22023';
      end if;
      v_seen := v_seen || lower(v_s);
      v_opts := v_opts || to_jsonb(v_s);
    end loop;
    if coalesce(jsonb_typeof(new.meta->'multi'), '') <> 'boolean' then
      raise exception 'poll_invalid' using errcode = '22023';
    end if;
    new.meta := jsonb_build_object('question', v_q, 'options', v_opts,
                                   'multi', (new.meta->>'multi')::boolean);
    new.text := v_q;
    new.attachment_url := null;
    return new;
  end if;

  if new.type = 'contact' then
    if new.meta is null or jsonb_typeof(new.meta) <> 'object' then
      raise exception 'contact_invalid' using errcode = '22023';
    end if;
    v_name := btrim(coalesce(new.meta->>'name', ''));
    if char_length(v_name) < 1 or char_length(v_name) > 200 then
      raise exception 'contact_invalid' using errcode = '22023';
    end if;
    if jsonb_typeof(coalesce(new.meta->'phones', '[]')) <> 'array'
       or jsonb_typeof(coalesce(new.meta->'emails', '[]')) <> 'array'
       or jsonb_array_length(coalesce(new.meta->'phones', '[]')) > 20
       or jsonb_array_length(coalesce(new.meta->'emails', '[]')) > 20 then
      raise exception 'contact_invalid' using errcode = '22023';
    end if;
    for v_el in select value from jsonb_array_elements(coalesce(new.meta->'phones', '[]')) loop
      v_s := btrim(coalesce(v_el->>'number', ''));
      if jsonb_typeof(v_el) <> 'object' or char_length(v_s) not between 1 and 50
         or v_s !~ '^[0-9+()#*.,;/ -]+$' then
        raise exception 'contact_invalid' using errcode = '22023';
      end if;
      v_phones := v_phones || jsonb_build_object('number', v_s,
                    'label', left(btrim(coalesce(v_el->>'label', '')), 50));
    end loop;
    for v_el in select value from jsonb_array_elements(coalesce(new.meta->'emails', '[]')) loop
      v_s := btrim(coalesce(v_el->>'address', ''));
      if jsonb_typeof(v_el) <> 'object' or char_length(v_s) not between 3 and 200
         or position('@' in v_s) = 0 then
        raise exception 'contact_invalid' using errcode = '22023';
      end if;
      v_emails := v_emails || jsonb_build_object('address', v_s,
                    'label', left(btrim(coalesce(v_el->>'label', '')), 50));
    end loop;
    if jsonb_array_length(v_phones) + jsonb_array_length(v_emails) = 0 then
      raise exception 'contact_empty' using errcode = '22023';
    end if;
    new.meta := jsonb_build_object('name', v_name, 'phones', v_phones, 'emails', v_emails);
    new.text := v_name;
    new.attachment_url := null;
    return new;
  end if;

  if new.type = 'file' and new.meta is not null then
    if jsonb_typeof(new.meta) <> 'object' or new.attachment_url is null then
      raise exception 'file_invalid' using errcode = '22023';
    end if;
    v_name := btrim(coalesce(new.meta->>'name', ''));
    if char_length(v_name) < 1 or char_length(v_name) > 255 then
      raise exception 'file_invalid' using errcode = '22023';
    end if;
    -- Documents, spreadsheets, slides, text, zip and audio only (no apps or
    -- scripts), the same list the app's picker offers.
    v_ext := lower(substring(v_name from '\.([A-Za-z0-9]{1,5})$'));
    if v_ext is null or v_ext not in ('pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx',
                                      'txt', 'zip', 'mp3', 'm4a', 'aac', 'wav', 'ogg',
                                      'oga', 'opus', 'flac', 'amr', '3gp', 'caf', 'weba') then
      raise exception 'file_type_not_allowed' using errcode = '22023';
    end if;
    if coalesce(jsonb_typeof(new.meta->'size'), '') <> 'number' then
      raise exception 'file_invalid' using errcode = '22023';
    end if;
    v_size := (new.meta->>'size')::numeric;
    if v_size <= 0 or v_size > 26214400 then
      raise exception 'file_too_large' using errcode = '22023';
    end if;
    v_mime := left(btrim(coalesce(new.meta->>'mime', '')), 150);
    new.meta := jsonb_build_object('name', v_name, 'size', floor(v_size)::bigint, 'mime', v_mime);
    new.text := v_name;
    return new;
  end if;

  -- Any other type carries no meta.
  new.meta := null;
  return new;
end;
$fn$;
revoke all on function public.guard_message_meta() from public, anon, authenticated;

drop trigger if exists tr_guard_message_meta on public.messages;
create trigger tr_guard_message_meta
  before insert on public.messages
  for each row execute function public.guard_message_meta();

-- ── 4. documents up to 25 MB in chat-media ─────────────────────────────
update storage.buckets
   set file_size_limit = 26214400
 where id = 'chat-media'
   and coalesce(file_size_limit, 0) < 26214400;

-- ── 5. chat_polls ───────────────────────────────────────────────────────
create table if not exists public.chat_polls (
  message_id   uuid primary key references public.messages (id) on delete cascade,
  chat_id      uuid not null references public.chats (id) on delete cascade,
  multi        boolean not null,
  option_count smallint not null check (option_count between 2 and 12),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists idx_chat_polls_chat on public.chat_polls (chat_id);

alter table public.chat_polls enable row level security;
revoke all on public.chat_polls from anon, authenticated;
grant select on public.chat_polls to authenticated;

drop policy if exists "chat polls members read" on public.chat_polls;
create policy "chat polls members read" on public.chat_polls
  for select to authenticated
  using (public.is_chat_member(chat_id));

-- The poll row comes with its message, from the (already validated) meta.
create or replace function public.create_chat_poll_row()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
begin
  insert into public.chat_polls (message_id, chat_id, multi, option_count)
  values (new.id, new.chat_id, coalesce((new.meta->>'multi')::boolean, false),
          jsonb_array_length(new.meta->'options'))
  on conflict (message_id) do nothing;
  return new;
end;
$fn$;
revoke all on function public.create_chat_poll_row() from public, anon, authenticated;

drop trigger if exists tr_zz_create_chat_poll on public.messages;
create trigger tr_zz_create_chat_poll
  after insert on public.messages
  for each row when (new.type = 'poll')
  execute function public.create_chat_poll_row();

-- ── 6. chat_poll_votes ──────────────────────────────────────────────────
create table if not exists public.chat_poll_votes (
  message_id uuid not null references public.chat_polls (message_id) on delete cascade,
  chat_id    uuid not null references public.chats (id) on delete cascade,
  user_id    uuid not null,
  option_idx smallint not null check (option_idx between 0 and 11),
  -- Copied from the poll by vote_chat_poll, for the index below.
  multi      boolean not null,
  created_at timestamptz not null default now(),
  constraint chat_poll_votes_pkey primary key (message_id, user_id, option_idx),
  constraint chat_poll_votes_user_id_fkey foreign key (user_id)
    references public.profiles (id) on delete cascade
);
-- Single-choice polls: one option per person, whatever writes the row.
create unique index if not exists uq_chat_poll_votes_single
  on public.chat_poll_votes (message_id, user_id) where not multi;
create index if not exists idx_chat_poll_votes_user on public.chat_poll_votes (user_id);

alter table public.chat_poll_votes enable row level security;
revoke all on public.chat_poll_votes from anon, authenticated;
grant select on public.chat_poll_votes to authenticated;

-- Members of the chat see the votes, except those of people blocked with
-- them (either direction), as their messages are hidden too.
drop policy if exists "chat poll votes members read" on public.chat_poll_votes;
create policy "chat poll votes members read" on public.chat_poll_votes
  for select to authenticated
  using (public.is_chat_member(chat_id)
         and (user_id = auth.uid() or not public.is_blocked_between(user_id, auth.uid())));

-- ── 7. vote_chat_poll ───────────────────────────────────────────────────
-- p_on true chooses the option (in a single-choice poll it replaces your
-- earlier choice), false takes it back. Returns your options afterwards.
create or replace function public.vote_chat_poll(p_message_id uuid, p_option integer, p_on boolean)
returns smallint[]
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_me   uuid := auth.uid();
  v_poll public.chat_polls%rowtype;
  v_mine smallint[];
begin
  if v_me is null then
    raise exception 'not_signed_in' using errcode = '42501';
  end if;

  -- Locks the poll: two taps racing cannot leave two choices in a
  -- single-choice poll. No row = the poll message was deleted.
  select * into v_poll from public.chat_polls where message_id = p_message_id for update;
  if not found or not public.is_chat_member(v_poll.chat_id) then
    raise exception 'poll_not_found' using errcode = 'P0002';
  end if;

  -- Blocks and who-can-message, as for sending a message (1:1 chats).
  if not public.may_message_in_chat(v_poll.chat_id, v_me) then
    raise exception 'not allowed to vote in this chat' using errcode = '42501';
  end if;

  if p_option is null or p_option < 0 or p_option >= v_poll.option_count then
    raise exception 'poll_bad_option' using errcode = '22023';
  end if;

  perform public.edge_rate_take(v_me, 'poll_vote', 300, 2000);

  if coalesce(p_on, false) then
    if not v_poll.multi then
      delete from public.chat_poll_votes
       where message_id = p_message_id and user_id = v_me and option_idx <> p_option;
    end if;
    insert into public.chat_poll_votes (message_id, chat_id, user_id, option_idx, multi)
    values (p_message_id, v_poll.chat_id, v_me, p_option, v_poll.multi)
    on conflict (message_id, user_id, option_idx) do nothing;
  else
    delete from public.chat_poll_votes
     where message_id = p_message_id and user_id = v_me and option_idx = p_option;
  end if;

  -- The realtime signal for everyone with the chat open.
  update public.chat_polls set updated_at = clock_timestamp() where message_id = p_message_id;

  select coalesce(array_agg(option_idx order by option_idx), '{}') into v_mine
    from public.chat_poll_votes
   where message_id = p_message_id and user_id = v_me;
  return v_mine;
end;
$fn$;
revoke all on function public.vote_chat_poll(uuid, integer, boolean) from public, anon;
grant execute on function public.vote_chat_poll(uuid, integer, boolean) to authenticated;

-- ── 8. realtime ─────────────────────────────────────────────────────────
-- UPDATE events on chat_polls are filtered by chat_id and by the read
-- policy above, so only members get them.
do $$
begin
  if not exists (select 1 from pg_publication_tables
                  where pubname = 'supabase_realtime' and schemaname = 'public'
                    and tablename = 'chat_polls') then
    alter publication supabase_realtime add table public.chat_polls;
  end if;
end $$;

-- ── 9. what a poll, contact or document says in a notification ─────────
-- 0146's notify_on_message, plus the three new lines.
create or replace function public.notify_on_message()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  -- Written by record_call_in_chat (0045), not by a person. The call has its
  -- own incoming-call notification below and its own row in the chat.
  if new.type = 'call' then
    return new;
  end if;

  insert into public.notifications (user_id, actor_id, type, payload)
  select cm.user_id, new.from_user_id, 'message',
    jsonb_build_object(
      'chat_id', new.chat_id,
      'message_id', new.id,
      'kind', coalesce(new.type, 'text'),
      -- Only a text message has a body worth previewing. A voice note's text
      -- column is empty and an image's is a caption at best; send-push names
      -- the kind instead of showing a blank line. 0144: a GIF's text is its
      -- Tenor description, not something the sender wrote, so it reads
      -- '[GIF]' (shown as is by a send-push without the 'gif' label).
      -- 0146: a shared video's text is its link; it reads '[Video]'.
      -- 0178: a poll reads '📊 <question>', a contact '👤 <name>' (send-push
      -- has no label for either kind, so it shows this text as it is) and a
      -- document '📎 <file name>' (send-push shows its own '📎 File').
      'text', case when coalesce(new.type, 'text') = 'text'
                   then left(coalesce(new.text, ''), 60)
                   when new.type = 'gif' then '[GIF]'
                   when new.type = 'video_share' then '[Video]'
                   when new.type = 'poll' then '📊 ' || left(coalesce(new.text, ''), 60)
                   when new.type = 'contact' then '👤 ' || left(coalesce(new.text, ''), 60)
                   when new.type = 'file' then '📎 ' || left(coalesce(new.text, ''), 60)
                   else '' end)
  from public.chat_members cm
  where cm.chat_id = new.chat_id
    and cm.user_id <> new.from_user_id
    -- 0116: a block in either direction means no notification and no push.
    and not exists (select 1 from public.blocks b
                     where (b.blocker_id = cm.user_id and b.blocked_id = new.from_user_id)
                        or (b.blocker_id = new.from_user_id and b.blocked_id = cm.user_id));
  return new;
end; $$;

commit;


-- ============================================================
-- VERIFY - every row should read OK
-- ============================================================
select 'messages.meta exists' as check,
       case when exists (select 1 from information_schema.columns
                          where table_schema = 'public' and table_name = 'messages' and column_name = 'meta')
            then 'OK' else 'MISSING' end as result
union all
select 'messages accept poll and contact (and still story_reply)',
       case when pg_get_constraintdef((select oid from pg_constraint
                                        where conrelid = 'public.messages'::regclass
                                          and conname = 'messages_type_check')) like '%''poll''%'
             and pg_get_constraintdef((select oid from pg_constraint
                                        where conrelid = 'public.messages'::regclass
                                          and conname = 'messages_type_check')) like '%contact%'
             and pg_get_constraintdef((select oid from pg_constraint
                                        where conrelid = 'public.messages'::regclass
                                          and conname = 'messages_type_check')) like '%story_reply%'
            then 'OK' else 'NOT UPDATED' end
union all
select 'meta validated on insert',
       case when exists (select 1 from pg_trigger where tgname = 'tr_guard_message_meta'
                          and tgrelid = 'public.messages'::regclass) then 'OK' else 'MISSING' end
union all
select 'poll rows created with poll messages',
       case when exists (select 1 from pg_trigger where tgname = 'tr_zz_create_chat_poll'
                          and tgrelid = 'public.messages'::regclass) then 'OK' else 'MISSING' end
union all
select 'chat_polls and chat_poll_votes have RLS on',
       case when (select bool_and(relrowsecurity) from pg_class
                   where oid in ('public.chat_polls'::regclass, 'public.chat_poll_votes'::regclass))
            then 'OK' else 'RLS OFF' end
union all
select 'votes not writable by the app (only vote_chat_poll)',
       case when not has_table_privilege('authenticated', 'public.chat_poll_votes', 'INSERT')
             and not has_table_privilege('authenticated', 'public.chat_poll_votes', 'DELETE')
             and not has_table_privilege('authenticated', 'public.chat_poll_votes', 'UPDATE')
            then 'OK' else 'WRITABLE' end
union all
select 'single-choice backstop index',
       case when exists (select 1 from pg_indexes where indexname = 'uq_chat_poll_votes_single')
            then 'OK' else 'MISSING' end
union all
select 'vote_chat_poll callable by signed-in users only',
       case when has_function_privilege('authenticated', 'public.vote_chat_poll(uuid,integer,boolean)', 'EXECUTE')
             and not has_function_privilege('anon', 'public.vote_chat_poll(uuid,integer,boolean)', 'EXECUTE')
            then 'OK' else 'WRONG' end
union all
select 'chat_polls in realtime',
       case when exists (select 1 from pg_publication_tables
                          where pubname = 'supabase_realtime' and tablename = 'chat_polls')
            then 'OK' else 'MISSING' end
union all
select 'chat-media takes 25 MB documents',
       case when (select file_size_limit from storage.buckets where id = 'chat-media') >= 26214400
            then 'OK' else 'STILL 20 MB' end
union all
select 'notifications say 📊 / 👤 / 📎 (and still [Video], still skip blocks)',
       case when pg_get_functiondef('public.notify_on_message()'::regprocedure) like '%📊%'
             and pg_get_functiondef('public.notify_on_message()'::regprocedure) like '%👤%'
             and pg_get_functiondef('public.notify_on_message()'::regprocedure) like '%[Video]%'
             and pg_get_functiondef('public.notify_on_message()'::regprocedure) like '%0116%'
            then 'OK' else 'NOT UPDATED' end
order by 1;
