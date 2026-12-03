import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';

import { supabase, uid } from '@/api/client';
import type { Uuid } from '@/api/types';

// Background walkie-talkie on iPhone: the JS half of modules/flyp-ptt
// (Apple's Push to Talk framework, iOS 16+). See that module's Swift file
// for the whole flow; in short:
//   - "Listen in the background" on for a chat -> enableBackgroundWalkie()
//     joins the chat's Push to Talk channel and stores this phone's PTT
//     token (push_tokens kind 'ptt') and the channel (walkie_listeners);
//   - a friend talks -> the server sends an APNs 'pushtotalk' push to that
//     token -> iOS shows the speaker in its PTT UI, wakes FLYP and activates
//     the audio session -> usePttListener.ts plays the chat's Agora channel.
//
// ONE channel per phone (an iOS rule): turning it on for a second chat moves
// it there, and the first chat's iPhone listener row is removed.
//
// No-op on Android and on builds without the native module or without the
// entitlement (FLYP_IOS_PTT=1 at build time): pttSupported() is false.

export type PttLeaveReason = 'user' | 'app' | 'system';

export type PttEvents = {
  /** A new channel token; previousToken is the one it replaces. */
  pushToken: { token: string; previousToken: string | null; channelUUID: string | null };
  joined: { channelUUID: string; chatId: Uuid | null; reason: 'requested' | 'restored' };
  /** reason 'user': the person left in the system PTT UI. */
  left: {
    channelUUID: string;
    chatId: Uuid | null;
    ownerId: Uuid | null;
    token: string | null;
    replaced: boolean;
    reason: PttLeaveReason;
  };
  /** A PTT push arrived (iOS already shows the speaker). */
  incomingPush: {
    channelUUID: string;
    chatId: Uuid | null;
    channelChatId?: Uuid | null;
    activeSpeaker?: string;
    leave?: boolean;
    /** Server time of the push (payload sent_at, ms), when it sends one. */
    sentAt?: number | null;
    receivedAt?: number;
  };
  /** The system activated the audio session: start Agora playback now. */
  audioActivated: { channelUUID: string | null; chatId: Uuid | null; transmitting: boolean };
  /** The system deactivated it: leave Agora. */
  audioDeactivated: { channelUUID: string | null };
  /** Talk pressed in the system UI (iOS 16 only); the native side already stopped it. */
  transmissionRequested: { channelUUID: string };
  transmissionEnded: { channelUUID: string };
  error: { op: 'join' | 'leave'; channelUUID: string; message: string };
};
export type PttEventName = keyof PttEvents;
export type PttPendingEvent = { [K in PttEventName]: PttEvents[K] & { event: K } }[PttEventName];

export type PttState = {
  supported: boolean;
  /** The channel manager exists (false until it is created, or if it failed). */
  ready: boolean;
  error: string | null;
  activeChannel: string | null;
  chatId: Uuid | null;
  chatName: string | null;
  /** The FLYP account that joined the channel. */
  ownerId: Uuid | null;
  pushToken: string | null;
  audioActive: boolean;
  transmitting: boolean;
  activeSpeaker: string | null;
  lastChatId: Uuid | null;
};

type Sub = { remove: () => void };
type FlypPttModule = {
  isSupported(): boolean;
  getState(): Partial<PttState>;
  takePending(): PttPendingEvent[];
  joinChannel(channelUUID: string, name: string, imageURL: string | null, chatId: string | null, ownerId: string | null): Promise<boolean>;
  leaveChannel(channelUUID: string): Promise<boolean>;
  setActiveSpeaker(name: string | null): void;
  setTransmitting(on: boolean): void;
  addListener<K extends PttEventName>(name: K, cb: (e: PttEvents[K]) => void): Sub;
};

let mod: FlypPttModule | null | undefined;
function native(): FlypPttModule | null {
  if (mod === undefined) {
    try {
      mod = Platform.OS === 'ios' ? requireOptionalNativeModule<FlypPttModule>('FlypPtt') : null;
    } catch {
      mod = null;
    }
  }
  return mod;
}

/** iPhone, a build with the module and the Push to Talk entitlement. */
export function pttSupported(): boolean {
  try {
    return !!native()?.isSupported();
  } catch {
    return false;
  }
}

export function getPttState(): PttState | null {
  const m = native();
  if (!m || !pttSupported()) return null;
  try {
    const s = m.getState();
    return {
      supported: !!s.supported,
      ready: !!s.ready,
      error: s.error ?? null,
      activeChannel: s.activeChannel ?? null,
      chatId: s.chatId ?? null,
      chatName: s.chatName ?? null,
      ownerId: s.ownerId ?? null,
      pushToken: s.pushToken ?? null,
      audioActive: !!s.audioActive,
      transmitting: !!s.transmitting,
      activeSpeaker: s.activeSpeaker ?? null,
      lastChatId: s.lastChatId ?? null,
    };
  } catch {
    return null;
  }
}

/** The chat whose channel this phone has joined, if any. */
export function getActivePttChat(): Uuid | null {
  const s = getPttState();
  return s?.activeChannel ? s.chatId : null;
}

export function addPttListener<K extends PttEventName>(name: K, cb: (e: PttEvents[K]) => void): () => void {
  const m = native();
  if (!m || !pttSupported()) return () => {};
  try {
    const sub = m.addListener(name, cb);
    return () => sub.remove();
  } catch {
    return () => {};
  }
}

/** Events that happened before JS listened (a push that launched the app). */
export function takePendingPttEvents(): PttPendingEvent[] {
  try {
    return native()?.takePending() ?? [];
  } catch {
    return [];
  }
}

/** The person talking now, or null when the talk is over (iOS then deactivates the audio session). */
export function setPttActiveSpeaker(name: string | null) {
  try {
    native()?.setActiveSpeaker(name);
  } catch {}
}

// ---------- Channel UUID ----------

// A fixed, deterministic UUID per chat: RFC 4122 version 5 (SHA-1) of the
// name 'walkie:<chat id, lower case>' in this namespace. The server can make
// the same one without asking the app, e.g. in Postgres (uuid-ossp):
//   extensions.uuid_generate_v5('3c0e1f7a-5b2d-4e8c-9a61-7d4f2b8e0c15', 'walkie:' || chat_id::text)
// Never change the namespace: joined channels and stored rows use it.
export const PTT_NAMESPACE = '3c0e1f7a-5b2d-4e8c-9a61-7d4f2b8e0c15';

function utf8(s: string): number[] {
  const out: number[] = [];
  for (const ch of s) {
    const c = ch.codePointAt(0) ?? 0;
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return out;
}

function sha1(bytes: number[]): number[] {
  const msg = bytes.slice();
  const bitLen = bytes.length * 8;
  msg.push(0x80);
  while (msg.length % 64 !== 56) msg.push(0);
  // Length as a 64-bit big-endian number (names here are far below 2^32 bits).
  msg.push(0, 0, 0, 0, (bitLen >>> 24) & 255, (bitLen >>> 16) & 255, (bitLen >>> 8) & 255, bitLen & 255);
  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;
  const w = new Array<number>(80);
  const rotl = (x: number, n: number) => (x << n) | (x >>> (32 - n));
  for (let i = 0; i < msg.length; i += 64) {
    for (let t = 0; t < 16; t++) {
      w[t] = (msg[i + 4 * t] << 24) | (msg[i + 4 * t + 1] << 16) | (msg[i + 4 * t + 2] << 8) | msg[i + 4 * t + 3];
    }
    for (let t = 16; t < 80; t++) w[t] = rotl(w[t - 3] ^ w[t - 8] ^ w[t - 14] ^ w[t - 16], 1);
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    for (let t = 0; t < 80; t++) {
      let f: number;
      let k: number;
      if (t < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (t < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (t < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }
      const tmp = (rotl(a, 5) + f + e + k + w[t]) | 0;
      e = d;
      d = c;
      c = rotl(b, 30);
      b = a;
      a = tmp;
    }
    h0 = (h0 + a) | 0;
    h1 = (h1 + b) | 0;
    h2 = (h2 + c) | 0;
    h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0;
  }
  const out: number[] = [];
  for (const h of [h0, h1, h2, h3, h4]) out.push((h >>> 24) & 255, (h >>> 16) & 255, (h >>> 8) & 255, h & 255);
  return out;
}

export function uuidV5(name: string, namespace: string): string {
  const ns = namespace.replace(/-/g, '');
  const nsBytes: number[] = [];
  for (let i = 0; i < 32; i += 2) nsBytes.push(parseInt(ns.slice(i, i + 2), 16));
  const h = sha1([...nsBytes, ...utf8(name)]).slice(0, 16);
  h[6] = (h[6] & 0x0f) | 0x50;
  h[8] = (h[8] & 0x3f) | 0x80;
  const hex = h.map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** The chat's Push to Talk channel UUID (stable, see PTT_NAMESPACE). */
export function pttChannelUuid(chatId: Uuid): string {
  return uuidV5(`walkie:${chatId.toLowerCase()}`, PTT_NAMESPACE);
}

// ---------- Server rows ----------
// Each write is one small function so a column or constraint name that
// differs from migration 0179 is a one-line fix.

/** This phone's PTT channel token: push_tokens { user_id, token, platform 'ios', kind 'ptt' }. */
export async function savePttPushToken(token: string): Promise<void> {
  const me = await uid();
  if (!me || !token) return;
  const { error } = await supabase
    .from('push_tokens')
    .upsert(
      { user_id: me, token, platform: 'ios', kind: 'ptt', updated_at: new Date().toISOString() },
      { onConflict: 'user_id,token' },
    );
  if (error) throw error;
}

export async function removePttPushToken(token: string | null | undefined): Promise<void> {
  const me = await uid();
  if (!me || !token) return;
  await supabase.from('push_tokens').delete().eq('user_id', me).eq('token', token).eq('kind', 'ptt');
}

/** walkie_listeners { chat_id, user_id, platform 'ios', channel_uuid }: updates the row, or adds it. */
export async function saveWalkieListenerChannel(chatId: Uuid, channelUuid: string): Promise<void> {
  const me = await uid();
  if (!me) return;
  const upd = await supabase
    .from('walkie_listeners')
    .update({ channel_uuid: channelUuid })
    .eq('chat_id', chatId)
    .eq('user_id', me)
    .eq('platform', 'ios')
    .select('chat_id');
  if (upd.error) throw upd.error;
  if (upd.data && upd.data.length > 0) return;
  const ins = await supabase
    .from('walkie_listeners')
    .insert({ chat_id: chatId, user_id: me, platform: 'ios', channel_uuid: channelUuid });
  if (ins.error) throw ins.error;
}

export async function removeWalkieListener(chatId: Uuid): Promise<void> {
  const me = await uid();
  if (!me) return;
  await supabase.from('walkie_listeners').delete().eq('chat_id', chatId).eq('user_id', me).eq('platform', 'ios');
}

// ---------- Turning it on and off ----------

export type EnableBackgroundWalkieResult =
  | {
      ok: true;
      channelUuid: string;
      /** The chat that had background listening before (it is off there now). */
      replacedChatId: Uuid | null;
    }
  | { ok: false; reason: 'unsupported' | 'join_failed' | 'save_failed'; message?: string };

const TOKEN_WAIT_MS = 6_000;

function waitForToken(): { promise: Promise<string | null>; cancel: () => void } {
  let done: (t: string | null) => void = () => {};
  const promise = new Promise<string | null>((resolve) => {
    done = resolve;
  });
  const stop = addPttListener('pushToken', (e) => done(e.token || null));
  const timer = setTimeout(() => done(getPttState()?.pushToken ?? null), TOKEN_WAIT_MS);
  return {
    promise: promise.finally(() => {
      clearTimeout(timer);
      stop();
    }),
    cancel: () => done(null),
  };
}

/**
 * Turns on "Listen in the background" for a chat on this iPhone. Call it
 * with the app in front (iOS joins a channel only then), after the toggle
 * was switched on. Joins the chat's channel (leaving another chat's), then
 * stores the channel on walkie_listeners and the PTT token on push_tokens.
 * When it fails, nothing is stored and the toggle should go back to off.
 */
export async function enableBackgroundWalkie(
  chatId: Uuid,
  chatName: string,
  imageUrl?: string | null,
): Promise<EnableBackgroundWalkieResult> {
  const m = native();
  if (!m || !pttSupported()) return { ok: false, reason: 'unsupported' };
  const me = await uid();
  if (!me) return { ok: false, reason: 'save_failed', message: 'not_signed_in' };
  const channelUuid = pttChannelUuid(chatId);
  const before = getPttState();
  const replacedChatId = before?.activeChannel && before.activeChannel !== channelUuid ? before.chatId : null;
  const oldToken = before?.activeChannel && before.activeChannel !== channelUuid ? before.pushToken : null;
  const alreadyJoined = before?.activeChannel === channelUuid;

  const tokenWait = alreadyJoined ? null : waitForToken();
  try {
    await m.joinChannel(channelUuid, chatName || 'FLYP', imageUrl ?? null, chatId, me);
  } catch (e) {
    tokenWait?.cancel();
    return { ok: false, reason: 'join_failed', message: (e as Error)?.message };
  }
  try {
    if (replacedChatId) {
      await removeWalkieListener(replacedChatId).catch(() => {});
      await removePttPushToken(oldToken).catch(() => {});
    }
    await saveWalkieListenerChannel(chatId, channelUuid);
    const token = tokenWait ? await tokenWait.promise : (getPttState()?.pushToken ?? null);
    if (token) await savePttPushToken(token);
  } catch (e) {
    return { ok: false, reason: 'save_failed', message: (e as Error)?.message };
  }
  return { ok: true, channelUuid, replacedChatId };
}

/** Turns it off for a chat: leaves the channel (if it is this chat's) and deletes the rows. */
export async function disableBackgroundWalkie(chatId: Uuid): Promise<void> {
  const channelUuid = pttChannelUuid(chatId);
  const s = getPttState();
  const m = native();
  if (m && s?.activeChannel === channelUuid) {
    const token = s.pushToken;
    try {
      await m.leaveChannel(channelUuid);
    } catch {}
    await removePttPushToken(token).catch(() => {});
  }
  await removeWalkieListener(chatId).catch(() => {});
}

/** Leaves whatever channel is joined (sign-out, another account). Rows are left to the caller. */
export async function leaveAnyPttChannel(): Promise<void> {
  const s = getPttState();
  const m = native();
  if (!m || !s?.activeChannel) return;
  try {
    await m.leaveChannel(s.activeChannel);
  } catch {}
}
