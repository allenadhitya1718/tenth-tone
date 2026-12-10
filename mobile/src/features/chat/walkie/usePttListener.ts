import { useEffect, useRef } from 'react';
import {
  AudienceLatencyLevelType,
  AudioProfileType,
  AudioScenarioType,
  AudioSessionOperationRestriction,
  ChannelProfileType,
  ClientRoleType,
  ConnectionStateType,
  createAgoraRtcEngine,
  ErrorCodeType,
  type IRtcEngine,
  type IRtcEngineEventHandler,
} from 'react-native-agora';

import { ApiError } from '@/api/client';
import type { Uuid } from '@/api/types';
import { claimAgora, fetchWalkieToken, walkieChannelName } from '@/api/walkie';
import { otherAgoraSessionActive } from '@/features/call/agoraGuard';
import { agoraUidFor, AGORA_APP_ID } from '@/features/live/config';

import {
  addPttListener,
  getPttState,
  leaveAnyPttChannel,
  pttChannelUuid,
  pttSupported,
  type PttEvents,
  type PttPendingEvent,
  removePttPushToken,
  removeWalkieListener,
  savePttPushToken,
  setPttActiveSpeaker,
  takePendingPttEvents,
} from './ptt';
import { createToneGate, playWalkieTone, prepareWalkieTones } from './walkieTones';

// Background walkie on iPhone: plays a friend's walkie talk while FLYP is in
// the background or closed (modules/flyp-ptt, ptt.ts). Mount ONCE at the
// root, for the whole app life (src/app/_layout.tsx, RootNavigator):
//
//   usePttListener(ready && !recovering ? (session?.user.id ?? null) : undefined);
//
// userId: the signed-in account; null when signed out; undefined while the
// session is still loading (a cold background launch reads it first).
//
// What it does:
//   push            iOS shows "<friend> is talking" and wakes FLYP;
//   audioActivated  join walkie_<chatId> on Agora as audience, with Agora's
//                   own audio session handling switched off (iOS Push to
//                   Talk owns the session), and play;
//   talk over       the speaker leaves the Agora broadcaster role (Agora
//                   reports them offline): after a short grace the active
//                   speaker is cleared, iOS deactivates the session;
//   audioDeactivated leave Agora and release the shared engine.
// It never takes the engine from a live room, a call or a walkie that is
// already on screen (claimAgora / otherAgoraSessionActive); then the system
// banner only shows who talks, and the speaker is cleared after a moment.
// It also stores the channel's PTT token, and when the person leaves the
// channel in the system UI it deletes this phone's rows for that chat.
// No-op on Android and on builds without Push to Talk.

// A talk gap this long ends the talk (another member may answer within it).
const GRACE_MS = 2_500;
// Joined but nobody is broadcasting (the talk was very short, or ended).
const NOBODY_MS = 8_000;
// A talk is 60 s at most (useWalkie MAX_TALK_MS); clear even without events.
const CAP_MS = 75_000;
// A push older than this is stale (delivered late): the talk is long over.
const STALE_MS = 60_000;
// Engine busy with something else: the banner stays this long.
const BUSY_CLEAR_MS = 4_000;

type Session = { stop: () => void };

type SessionHandlers = {
  onBroadcasters: (count: number) => void;
  onJoined: () => void;
  onForbidden: () => void;
  onFailed: () => void;
  onPreempted: () => void;
};

/** Joins the chat's walkie channel as audience inside the PTT audio session. */
function playWalkie(chatId: Uuid, me: Uuid, cb: SessionHandlers): Session | null {
  let stopped = false;
  let engine: IRtcEngine | null = null;
  let handler: IRtcEngineEventHandler | null = null;
  let joined = false;
  const broadcasters = new Set<number>();
  // Start / end tones as a member goes on and off air (./walkieTones). The
  // broadcaster role (onUserJoined / onUserOffline) is a clean on/off, not
  // the level meter. Played by the engine inside the PTT session.
  const tones = createToneGate((tone) => playWalkieTone(engine, tone, () => !stopped && joined));

  const stop = () => {
    if (stopped) return;
    stopped = true;
    tones.reset();
    const e = engine;
    engine = null;
    if (e) {
      if (handler) {
        try {
          e.unregisterEventHandler(handler);
        } catch {}
      }
      if (joined) {
        try {
          e.leaveChannel();
        } catch {}
      }
      // The engine is shared: hand it back with its normal session handling.
      try {
        e.setAudioSessionOperationRestriction(AudioSessionOperationRestriction.AudioSessionOperationRestrictionNone);
      } catch {}
      try {
        e.release();
      } catch {}
    }
    joined = false;
    release?.();
  };

  const release = claimAgora('walkie', () => {
    // A live room or call is taking the engine: get out of its way now.
    stop();
    cb.onPreempted();
  });
  if (!release) return null;

  const agoraUid = agoraUidFor(me);
  try {
    const eng = createAgoraRtcEngine();
    const rc = eng.initialize({
      appId: AGORA_APP_ID,
      channelProfile: ChannelProfileType.ChannelProfileLiveBroadcasting,
      audioScenario: AudioScenarioType.AudioScenarioChatroom,
    });
    if (rc < 0) throw new Error(`initialize ${rc}`);
    engine = eng;
    // iOS Push to Talk activated the audio session: Agora must not set the
    // category, configure, activate or deactivate it.
    eng.setAudioSessionOperationRestriction(AudioSessionOperationRestriction.AudioSessionOperationRestrictionAll);
  } catch (e) {
    console.warn('ptt walkie init:', (e as Error)?.message);
    stop();
    return null;
  }
  const eng = engine;

  const renew = () => {
    fetchWalkieToken(chatId, agoraUid)
      .then((t) => {
        if (!stopped && engine === eng) eng.renewToken(t.token);
      })
      .catch((e) => console.warn('ptt walkie renew:', (e as Error)?.message));
  };

  handler = {
    onJoinChannelSuccess: () => {
      if (!stopped) cb.onJoined();
    },
    // Audience only sees broadcasters: a member who holds the button joins,
    // and leaves (becomes audience) when they let go.
    onUserJoined: (_c, remoteUid) => {
      if (stopped) return;
      broadcasters.add(remoteUid);
      tones.set(true);
      cb.onBroadcasters(broadcasters.size);
    },
    onUserOffline: (_c, remoteUid) => {
      if (stopped) return;
      broadcasters.delete(remoteUid);
      tones.set(broadcasters.size > 0);
      cb.onBroadcasters(broadcasters.size);
    },
    onConnectionStateChanged: (_c, state) => {
      if (!stopped && state === ConnectionStateType.ConnectionStateFailed) cb.onFailed();
    },
    onTokenPrivilegeWillExpire: renew,
    onRequestToken: renew,
    onError: (err) => {
      if (err === ErrorCodeType.ErrTokenExpired || err === ErrorCodeType.ErrInvalidToken) renew();
    },
  };
  try {
    eng.registerEventHandler(handler);
    eng.enableAudio();
    eng.enableLocalAudio(false); // listening only: no microphone
    eng.disableVideo();
    eng.setAudioProfile(AudioProfileType.AudioProfileSpeechStandard, AudioScenarioType.AudioScenarioChatroom);
    prepareWalkieTones();
  } catch (e) {
    console.warn('ptt walkie setup:', (e as Error)?.message);
    stop();
    return null;
  }

  fetchWalkieToken(chatId, agoraUid)
    .then((tok) => {
      if (stopped) return;
      const rc = eng.joinChannel(tok.token, walkieChannelName(chatId), tok.uid || agoraUid, {
        channelProfile: ChannelProfileType.ChannelProfileLiveBroadcasting,
        clientRoleType: ClientRoleType.ClientRoleAudience,
        audienceLatencyLevel: AudienceLatencyLevelType.AudienceLatencyLevelLowLatency,
        publishMicrophoneTrack: false,
        publishCameraTrack: false,
        autoSubscribeAudio: true,
        autoSubscribeVideo: false,
      });
      if (rc < 0) throw new Error(`joinChannel ${rc}`);
      joined = true;
    })
    .catch((e) => {
      if (stopped) return;
      console.warn('ptt walkie join:', (e as Error)?.message);
      const code = e instanceof ApiError ? e.code : '';
      if (code === 'agora_forbidden') cb.onForbidden();
      else cb.onFailed();
    });

  return { stop };
}

type Timer = ReturnType<typeof setTimeout>;

function createPttController() {
  let me: Uuid | null | undefined;
  let disposed = false;
  let audioActive = false;
  // The chat of the talk being played (from the push, else the channel's).
  let chatId: Uuid | null = null;
  let session: Session | null = null;
  let busy = false;
  // Waiting for the account to be known (cold background launch).
  let tokenToSave: { token: string; previous: string | null } | null = null;
  const leftToClean: { chatId: Uuid; token: string | null; ownerId: Uuid | null }[] = [];
  const timers: Record<'grace' | 'nobody' | 'cap' | 'busy', Timer | null> = {
    grace: null,
    nobody: null,
    cap: null,
    busy: null,
  };

  const clearTimer = (k: keyof typeof timers) => {
    const t = timers[k];
    if (t) clearTimeout(t);
    timers[k] = null;
  };
  const setTimer = (k: keyof typeof timers, ms: number, fn: () => void) => {
    clearTimer(k);
    timers[k] = setTimeout(() => {
      timers[k] = null;
      if (!disposed) fn();
    }, ms);
  };

  /** The talk is over: iOS removes the speaker and deactivates the session. */
  const endTalk = () => {
    clearTimer('grace');
    clearTimer('nobody');
    clearTimer('cap');
    clearTimer('busy');
    setPttActiveSpeaker(null);
  };

  const stopAudio = () => {
    const s = session;
    session = null;
    busy = false;
    s?.stop();
    clearTimer('grace');
    clearTimer('nobody');
    clearTimer('busy');
  };

  const maybePlay = () => {
    if (disposed || !audioActive || session || busy || !me || !chatId) return;
    if (otherAgoraSessionActive()) {
      // A call, live room or on-screen walkie has the engine; that walkie
      // already plays this chat. Only the system banner is shown.
      busy = true;
      setTimer('busy', BUSY_CLEAR_MS, endTalk);
      return;
    }
    const forChat = chatId;
    session = playWalkie(forChat, me, {
      onJoined: () => setTimer('nobody', NOBODY_MS, endTalk),
      onBroadcasters: (n) => {
        if (n > 0) {
          clearTimer('grace');
          clearTimer('nobody');
        } else {
          setTimer('grace', GRACE_MS, endTalk);
        }
      },
      onFailed: endTalk,
      onForbidden: () => {
        // No longer a member of the chat: stop listening to it for good.
        endTalk();
        void cleanupChat(forChat, getPttState()?.pushToken ?? null, true);
      },
      onPreempted: () => {
        session = null;
        endTalk();
      },
    });
    if (!session) {
      busy = true;
      setTimer('busy', BUSY_CLEAR_MS, endTalk);
    }
  };

  const cleanupChat = async (forChat: Uuid, token: string | null, leave: boolean) => {
    if (leave && getPttState()?.activeChannel === pttChannelUuid(forChat)) await leaveAnyPttChannel();
    await removeWalkieListener(forChat).catch(() => {});
    await removePttPushToken(token).catch(() => {});
  };

  const flushAccountWork = () => {
    if (!me) return;
    if (tokenToSave) {
      const { token, previous } = tokenToSave;
      tokenToSave = null;
      void savePttPushToken(token).catch((e) => console.warn('ptt token:', (e as Error)?.message));
      if (previous) void removePttPushToken(previous).catch(() => {});
    }
    while (leftToClean.length) {
      const l = leftToClean.shift()!;
      // Only the account that joined can delete its rows.
      if (!l.ownerId || l.ownerId === me) void cleanupChat(l.chatId, l.token, false);
    }
  };

  const on: { [K in keyof PttEvents]?: (e: PttEvents[K]) => void } = {
    pushToken: (e) => {
      if (!e.token) return;
      tokenToSave = { token: e.token, previous: e.previousToken };
      flushAccountWork();
    },
    incomingPush: (e) => {
      if (e.leave) return;
      const forChat = e.chatId ?? e.channelChatId ?? null;
      // Pushed for another chat than the joined one (two iPhones on one
      // account, or a row the server kept): don't play the wrong chat.
      if (e.channelChatId && forChat && e.channelChatId !== forChat) {
        setTimer('busy', 0, endTalk);
        return;
      }
      if (e.sentAt && Date.now() - e.sentAt > STALE_MS) {
        setTimer('busy', 0, endTalk);
        return;
      }
      if (session && chatId !== forChat) stopAudio();
      chatId = forChat;
      clearTimer('grace');
      setTimer('cap', CAP_MS, endTalk);
      maybePlay();
    },
    audioActivated: (e) => {
      if (e.transmitting) return;
      audioActive = true;
      chatId = chatId ?? e.chatId;
      maybePlay();
    },
    audioDeactivated: () => {
      audioActive = false;
      stopAudio();
      clearTimer('cap');
    },
    left: (e) => {
      stopAudio();
      // 'app': our own enable/disable, which cleans up itself.
      if (e.replaced || e.reason === 'app' || !e.chatId) return;
      leftToClean.push({ chatId: e.chatId, token: e.token, ownerId: e.ownerId });
      flushAccountWork();
    },
  };

  const dispatch = (e: PttPendingEvent) => {
    const fn = on[e.event] as ((x: PttPendingEvent) => void) | undefined;
    fn?.(e);
  };

  const subs = (Object.keys(on) as (keyof PttEvents)[]).map((name) =>
    addPttListener(name, (e) => dispatch({ ...e, event: name } as PttPendingEvent)),
  );
  // What happened before JS listened (the push that launched the app).
  for (const e of takePendingPttEvents()) dispatch(e);
  const st = getPttState();
  if (st?.pushToken && !tokenToSave) tokenToSave = { token: st.pushToken, previous: null };
  if (st?.audioActive && !audioActive) {
    audioActive = true;
    chatId = chatId ?? st.lastChatId ?? st.chatId;
    if (!timers.cap) setTimer('cap', CAP_MS, endTalk);
  }

  return {
    setUser(next: Uuid | null | undefined) {
      if (disposed || next === undefined) {
        me = next;
        return;
      }
      if (next === null) {
        // Signed out: stop listening on this phone. Server rows can't be
        // deleted without a session; send-push drops tokens it can't use.
        me = null;
        stopAudio();
        endTalk();
        void leaveAnyPttChannel();
        return;
      }
      const s = getPttState();
      if (s?.activeChannel && s.ownerId && s.ownerId !== next) {
        // Another account signed in on this phone: not its channel.
        stopAudio();
        void leaveAnyPttChannel();
      }
      me = next;
      flushAccountWork();
      maybePlay();
    },
    dispose() {
      disposed = true;
      for (const u of subs) u();
      stopAudio();
      for (const k of Object.keys(timers) as (keyof typeof timers)[]) clearTimer(k);
    },
  };
}

/** Background walkie on iPhone. Mount once at the root; see the header. */
export function usePttListener(userId: Uuid | null | undefined) {
  const ctl = useRef<ReturnType<typeof createPttController> | null>(null);

  useEffect(() => {
    if (!pttSupported()) return;
    const c = createPttController();
    ctl.current = c;
    return () => {
      c.dispose();
      if (ctl.current === c) ctl.current = null;
    };
  }, []);

  useEffect(() => {
    ctl.current?.setUser(userId);
  }, [userId]);
}
