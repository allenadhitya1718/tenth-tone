// Live walkie-talkie voice in a chat (client note 26).
//
// Replaces the deprecated openWalkieChannel() in live.ts, which pushed WebM
// recorder chunks over realtime and could only ever play the first one. The
// audio now goes through Agora; Supabase realtime only carries who is there
// and who is talking.
//
//   audio   : one Agora channel per chat, 'walkie_<chatId>'. The agora-token
//             Edge Function signs it only for members of the chat (migration
//             0106, walkie_allowed); anyone else gets 403 'agora_forbidden'.
//             Members join as AUDIENCE (microphone closed) while the thread is
//             open with walkie on, and become broadcaster only while holding.
//             The token is always asked for as 'host', so that switch needs
//             no second round trip: a publisher token is also good for an
//             audience client.
//   signal  : realtime topic 'walkie:<chatId>', the topic the web app already
//             listens on. Presence says who has walkie on; the broadcast
//             event 'talking' ({ from, isTalking, name, t }) is the one
//             web/js/views.js turns into its "X is talking" banner, so a web
//             user sees the banner even though it cannot play Agora audio.
//
// Agora session guard: createAgoraRtcEngine() returns ONE native engine for
// the whole app, shared by live rooms (features/live/useAgoraAudio.ts), 1:1
// calls and walkie. Walkie is the least important of the three, so:
//   - walkie refuses to start while a live room or call holds the engine;
//   - a live room or call that claims the engine first stops walkie
//     synchronously (it leaves and releases before the caller initializes).
// Live rooms and calls should call claimAgora('live' | 'call') before
// createAgoraRtcEngine() and the returned release() in their cleanup.
import type { RealtimeChannel } from '@supabase/supabase-js';
import { Platform } from 'react-native';

import { fetchAgoraToken, type AgoraToken } from './agora';
import { ApiError, supabase, uid } from './client';
import type { Uuid } from './types';

// ---------- Agora session guard ----------

export type AgoraOwner = 'live' | 'call' | 'walkie';

let others = 0; // live rooms and calls holding the engine
let walkieHolder: { stop: () => void } | null = null;

/**
 * Claims the shared Agora engine. Returns a release function (safe to call
 * twice), or null when walkie asks while a live room or call holds it.
 * A 'live' or 'call' claim always succeeds and first stops a running walkie
 * through the `onPreempt` it registered.
 */
export function claimAgora(owner: AgoraOwner, onPreempt?: () => void): (() => void) | null {
  if (owner === 'walkie') {
    if (others > 0) return null;
    const entry = { stop: onPreempt ?? (() => {}) };
    walkieHolder = entry;
    return () => {
      if (walkieHolder === entry) walkieHolder = null;
    };
  }
  const w = walkieHolder;
  walkieHolder = null;
  if (w) {
    try {
      w.stop();
    } catch {}
  }
  others++;
  let done = false;
  return () => {
    if (done) return;
    done = true;
    others = Math.max(0, others - 1);
  };
}

/** True while a live room or call holds the Agora engine. */
export function agoraBusy() {
  return others > 0;
}

// ---------- Audio channel ----------

export const walkieChannelName = (chatId: Uuid) => `walkie_${chatId}`;

/** A publisher token for the chat's walkie channel; members only (403 otherwise). */
export function fetchWalkieToken(chatId: Uuid, agoraUid: number): Promise<AgoraToken> {
  return fetchAgoraToken(walkieChannelName(chatId), agoraUid, 'host');
}

// ---------- Presence and "is talking" ----------

export type WalkiePresence = { user_id: Uuid; on: boolean; talking: boolean };
export type WalkieTalking = { from: Uuid | null; isTalking: boolean; name?: string | null; t: number };

export type WalkieSignal = {
  /** Updates this device's presence and, when talking changes, broadcasts it. */
  update: (state: { on: boolean; talking: boolean }) => void;
  close: () => void;
};

export function openWalkieSignal(
  chatId: Uuid,
  me: Uuid,
  myName: string | null,
  handlers: {
    onPresence: (people: WalkiePresence[]) => void;
    onTalking: (p: WalkieTalking) => void;
  },
): WalkieSignal {
  const channel: RealtimeChannel = supabase.channel(`walkie:${chatId}`, {
    config: { broadcast: { ack: false, self: false }, presence: { key: me } },
  });
  let state = { on: false, talking: false };
  let subscribed = false;
  let closed = false;

  const track = () => {
    if (!subscribed || closed) return;
    void channel.track({ user_id: me, on: state.on, talking: state.talking }).catch(() => {});
  };

  channel
    .on('presence', { event: 'sync' }, () => {
      if (closed) return;
      const raw = channel.presenceState<WalkiePresence>();
      const people = new Map<string, WalkiePresence>();
      for (const metas of Object.values(raw)) {
        for (const m of metas) {
          if (!m?.user_id || m.user_id === me) continue;
          const prev = people.get(m.user_id);
          // One person on two devices: on/talking if either is.
          people.set(m.user_id, {
            user_id: m.user_id,
            on: !!m.on || !!prev?.on,
            talking: !!m.talking || !!prev?.talking,
          });
        }
      }
      handlers.onPresence([...people.values()]);
    })
    .on('broadcast', { event: 'talking' }, (msg) => {
      const p = msg.payload as WalkieTalking | undefined;
      if (closed || !p || !p.from || p.from === me) return;
      handlers.onTalking(p);
    })
    .subscribe((status) => {
      if (status === 'SUBSCRIBED') {
        subscribed = true;
        track();
      }
    });

  return {
    update: (next) => {
      const talkingChanged = next.talking !== state.talking;
      state = next;
      track();
      if (talkingChanged && subscribed && !closed) {
        void channel
          .send({
            type: 'broadcast',
            event: 'talking',
            payload: { from: me, isTalking: next.talking, name: myName, t: Date.now() } satisfies WalkieTalking,
          })
          .catch(() => {});
      }
    },
    close: () => {
      if (closed) return;
      // Tell the others we stopped before going, if we were mid-sentence.
      if (state.talking && subscribed) {
        void channel
          .send({
            type: 'broadcast',
            event: 'talking',
            payload: { from: me, isTalking: false, name: myName, t: Date.now() } satisfies WalkieTalking,
          })
          .catch(() => {});
      }
      closed = true;
      void channel.untrack().catch(() => {});
      void supabase.removeChannel(channel);
    },
  };
}

// ---------- Heard in the background (0179) ----------
//
// "Listen in the background": a member of a chat opts in (walkie_listeners,
// their own row only), and when someone starts talking, the talker's app
// asks the walkie-ping Edge Function to wake them: Android gets a
// high-priority data push and joins as a listener from the headless task
// (features/chat/walkie/backgroundListen.ts); iPhone gets a Push to Talk push
// (modules/flyp-ptt). Nothing is recorded or stored.

// 42P01 / PGRST205: the table is not there (0179 not applied), PGRST202 / 42883 the RPC.
const MISSING = new Set(['42P01', 'PGRST205', 'PGRST202', '42883']);

/**
 * Whether I listen to this chat in the background: true / false, or null
 * when the server does not have the feature yet (0179) or could not say.
 * The toggle is hidden on null.
 */
export async function getWalkieBackground(chatId: Uuid): Promise<boolean | null> {
  const me = await uid();
  if (!me) return null;
  const { data, error } = await supabase
    .from('walkie_listeners')
    .select('chat_id')
    .eq('chat_id', chatId)
    .eq('user_id', me)
    .maybeSingle();
  if (error) {
    if (!MISSING.has(String(error.code))) console.warn('walkie background read:', error.code, error.message);
    return null;
  }
  return !!data;
}

/**
 * Turns background listening for this chat on or off (my own row only).
 * Android. On iPhone the row goes with the Push to Talk channel instead
 * (features/chat/walkie/ptt.ts enableBackgroundWalkie).
 */
export async function setWalkieBackground(chatId: Uuid, on: boolean): Promise<void> {
  const me = await uid();
  if (!me) throw new ApiError('not_signed_in');
  if (on) {
    const platform = Platform.OS === 'ios' ? 'ios' : 'android';
    const { error } = await supabase
      .from('walkie_listeners')
      .upsert({ chat_id: chatId, user_id: me, platform }, { onConflict: 'chat_id,user_id' });
    if (error) throw new ApiError(error.code === '42501' ? 'walkie_forbidden' : 'walkie_unavailable', error.message);
    return;
  }
  const { error } = await supabase.from('walkie_listeners').delete().eq('chat_id', chatId).eq('user_id', me);
  if (error) throw new ApiError('walkie_unavailable', error.message);
}

// The server allows one ping per talker per chat every 20 s; asking more
// often only costs a request.
const PING_EVERY_MS = 20_000;
const lastPing = new Map<string, number>();
// walkie-ping is not deployed (404): stop asking until the app restarts.
let pingMissing = false;

/**
 * "I started talking": wakes the chat's members who listen in the
 * background and are not here now (`present`, the people with walkie on in
 * the realtime presence, are skipped by the server). Fire and forget; a
 * failure only means nobody is woken.
 */
export function pingWalkieListeners(chatId: Uuid, present: Uuid[] = []): void {
  if (pingMissing) return;
  const now = Date.now();
  if (now - (lastPing.get(chatId) ?? 0) < PING_EVERY_MS) return;
  lastPing.set(chatId, now);
  void supabase.functions
    .invoke('walkie-ping', { body: { chat_id: chatId, present: present.slice(0, 200) }, timeout: 10_000 })
    .then(({ error }) => {
      if (!error) return;
      const status = (error as { context?: { status?: number } }).context?.status;
      if (status === 404) pingMissing = true;
      else console.warn('walkie ping:', (error as Error)?.message);
    })
    .catch((e) => console.warn('walkie ping:', (e as Error)?.message));
}
