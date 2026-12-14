import { getRecordingPermissionsAsync, requestRecordingPermissionsAsync } from 'expo-audio';
import * as Haptics from 'expo-haptics';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { t as translate } from 'i18next';
import { AppState } from 'react-native';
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

import { ApiError } from '@/api/client';
import type { UserSummary, Uuid } from '@/api/types';
import {
  claimAgora,
  fetchWalkieToken,
  openWalkieSignal,
  pingWalkieListeners,
  type WalkiePresence,
  type WalkieSignal,
  walkieChannelName,
} from '@/api/walkie';
import { agoraUidFor, AGORA_APP_ID } from '@/features/live/config';
import { startAudioForeground } from '@/lib/audioForeground';

import { stopWalkieBackgroundListen, takeWalkieResume } from './backgroundListen';
import { useWalkieBackground, type WalkieBackground } from './useWalkieBackground';
import { talkingLine } from './WalkieBar';
import { playWalkieTone, prepareWalkieTones, TONE_END_DEBOUNCE_MS, type WalkieTone } from './walkieTones';

// Live push-to-talk in a chat thread (client note 26). See src/api/walkie.ts
// for the channel and the shared-engine guard.
//
// Three layers, each narrower than the last:
//   signal : realtime presence + 'talking' events, open whenever the thread
//            is on screen (so the other side can see "X is talking" and
//            offer to listen even with walkie off);
//   audio  : the Agora channel, joined as audience only while walkie is on
//            and the thread is the focused screen. It keeps playing when the
//            app goes to the background (client request, 3 Dec 2026: "he can
//            listen even if he closes the app"), like a real walkie-talkie;
//   talk   : broadcaster only while the button is held (or latched).
// Leaving the thread, switching walkie off, the app being closed (swiped
// away), or a live room / call claiming the engine tears the audio down.
//
// In the background:
//   iOS     UIBackgroundModes 'audio' (app.json) lets an app that is already
//           playing keep running; Agora's audio unit keeps the session
//           active while joined, so the channel, the realtime signal and the
//           JS that drives them stay alive. Live rooms rely on the same.
//   Android a foreground service (lib/audioForeground, types microphone +
//           mediaPlayback) with the ongoing "Walkie-talkie on" notification,
//           whose line says who is talking.
// From a closed (swiped-away) app, a member who switched on "Listen in the
// background" for the chat (0179) is woken when someone starts talking: the
// talker's app calls walkie-ping (pingWalkieListeners, on every press, at
// most once per 20 s), which sends a high-priority FCM data push on Android
// (./backgroundListen.ts joins as a listener from the push task) and a Push
// to Talk push on iPhone (modules/flyp-ptt). Opening the app hands over to
// this hook, with walkie already on when that chat is opened.

export type WalkieStatus = 'off' | 'connecting' | 'connected' | 'reconnecting' | 'error';
export type WalkieError = 'busy' | 'forbidden' | 'unavailable' | 'not_installed' | 'join_failed' | 'same_uid' | 'mic_denied';

export type WalkieSpeaker = { id: Uuid; name: string | null };

export type WalkieControls = {
  on: boolean;
  setOn: (on: boolean) => void;
  status: WalkieStatus;
  error: WalkieError | null;
  retry: () => void;
  /** This device is publishing its microphone. */
  talking: boolean;
  startTalking: () => void;
  stopTalking: () => void;
  /** Other members talking now. */
  speakers: WalkieSpeaker[];
  /** Other members with walkie on. */
  listeners: number;
  /** "Listen in the background" for this chat (0179). */
  background: WalkieBackground;
};

type Options = {
  chatId: Uuid;
  me: Uuid | undefined;
  myName: string | null;
  others: UserSummary[] | undefined;
  /** False for an unaccepted request or while the chat is loading. */
  allowed: boolean;
  /** The chat's name (iPhone shows it in its Push to Talk UI). */
  chatName?: string | null;
  /** The chat screen is the one on show (the app-wide session passes true). */
  focused?: boolean;
  /** Start with walkie on (the app-wide session, when a chat hands it over). */
  startOn?: boolean;
};

// Volume is 0-255. Below this is breathing and room noise.
const SPEAKING_VOLUME = 18;
// A held (or latched) button stops itself after a minute.
const MAX_TALK_MS = 60_000;
// A 'talking' event from a client that vanished without saying "stopped".
const TALKING_STALE_MS = MAX_TALK_MS + 5_000;

function without(m: Record<string, number>, id: string) {
  if (!(id in m)) return m;
  const next = { ...m };
  delete next[id];
  return next;
}

function errorOf(e: unknown): WalkieError {
  const code = e instanceof ApiError ? e.code : '';
  if (code === 'agora_forbidden' || code === 'not_signed_in') return 'forbidden';
  if (code === 'agora_not_installed') return 'not_installed';
  if (code === 'agora_join_failed') return 'join_failed';
  return 'unavailable';
}

function engineInUse(engine: IRtcEngine) {
  try {
    const s = engine.getConnectionState();
    return (
      s === ConnectionStateType.ConnectionStateConnecting ||
      s === ConnectionStateType.ConnectionStateConnected ||
      s === ConnectionStateType.ConnectionStateReconnecting
    );
  } catch {
    return false;
  }
}

function toBroadcaster(engine: IRtcEngine) {
  // The capture device is only open while talking (see toAudience).
  engine.enableLocalAudio(true);
  engine.setClientRole(ClientRoleType.ClientRoleBroadcaster);
  engine.updateChannelMediaOptions({
    clientRoleType: ClientRoleType.ClientRoleBroadcaster,
    publishMicrophoneTrack: true,
  });
  engine.muteLocalAudioStream(false);
}

function toAudience(engine: IRtcEngine) {
  // Listening needs no microphone: closing the capture device is what turns
  // the system's green microphone indicator off between presses.
  try {
    engine.enableLocalAudio(false);
  } catch {}
  engine.updateChannelMediaOptions({
    publishMicrophoneTrack: false,
    clientRoleType: ClientRoleType.ClientRoleAudience,
  });
  engine.setClientRole(ClientRoleType.ClientRoleAudience, {
    audienceLatencyLevel: AudienceLatencyLevelType.AudienceLatencyLevelLowLatency,
  });
}

export function useWalkie({ chatId, me, myName, others, allowed, chatName = null, focused = true, startOn = false }: Options): WalkieControls {
  const [appActive, setAppActive] = useState(AppState.currentState === 'active');
  // Opened from (or while) hearing this chat in the background: stay on.
  const [on, setOnState] = useState(() => startOn || takeWalkieResume(chatId));
  const [status, setStatus] = useState<WalkieStatus>('off');
  const [error, setError] = useState<WalkieError | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [talking, setTalking] = useState(false);
  const [presence, setPresence] = useState<WalkiePresence[]>([]);
  const [eventTalkers, setEventTalkers] = useState<Record<string, number>>({});
  const [audioTalkers, setAudioTalkers] = useState<number[]>([]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => setAppActive(s === 'active'));
    return () => sub.remove();
  }, []);

  const visible = allowed && focused && appActive && !!me;
  // A walkie that is on keeps going when the app is minimised or the screen
  // locks (see the header), and the signal stays open with it. With walkie
  // off the signal is only open while the thread is on screen.
  const audioOn = allowed && focused && !!me && on;
  const signalOn = visible || audioOn;
  const agoraUid = useMemo(() => (me ? agoraUidFor(me) : 0), [me]);

  const engineRef = useRef<IRtcEngine | null>(null);
  const joined = useRef(false);
  const wantTalk = useRef(false);
  const talkTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const signalRef = useRef<WalkieSignal | null>(null);
  const shared = useRef({ on: false, talking: false });
  const presenceRef = useRef<WalkiePresence[]>([]);
  // This phone is on air (the start tone played; the end tone is owed).
  const onAir = useRef(false);
  useEffect(() => {
    presenceRef.current = presence;
  }, [presence]);

  const pushSignal = useCallback((next: { on: boolean; talking: boolean }) => {
    shared.current = next;
    signalRef.current?.update(next);
  }, []);

  // ---------- signal ----------
  useEffect(() => {
    if (!signalOn || !me) return;
    const staleTimers = new Map<string, ReturnType<typeof setTimeout>>();
    const signal = openWalkieSignal(chatId, me, myName, {
      onPresence: setPresence,
      onTalking: (p) => {
        const id = p.from;
        if (!id) return;
        const prev = staleTimers.get(id);
        if (prev) clearTimeout(prev);
        if (p.isTalking) {
          setEventTalkers((m) => ({ ...m, [id]: Date.now() }));
          staleTimers.set(
            id,
            setTimeout(() => {
              staleTimers.delete(id);
              setEventTalkers((m) => without(m, id));
            }, TALKING_STALE_MS),
          );
        } else {
          staleTimers.delete(id);
          setEventTalkers((m) => without(m, id));
        }
      },
    });
    signalRef.current = signal;
    signal.update(shared.current);
    return () => {
      for (const tm of staleTimers.values()) clearTimeout(tm);
      signal.close();
      if (signalRef.current === signal) signalRef.current = null;
      setPresence([]);
      setEventTalkers({});
    };
  }, [signalOn, chatId, me, myName]);

  // Start / end tones (./walkieTones): played locally by the joined engine.
  const tone = useCallback((kind: WalkieTone) => {
    const engine = engineRef.current;
    if (!engine || !joined.current) return;
    playWalkieTone(engine, kind, () => engineRef.current === engine && joined.current);
  }, []);

  // ---------- talk ----------
  const stopTalking = useCallback(() => {
    wantTalk.current = false;
    if (talkTimer.current) {
      clearTimeout(talkTimer.current);
      talkTimer.current = null;
    }
    const engine = engineRef.current;
    if (engine && joined.current) {
      try {
        toAudience(engine);
      } catch {}
    }
    if (onAir.current) {
      onAir.current = false;
      tone('end');
    }
    setTalking((was) => {
      if (was) void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      return false;
    });
    pushSignal({ on: shared.current.on, talking: false });
  }, [pushSignal, tone]);

  // One talker at a time, like a real walkie-talkie: while someone else is
  // talking, pressing to talk does nothing (the button says who to wait for).
  const othersTalking = useRef(false);

  const startTalking = useCallback(() => {
    if (wantTalk.current) return;
    if (othersTalking.current) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
      return;
    }
    wantTalk.current = true;
    void (async () => {
      const engine = engineRef.current;
      if (!engine || !joined.current) {
        wantTalk.current = false;
        return;
      }
      let granted = false;
      try {
        const now = await getRecordingPermissionsAsync();
        granted = now.granted;
        if (!granted && now.canAskAgain) granted = (await requestRecordingPermissionsAsync()).granted;
      } catch {
        granted = true; // no permission module: let Agora ask
      }
      if (!granted) {
        wantTalk.current = false;
        setError('mic_denied');
        return;
      }
      // Released while the permission check (or its dialog) was up.
      if (!wantTalk.current || engineRef.current !== engine || !joined.current) return;
      try {
        toBroadcaster(engine);
      } catch {
        wantTalk.current = false;
        return;
      }
      setError((e) => (e === 'mic_denied' ? null : e));
      // After the role change: on iPhone it can reset the audio route, which
      // would clip a tone played just before it.
      onAir.current = true;
      tone('start');
      setTalking(true);
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
      pushSignal({ on: true, talking: true });
      // Wake the members who listen in the background and are not here now.
      pingWalkieListeners(
        chatId,
        presenceRef.current.filter((p) => p.on).map((p) => p.user_id),
      );
      if (talkTimer.current) clearTimeout(talkTimer.current);
      talkTimer.current = setTimeout(stopTalking, MAX_TALK_MS);
    })();
  }, [chatId, pushSignal, stopTalking, tone]);

  // ---------- audio ----------
  useEffect(() => {
    if (!audioOn || !agoraUid) return;
    let cancelled = false;
    let engine: IRtcEngine | null = null;
    let handler: IRtcEngineEventHandler | null = null;
    // State updates are deferred out of the effect body.
    const later = (fn: () => void) =>
      void Promise.resolve().then(() => {
        if (!cancelled) fn();
      });

    const teardown = () => {
      if (cancelled) return;
      cancelled = true;
      wantTalk.current = false;
      onAir.current = false;
      if (talkTimer.current) {
        clearTimeout(talkTimer.current);
        talkTimer.current = null;
      }
      const e = engine;
      engine = null;
      if (e) {
        if (handler) {
          try {
            e.unregisterEventHandler(handler);
          } catch {}
        }
        if (joined.current) {
          try {
            e.leaveChannel();
          } catch {}
        }
        try {
          e.release();
        } catch {}
      }
      if (engineRef.current === e) engineRef.current = null;
      joined.current = false;
    };

    // A listener started from a push (FLYP was closed or in the background)
    // hands the engine over to the thread.
    stopWalkieBackgroundListen();
    const release = claimAgora('walkie', () => {
      // A live room or call is taking the engine: get out of its way now,
      // synchronously, then switch walkie off.
      teardown();
      void Promise.resolve().then(() => {
        setOnState(false);
        setTalking(false);
        setAudioTalkers([]);
        setStatus('off');
        pushSignal({ on: false, talking: false });
      });
    });
    if (!release) {
      later(() => {
        setStatus('error');
        setError('busy');
      });
      return () => {
        cancelled = true;
      };
    }

    let eng: IRtcEngine;
    try {
      eng = createAgoraRtcEngine();
      // Something that does not use claimAgora() is in a channel: leave it be.
      if (engineInUse(eng)) {
        release();
        later(() => {
          setStatus('error');
          setError('busy');
        });
        return () => {
          cancelled = true;
        };
      }
      const rc = eng.initialize({
        appId: AGORA_APP_ID,
        channelProfile: ChannelProfileType.ChannelProfileLiveBroadcasting,
        audioScenario: AudioScenarioType.AudioScenarioChatroom,
      });
      if (rc < 0) throw new ApiError('agora_not_installed', `initialize ${rc}`);
    } catch (e) {
      console.warn('walkie init:', (e as Error)?.message);
      release();
      later(() => {
        setStatus('error');
        setError('not_installed');
      });
      return () => {
        cancelled = true;
      };
    }
    engine = eng;
    engineRef.current = eng;
    const channel = walkieChannelName(chatId);

    const renew = () => {
      fetchWalkieToken(chatId, agoraUid)
        .then((t) => {
          if (!cancelled && engineRef.current === eng) eng.renewToken(t.token);
        })
        .catch((e) => console.warn('walkie renew:', (e as Error)?.message));
    };

    let kicked = false;
    handler = {
      onJoinChannelSuccess: () => later(() => setStatus('connected')),
      onConnectionStateChanged: (_c, state, reason) => {
        if (cancelled || kicked) return;
        if (reason === ConnectionChangedReasonType.ConnectionChangedSameUidLogin) {
          kicked = true;
          later(() => {
            setStatus('error');
            setError('same_uid');
          });
          return;
        }
        if (state === ConnectionStateType.ConnectionStateReconnecting) later(() => setStatus('reconnecting'));
        else if (state === ConnectionStateType.ConnectionStateConnected) later(() => setStatus('connected'));
        else if (state === ConnectionStateType.ConnectionStateFailed)
          later(() => {
            setStatus('error');
            setError('join_failed');
          });
      },
      onUserOffline: (_c, remoteUid) => later(() => setAudioTalkers((l) => l.filter((u) => u !== remoteUid))),
      onAudioVolumeIndication: (_c, speakers) => {
        if (cancelled) return;
        // The local report (uid 0) comes on its own; only remote ones matter.
        if (speakers.length === 1 && (speakers[0]?.uid ?? -1) === 0) return;
        const next = speakers.filter((s) => s.uid && (s.volume ?? 0) > SPEAKING_VOLUME).map((s) => s.uid as number);
        setAudioTalkers((prev) => (prev.length === next.length && prev.every((u, i) => u === next[i]) ? prev : next));
      },
      onTokenPrivilegeWillExpire: renew,
      onRequestToken: renew,
      onError: (err) => {
        if (err === ErrorCodeType.ErrTokenExpired || err === ErrorCodeType.ErrInvalidToken) renew();
      },
    };
    eng.registerEventHandler(handler);
    eng.enableAudio();
    // Joined as audience: keep the capture device closed until the button is held.
    eng.enableLocalAudio(false);
    eng.disableVideo();
    eng.setAudioProfile(AudioProfileType.AudioProfileSpeechStandard, AudioScenarioType.AudioScenarioChatroom);
    eng.setDefaultAudioRouteToSpeakerphone(true);
    eng.enableAudioVolumeIndication(300, 3, false);
    prepareWalkieTones();

    later(() => {
      setStatus('connecting');
      setError(null);
    });
    fetchWalkieToken(chatId, agoraUid)
      .then((tok) => {
        if (cancelled) return;
        // A publisher token, joined as audience: the microphone stays closed
        // until the button is held, and holding needs no second request.
        const rc = eng.joinChannel(tok.token, channel, tok.uid || agoraUid, {
          channelProfile: ChannelProfileType.ChannelProfileLiveBroadcasting,
          clientRoleType: ClientRoleType.ClientRoleAudience,
          audienceLatencyLevel: AudienceLatencyLevelType.AudienceLatencyLevelLowLatency,
          publishMicrophoneTrack: false,
          publishCameraTrack: false,
          autoSubscribeAudio: true,
          autoSubscribeVideo: false,
        });
        if (rc < 0) throw new ApiError('agora_join_failed', `joinChannel ${rc}`);
        joined.current = true;
        pushSignal({ on: true, talking: false });
      })
      .catch((e) => {
        if (cancelled) return;
        console.warn('walkie join:', (e as Error)?.message);
        setStatus('error');
        setError(errorOf(e));
      });

    return () => {
      teardown();
      release();
      setTalking(false);
      setAudioTalkers([]);
      setStatus('off');
      pushSignal({ on: false, talking: false });
    };
  }, [audioOn, agoraUid, chatId, attempt, pushSignal]);

  const setOnRef = useRef<(on: boolean) => void>(() => {});

  // ---------- controls ----------
  const setOn = useCallback(
    (next: boolean) => {
      if (!next) stopTalking();
      setError(null);
      setOnState(next);
    },
    [stopTalking],
  );
  useEffect(() => {
    setOnRef.current = setOn;
  }, [setOn]);

  const retry = useCallback(() => {
    setError(null);
    setOnState(true);
    setAttempt((n) => n + 1);
  }, []);

  // Others talking: the Agora level meter (only while listening), presence,
  // and the 'talking' events the web app also sends.
  const speakers = useMemo<WalkieSpeaker[]>(() => {
    const byId = new Map((others ?? []).map((o) => [o.id, o]));
    const byUid = new Map((others ?? []).map((o) => [agoraUidFor(o.id), o.id]));
    const ids = new Set<string>();
    for (const u of audioTalkers) {
      const id = byUid.get(u);
      if (id) ids.add(id);
    }
    for (const p of presence) if (p.talking) ids.add(p.user_id);
    for (const id of Object.keys(eventTalkers)) ids.add(id);
    if (me) ids.delete(me);
    return [...ids].map((id) => {
      const o = byId.get(id);
      return { id, name: o?.name || o?.handle || null };
    });
  }, [others, audioTalkers, presence, eventTalkers, me]);

  useEffect(() => {
    othersTalking.current = speakers.length > 0;
  }, [speakers]);

  const listeners = useMemo(() => presence.filter((p) => p.on).length, [presence]);

  const background = useWalkieBackground(chatId, allowed && !!me && on, chatName);

  // The ongoing "Walkie-talkie on" notification (Android foreground
  // service; a no-op on iOS), started when walkie comes on with the app in
  // front. While someone talks its line says who ("Sara is talking"), so a
  // person with FLYP in the background sees who they are hearing. Only the
  // 'talking' signal feeds it, not the level meter, which flickers.
  const fgLine = useMemo(() => {
    if (!audioOn) return null;
    const ids = new Set<string>(Object.keys(eventTalkers));
    for (const p of presence) if (p.talking) ids.add(p.user_id);
    if (me) ids.delete(me);
    if (!ids.size) return null;
    const byId = new Map((others ?? []).map((o) => [o.id, o]));
    const people = [...ids].map((id) => ({ name: byId.get(id)?.name || byId.get(id)?.handle || null }));
    return talkingLine(people, translate);
  }, [audioOn, eventTalkers, presence, me, others]);
  // Listener tones: start when someone else goes on air, end when nobody is
  // any more. Only the 'talking' signal (events + presence) drives them, not
  // the level meter, which flickers with every pause for breath; the end
  // tone waits a moment so a hand-over or a signal blip does not chatter.
  // Only while the channel is actually being heard.
  const othersOnAir = useMemo(() => {
    const ids = new Set<string>(Object.keys(eventTalkers));
    for (const p of presence) if (p.talking) ids.add(p.user_id);
    if (me) ids.delete(me);
    return ids.size > 0;
  }, [eventTalkers, presence, me]);
  const hearing = audioOn && (status === 'connected' || status === 'reconnecting');
  const heardOnAir = useRef(false);
  useEffect(() => {
    if (!hearing) {
      heardOnAir.current = false;
      return;
    }
    if (othersOnAir) {
      if (!heardOnAir.current) {
        heardOnAir.current = true;
        tone('start');
      }
      return;
    }
    if (!heardOnAir.current) return;
    const tm = setTimeout(() => {
      heardOnAir.current = false;
      tone('end');
    }, TONE_END_DEBOUNCE_MS);
    return () => clearTimeout(tm);
  }, [hearing, othersOnAir, tone]);

  const fgStop = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!audioOn) return;
    return () => {
      fgStop.current?.();
      fgStop.current = null;
    };
  }, [audioOn]);
  useEffect(() => {
    if (!audioOn) return;
    // A new start replaces the running one in place (same service, new
    // line); the previous stop becomes a no-op. Updating the line needs no
    // app in front; the service itself was started when walkie came on.
    fgStop.current = startAudioForeground('walkie', { onEnd: () => setOnRef.current(false), body: fgLine });
  }, [audioOn, fgLine]);

  return useMemo(
    () => ({
      on: on && allowed,
      setOn,
      status: audioOn ? status : 'off',
      error,
      retry,
      talking,
      startTalking,
      stopTalking,
      speakers,
      listeners,
      background,
    }),
    [on, allowed, setOn, audioOn, status, error, retry, talking, startTalking, stopTalking, speakers, listeners, background],
  );
}
