// =============================================================
// walkie-ping — "someone started talking" in a chat's walkie-talkie
// (client request, 3 Dec 2026: hear a friend even with FLYP closed).
//
// Called by the TALKER's app (mobile/src/api/walkie.ts pingWalkieListeners)
// when they start transmitting, with their own session (Authorization), as
// { chat_id, present?: [user ids already listening, skipped] }. It
// wakes the chat's other members who switched on "Listen in the background"
// (walkie_listeners, 0179) so their phones join the chat's Agora channel as
// listeners:
//   Android  a high-priority FCM DATA message { kind: 'walkie_talking', ... }
//            (no notification block, ttl 20 s so a late one is dropped). The
//            app's headless push task starts a media-playback foreground
//            service and joins as audience (features/chat/walkie/
//            backgroundListen.ts). Only tokens whose app build understands
//            it (caps 'walkie_bg') get one.
//   iPhone   an APNs Push to Talk push (apns-push-type pushtotalk, topic
//            <bundle>.voip-ptt, priority 10, expiration 0) to the device's
//            push_tokens row of kind 'ptt'. The app's PTChannelManager
//            receives it (mobile/modules/flyp-ptt).
//
// Nothing is recorded or stored: no audio ever passes through here, and the
// only write is walkie_ping_state, one overwritten timestamp per (chat,
// talker) that is the rate limit.
//
// Checks, in order:
//   signed in                    401
//   walkie_allowed (0106) AS the talker: member, not an unanswered request,
//   no block in a 1:1 chat       403
//   edge_rate_take (0120)        'walkie_ping', 360 an hour / 3000 a day per
//                                account (429). If it cannot be checked the
//                                ping still goes: the 20 s limit below holds.
//   walkie_ping_take (0179)      at most one ping per talker per chat every
//                                20 s; returns opted-in members other than
//                                the talker, still members, no block either
//                                way, with their tokens.
// Before 0179 is applied it answers { ok: true, skipped: 'not_ready' }.
//
// Secrets: the FCM / APNs ones send-push uses (see ../_shared/push.ts).
// =============================================================
import { createClient } from 'npm:@supabase/supabase-js@2';

import { APNS_TOPIC, apnsReady, fcmReady, sendApns, sendFcm, type Result } from '../_shared/push.ts';
import { WALKIE_STRINGS, walkieLang } from '../_shared/walkieStrings.ts';

const env = (k: string) => (Deno.env.get(k) ?? '').trim();
const SUPABASE_URL = env('SUPABASE_URL');
const ANON_KEY = env('SUPABASE_ANON_KEY');
const SERVICE_KEY = env('SUPABASE_SERVICE_ROLE_KEY');

// A ping older than this is useless: the talker has finished (one press is
// at most 60 s, and most are a few seconds).
const FCM_TTL = '20s';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Token = { token: string; platform: string; kind: string; lang: string | null; caps: string[] | null };
type Target = { user_id: string; platform: string; channel_uuid: string | null; tokens: Token[] };
type Take = { limited: boolean; targets?: Target[] };

const fill = (s: string, a: string) => s.replace('{a}', a);
const short = (s: unknown, n = 60) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  if (!SUPABASE_URL || !ANON_KEY || !SERVICE_KEY) return json({ error: 'not_configured' }, 500);

  // ---- who is talking ----
  const authHeader = req.headers.get('Authorization') ?? '';
  if (!authHeader.startsWith('Bearer ')) return json({ error: 'not signed in' }, 401);
  const asUser = createClient(SUPABASE_URL, ANON_KEY, { global: { headers: { Authorization: authHeader } } });
  const { data: userData, error: userErr } = await asUser.auth.getUser();
  if (userErr || !userData?.user) return json({ error: 'not signed in' }, 401);
  const talker = userData.user.id;

  let body: { chat_id?: string; present?: unknown } = {};
  try {
    body = await req.json();
  } catch {
    return json({ error: 'invalid body' }, 400);
  }
  const chatId = String(body.chat_id ?? '').trim();
  if (!UUID_RE.test(chatId)) return json({ error: 'bad chat' }, 400);

  // ---- may they talk in this chat (0106, as the user) ----
  const { data: allowed, error: allowErr } = await asUser.rpc('walkie_allowed', { p_chat_id: chatId });
  if (allowErr) return json({ error: 'could not check the chat' }, 500);
  if (allowed !== true) return json({ error: 'you are not a member of this chat' }, 403);

  const db = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });

  // ---- per-account limit (0120) ----
  {
    const { error: rateErr } = await db.rpc('edge_rate_take', {
      p_user_id: talker, p_bucket: 'walkie_ping', p_per_hour: 360, p_per_day: 3000,
    });
    if (rateErr) {
      if (rateErr.code === '23514') return json({ error: 'too many pings' }, 429);
      console.warn('[walkie-ping] rate limit unavailable:', rateErr.code, rateErr.message);
    }
  }

  // ---- 20 s per chat, and who to wake (0179) ----
  const { data: take, error: takeErr } = await db.rpc('walkie_ping_take', { p_chat_id: chatId, p_talker: talker });
  if (takeErr) {
    if (takeErr.code === 'PGRST202' || takeErr.code === '42883') return json({ ok: true, skipped: 'not_ready' });
    console.error('[walkie-ping] take:', takeErr.code, takeErr.message);
    return json({ error: 'could not read the listeners' }, 500);
  }
  const t = take as Take | null;
  if (!t || t.limited) return json({ ok: true, skipped: 'rate_limited' });
  // People the talker's app sees in the walkie presence with walkie on are
  // already listening: no need to wake them.
  const present = new Set(
    (Array.isArray(body.present) ? body.present : []).slice(0, 200).map(String).filter((x) => UUID_RE.test(x)),
  );
  const targets = (t.targets ?? []).filter((x) => x && x.user_id && x.user_id !== talker && !present.has(x.user_id));
  if (!targets.length) return json({ ok: true, sent: 0 });

  // ---- what the notification says ----
  const [{ data: prof }, { data: chat }] = await Promise.all([
    db.from('profiles').select('name,handle').eq('id', talker).maybeSingle(),
    db.from('chats').select('type,name').eq('id', chatId).maybeSingle(),
  ]);
  const talkerName = short((prof && (prof.name || (prof.handle && '@' + prof.handle))) || '');
  const group = !!chat && chat.type !== 'dm' && !!chat.name;
  const chatName = group ? short(chat!.name, 40) : '';
  const sentAt = String(Date.now());

  const send = async (target: Target, tk: Token): Promise<Result> => {
    if (tk.platform === 'android' && tk.kind !== 'ptt') {
      if (!Array.isArray(tk.caps) || !tk.caps.includes('walkie_bg')) return 'skip';
      if (!fcmReady()) return 'fcm not configured';
      const S = WALKIE_STRINGS[walkieLang(tk.lang)];
      const who = talkerName || S.someone;
      // Never the keys title / message / body / sound / tag / icon / color /
      // vibrate / sticky: expo-notifications would draw them itself.
      const data: Record<string, string> = {
        kind: 'walkie_talking',
        chat_id: chatId,
        from_id: talker,
        from_name: talkerName,
        chat_title: chatName,
        sent_at: sentAt,
        walkie_title: fill(S.talking, group ? `${who} @ ${chatName}` : who),
        walkie_text: S.tapToOpen,
        walkie_stop: S.stop,
      };
      return await sendFcm(tk.token, { data, android: { priority: 'high', ttl: FCM_TTL } });
    }
    if (tk.platform === 'ios' && tk.kind === 'ptt') {
      if (!apnsReady()) return 'apns not configured';
      return await sendApns(
        tk.token,
        {
          activeSpeaker: talkerName || WALKIE_STRINGS[walkieLang(tk.lang)].someone,
          chat_id: chatId,
          from_id: talker,
          chat_title: chatName,
          channel_uuid: target.channel_uuid ?? '',
          sent_at: sentAt,
        },
        { pushType: 'pushtotalk', topic: APNS_TOPIC + '.voip-ptt', priority: '10', expireNow: true },
      );
    }
    return 'skip';
  };

  let sent = 0, removed = 0;
  const errors: string[] = [];
  await Promise.all(targets.flatMap((target) => (target.tokens ?? []).map(async (tk) => {
    let r: Result;
    try { r = await send(target, tk); } catch (e) { r = String((e as Error)?.message || e); }
    if (r === true) sent++;
    else if (r === 'dead') {
      removed++;
      await db.from('push_tokens').delete().eq('user_id', target.user_id).eq('token', tk.token);
    } else if (r !== 'skip') errors.push(tk.platform + '/' + tk.kind + ': ' + r);
  })));
  if (errors.length) console.warn('[walkie-ping]', chatId, errors.join(' | '));
  return json({ ok: true, sent, removed });
});
