// Walkie-talkie heard with FLYP closed (client request, 3 Dec 2026: "like a
// real walkie-talkie"), Android half. iPhone uses Apple's Push to Talk
// framework instead (modules/flyp-ptt).
//
// A member opts in per chat ("Listen in the background", walkie_listeners,
// 0179). When someone in that chat starts talking, their app asks the
// walkie-ping Edge Function to wake the others, which sends a high-priority
// FCM DATA message { kind: 'walkie_talking', chat_id, from_id, from_name,
// sent_at, walkie_title, walkie_text, walkie_stop } with a 20 s ttl. The push
// task (features/call/background.ts) hands it here, in the headless runtime
// when the app was swiped away, or in the app's own runtime when it is only
// in the background:
//
//   1. the ongoing notification "Sara is talking on walkie-talkie · Tap to
//      open" as a foreground service of type mediaPlayback ONLY (Android
//      12+ allows starting one from a high-priority push; Android 14+ never
//      allows a microphone one from the background). Started first: the
//      push's exemption window is short.
//   2. the shared Agora engine is claimed like useWalkie does. A call, a live
//      room or a walkie already on (this chat or another) wins: nothing
//      happens.
//   3. the chat's channel 'walkie_<chatId>' is joined as AUDIENCE with a
//      token from agora-token (walkie_allowed decides, as always). Nothing
//      is recorded; the microphone is never opened here. Talking back needs
//      the app.
//   4. the realtime topic 'walkie:<chatId>' is followed: every 'talking'
//      event (and every remote voice above the noise floor) keeps it going.
//      After IDLE_MS of quiet, or the notification's "Stop listening", or
//      the app being opened (useWalkie takes over), everything is torn down.
//
// Never throws: every step is guarded, and failures go to errorReport like
// the rest of the background code. Loaded lazily by background.ts, so the
// Agora module is not part of every push.
import { AppState, type NativeEventSubscription, Platform } from 'react-native';
import {
  AudienceLatencyLevelType,
  AudioProfileType,
  AudioScenarioType,
  ChannelProfileType,
  ClientRoleType,
  ConnectionChangedReasonType,
  ConnectionStateType,
  createAgoraRtcEngine,
  ErrorCodeType,
  type IRtcEngine,
  type IRtcEngineEventHandler,
} from 'react-native-agora';

import { uid } from '@/api/client';
import { claimAgora, fetchWalkieToken, openWalkieSignal, walkieChannelName, type WalkieSignal } from '@/api/walkie';
import { otherAgoraSessionActive } from '@/features/call/agoraGuard';
import { AGORA_APP_ID, agoraUidFor } from '@/features/live/config';
import { startAudioForeground } from '@/lib/audioForeground';
import { reportError } from '@/lib/errorReport';

import { createToneGate, playWalkieTone, prepareWalkieTones } from './walkieTones';

// Quiet this long (nobody talking) and the background listener stops.
const IDLE_MS = 60_000;
// However busy the chat, a background session ends after this.
const MAX_SESSION_MS = 30 * 60_000;
// A ping this old is useless (FCM's 20 s ttl normally drops it first; this
// guards a slow delivery). Only a phone clock running far AHEAD of the
// server could drop a fresh one.
const STALE_PING_MS = 90_000;
// Volume is 0-255; below this is breathing and room noise (useWalkie).
const SPEAKING_VOLUME = 18;
// The app came to the front: give a tap on the notification time to be
// handled (it opens the chat) before the session goes.
const OPEN_HANDOFF_MS = 1_500;
// Opening that chat within this long after the app came up turns walkie on
// there, so the person keeps hearing it.
const RESUME_MS = 60_000;
// A 'talking' event from a client that vanished without saying "stopped"
// (useWalkie TALKING_STALE_MS).
const TALKING_STALE_MS = 65_000;

export type WalkiePing = {
  chatId: string;
  fromId: string;
  fromName: string;
  sentAt: number;
  title: string;
  text: string;
  stop: string;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** A walkie-ping data push, or null for anything else. */
export function parseWalkiePush(d: Record<string, unknown>): WalkiePing | null {
  if (d.kind !== 'walkie_talking') return null;
  const chatId = str(d.chat_id);
  if (!UUID_RE.test(chatId)) return null;
  const fromName = str(d.from_name);
  return {
    chatId,
    fromId: str(d.from_id),
    fromName,
    sentAt: Number(str(d.sent_at)) || Date.now(),
    title: str(d.walkie_title) || (fromName ? `${fromName} is talking on walkie-talkie` : 'Walkie-talkie'),
    text: str(d.walkie_text) || 'Tap to open',
    stop: str(d.walkie_stop) || 'Stop listening',
  };
}

type Session = {
  chatId: string;
  ended: boolean;
  engine: IRtcEngine | null;
  handler: IRtcEngineEventHandler | null;
  joined: boolean;
  signal: WalkieSignal | null;
  releaseClaim: (() => void) | null;
  stopFg: (() => void) | null;
  idle: ReturnType<typeof setTimeout> | null;
  cap: ReturnType<typeof setTimeout> | null;
  handoff: ReturnType<typeof setTimeout> | null;
  appSub: NativeEventSubscription | null;
  /** Start / end tones as people go on and off air (./walkieTones). */
  tones: ReturnType<typeof createToneGate> | null;
  /** Talking now, from 'talking' events, each with its stale timer. */
  eventTalkers: Map<string, ReturnType<typeof setTimeout>>;
  presenceTalkers: Set<string>;
};

let current: Session | null = null;
let resume: { chatId: string; at: number } | null = null;

function report(step: string, e: unknown) {
  console.warn(`walkie background ${step}:`, (e as Error)?.message ?? e);
  void reportError('handled', new Error(`walkie background ${step}: ${(e as Error)?.message ?? String(e)}`), true, 'walkie-bg');
}

function end(s: Session) {
  if (s.ended) return;
  s.ended = true;
  if (current === s) current = null;
  for (const tm of [s.idle, s.cap, s.handoff]) if (tm) clearTimeout(tm);
  s.idle = s.cap = s.handoff = null;
  s.tones?.reset();
  for (const tm of s.eventTalkers.values()) clearTimeout(tm);
  s.eventTalkers.clear();
  s.presenceTalkers.clear();
  try {
    s.appSub?.remove();
  } catch {}
  try {
    s.signal?.close();
  } catch {}
  s.signal = null;
  const e = s.engine;
  s.engine = null;
  if (e) {
    if (s.handler) {
      try {
        e.unregisterEventHandler(s.handler);
      } catch {}
    }
    if (s.joined) {
      try {
        e.leaveChannel();
      } catch {}
    }
    try {
      e.release();
    } catch {}
  }
  s.joined = false;
  try {
    s.releaseClaim?.();
  } catch {}
  s.releaseClaim = null;
  try {
    s.stopFg?.();
  } catch {}
  s.stopFg = null;
}

// Somebody is talking: the session lives another IDLE_MS.
function bump(s: Session) {
  if (s.ended) return;
  if (s.idle) clearTimeout(s.idle);
  s.idle = setTimeout(() => end(s), IDLE_MS);
}

function engineInUse(engine: IRtcEngine) {
  try {
    const st = engine.getConnectionState();
    return (
      st === ConnectionStateType.ConnectionStateConnecting ||
      st === ConnectionStateType.ConnectionStateConnected ||
      st === ConnectionStateType.ConnectionStateReconnecting
    );
  } catch {
    return false;
  }
}

/** Ends a background listener, if one runs (useWalkie, before it joins). */
export function stopWalkieBackgroundListen(): void {
  if (current) end(current);
}

/** True once if the app was opened while hearing this chat in the background. */
export function takeWalkieResume(chatId: string): boolean {
  const r = resume;
  if (!r || r.chatId !== chatId) return false;
  resume = null;
  return Date.now() - r.at < RESUME_MS;
}

async function join(s: Session, me: string) {
  const eng = createAgoraRtcEngine();
  // Something that does not use claimAgora() is in a channel: leave it be.
  if (engineInUse(eng)) {
    end(s);
    return;
  }
  const rc = eng.initialize({
    appId: AGORA_APP_ID,
    channelProfile: ChannelProfileType.ChannelProfileLiveBroadcasting,
    audioScenario: AudioScenarioType.AudioScenarioChatroom,
  });
  if (rc < 0) throw new Error(`initialize ${rc}`);
  if (s.ended) {
    try {
      eng.release();
    } catch {}
    return;
  }
  s.engine = eng;
  const agoraUid = agoraUidFor(me);
  const renew = () => {
    fetchWalkieToken(s.chatId, agoraUid)
      .then((t) => {
        if (!s.ended && s.engine === eng) eng.renewToken(t.token);
      })
      .catch((e) => report('renew', e));
  };
  s.handler = {
    onJoinChannelSuccess: () => {
      s.joined = true;
    },
    onConnectionStateChanged: (_c, state, reason) => {
      if (s.ended) return;
      // The same account opened walkie on another device, or the
      // connection is gone for good: stop quietly.
      if (reason === ConnectionChangedReasonType.ConnectionChangedSameUidLogin) end(s);
      else if (state === ConnectionStateType.ConnectionStateFailed) end(s);
    },
    onAudioVolumeIndication: (_c, speakers) => {
      if (s.ended) return;
      if (speakers.some((sp) => !!sp.uid && (sp.volume ?? 0) > SPEAKING_VOLUME)) bump(s);
    },
    onTokenPrivilegeWillExpire: renew,
    onRequestToken: renew,
    onError: (err) => {
      if (err === ErrorCodeType.ErrTokenExpired || err === ErrorCodeType.ErrInvalidToken) renew();
    },
  };
  eng.registerEventHandler(s.handler);
  eng.enableAudio();
  // Listening only: the capture device stays closed.
  eng.enableLocalAudio(false);
  eng.disableVideo();
  eng.setAudioProfile(AudioProfileType.AudioProfileSpeechStandard, AudioScenarioType.AudioScenarioChatroom);
  eng.setDefaultAudioRouteToSpeakerphone(true);
  eng.enableAudioVolumeIndication(500, 3, false);
  prepareWalkieTones();
  s.tones = createToneGate((tone) => playWalkieTone(eng, tone, () => !s.ended && s.engine === eng && s.joined));
  const onAirChanged = () => s.tones?.set(s.eventTalkers.size + s.presenceTalkers.size > 0);

  const tok = await fetchWalkieToken(s.chatId, agoraUid);
  if (s.ended || s.engine !== eng) return;
  const jrc = eng.joinChannel(tok.token, walkieChannelName(s.chatId), tok.uid || agoraUid, {
    channelProfile: ChannelProfileType.ChannelProfileLiveBroadcasting,
    clientRoleType: ClientRoleType.ClientRoleAudience,
    audienceLatencyLevel: AudienceLatencyLevelType.AudienceLatencyLevelLowLatency,
    publishMicrophoneTrack: false,
    publishCameraTrack: false,
    autoSubscribeAudio: true,
    autoSubscribeVideo: false,
  });
  if (jrc < 0) throw new Error(`joinChannel ${jrc}`);
  s.joined = true;

  // Who is talking: keeps the session alive while the chat is busy. Presence
  // says this person is listening (on), never talking.
  try {
    const signal = openWalkieSignal(s.chatId, me, null, {
      onPresence: (people) => {
        if (s.ended) return;
        if (people.some((p) => p.talking)) bump(s);
        s.presenceTalkers = new Set(people.filter((p) => p.talking && p.user_id !== me).map((p) => p.user_id));
        onAirChanged();
      },
      onTalking: (p) => {
        if (s.ended) return;
        bump(s);
        const id = p.from;
        if (!id || id === me) return;
        const prev = s.eventTalkers.get(id);
        if (prev) clearTimeout(prev);
        s.eventTalkers.delete(id);
        if (p.isTalking) {
          s.eventTalkers.set(
            id,
            setTimeout(() => {
              s.eventTalkers.delete(id);
              onAirChanged();
            }, TALKING_STALE_MS),
          );
        }
        onAirChanged();
      },
    });
    if (s.ended) signal.close();
    else {
      s.signal = signal;
      signal.update({ on: true, talking: false });
    }
  } catch (e) {
    report('signal', e);
  }
}

/**
 * A walkie-ping push arrived. Resolves once listening has started (or was
 * skipped); the session then runs on its own until it is quiet.
 */
export async function handleWalkiePing(p: WalkiePing, opts: { openChat: (chatId: string) => void }): Promise<void> {
  if (Platform.OS !== 'android') return;
  let s: Session | null = null;
  try {
    if (Date.now() - p.sentAt > STALE_PING_MS) return;
    // FLYP is on screen: the chat itself shows who is talking.
    if (AppState.currentState === 'active') return;
    if (current) {
      // Already listening to this chat: it is still busy. Another chat:
      // one at a time.
      if (current.chatId === p.chatId) bump(current);
      return;
    }
    const me = await uid();
    if (!me) return;
    // A call, a live room or a walkie already holds the engine.
    if (otherAgoraSessionActive()) return;

    const session: Session = {
      chatId: p.chatId,
      ended: false,
      engine: null,
      handler: null,
      joined: false,
      signal: null,
      releaseClaim: null,
      stopFg: null,
      idle: null,
      cap: null,
      handoff: null,
      appSub: null,
      tones: null,
      eventTalkers: new Map(),
      presenceTalkers: new Set(),
    };
    s = session;
    const release = claimAgora('walkie', () => end(session));
    if (!release) return;
    session.releaseClaim = release;
    current = session;

    // 1. The notification first: the push's start-a-service window is short.
    session.stopFg = startAudioForeground('walkie', {
      background: true,
      title: p.title,
      body: p.text,
      endLabel: p.stop,
      onEnd: () => end(session),
      onOpen: () => {
        resume = { chatId: session.chatId, at: Date.now() };
        try {
          opts.openChat(session.chatId);
        } catch {}
      },
    });
    bump(session);
    session.cap = setTimeout(() => end(session), MAX_SESSION_MS);
    // 4. FLYP opened: the app takes over (useWalkie, with walkie on if this
    //    chat is opened soon).
    session.appSub = AppState.addEventListener('change', (st) => {
      if (st !== 'active' || session.ended) return;
      resume = { chatId: session.chatId, at: Date.now() };
      if (!session.handoff) session.handoff = setTimeout(() => end(session), OPEN_HANDOFF_MS);
    });

    // 2-3. The engine and the channel.
    await join(session, me);
  } catch (e) {
    report('start', e);
    if (s) end(s);
  }
}
