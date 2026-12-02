import { getRecordingPermissionsAsync, requestRecordingPermissionsAsync } from 'expo-audio';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AudienceLatencyLevelType,
  AudioFileRecordingType,
  AudioProfileType,
  AudioRecordingQualityType,
  AudioScenarioType,
  ChannelProfileType,
  ClientRoleType,
  ConnectionChangedReasonType,
  ConnectionStateType,
  createAgoraRtcEngine,
  ErrorCodeType,
  LocalAudioStreamReason,
  LocalAudioStreamState,
  RemoteAudioStateReason,
  type IRtcEngine,
  type IRtcEngineEventHandler,
} from 'react-native-agora';

import { fetchAgoraToken, type AgoraRole } from '@/api/agora';
import { ApiError } from '@/api/client';
import type { ErrorMsg } from '@/components/ui';
import { agoraBusy, claimAgora } from '@/api/walkie';
import { startAudioForeground } from '@/lib/audioForeground';
import { restartMic } from '@/lib/audioSession';
import { reportError } from '@/lib/errorReport';

import { AGORA_APP_ID } from './config';
import { liveError } from './errors';
import { endMoments, nativePath, newRecordingFile } from './liveRecording';
import type { SpeakingStore } from './speakingStore';

// One audio-only Agora session for a live room (client note 4: no camera).
// Port of the session half of web/js/agora.js (startHost / startViewer) for
// react-native-agora:
//   - channel = the live_streams id, profile LiveBroadcasting;
//   - the uid is fixed BEFORE the token is asked for (a token is bound to one
//     uid) and joined with that same uid;
//   - 'host' publishes the microphone, 'audience' only listens;
//   - video is disabled outright.
//
// The role can change while joined (a viewer brought on stage, client note 6):
// the hook asks for a token of the new role, renews it and switches with
// setClientRole. Dropping to audience happens at once, before the new token
// arrives, because the publisher token still in hand stays valid until it
// expires.
//
// The engine is created on mount and ALWAYS left and released on unmount or
// when channel / uid / enabled change. Event handlers are unregistered first,
// so nothing calls into an unmounted screen.

export type AgoraStatus = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'error';

type Options = {
  channel: string | null;
  uid: number | null;
  role: AgoraRole;
  enabled: boolean;
  speaking: SpeakingStore;
  /**
   * The "Leave" button of the ongoing "You're live" notification (Android
   * foreground service, shown while this phone publishes). No button
   * without it; tapping the notification still brings the room back.
   */
  onLeave?: () => void;
  /**
   * The live's HOST records it on their phone (everyone on stage, mixed) so
   * they can trim a one-minute highlight afterwards (0167, liveRecording.ts).
   * The live id; null for guests, listeners, calls and walkie-talkie.
   */
  recordLiveId?: string | null;
};

// Volume is 0-255. Below this is breathing and room noise.
const SPEAKING_VOLUME = 18;

// The microphone failing on its own (iOS took the audio session away) is
// restarted this many times per room, a little apart, then reported.
const MIC_RESTARTS = 3;
const MIC_RESTART_GAP_MS = 1500;

async function micAllowed(): Promise<boolean> {
  try {
    const now = await getRecordingPermissionsAsync();
    if (now.granted) return true;
    if (!now.canAskAgain) return false;
    return (await requestRecordingPermissionsAsync()).granted;
  } catch {
    // No permission module (should not happen in a dev build): let Agora ask.
    return true;
  }
}

export function useAgoraAudio({ channel, uid, role, enabled, speaking, onLeave, recordLiveId }: Options) {
  const [status, setStatus] = useState<AgoraStatus>('idle');
  const [error, setError] = useState<ErrorMsg>(null);
  const [muted, setMutedState] = useState(false);
  const [activeRole, setActiveRole] = useState<AgoraRole | null>(null);
  const [remoteCount, setRemoteCount] = useState(0);
  // Agora uids of speakers who muted their own mic, so every listener sees
  // the muted badge, not only the person who muted (client, 3 Dec 2026).
  const [remoteMuted, setRemoteMuted] = useState<number[]>([]);
  // Waiting for a call to stop holding the engine, and bumped to try
  // joining again once it has (kept apart from the error, which can be
  // dismissed while still waiting).
  const [engineWait, setEngineWait] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const engineRef = useRef<IRtcEngine | null>(null);
  const joinedRole = useRef<AgoraRole | null>(null);
  const wantedRole = useRef<AgoraRole>(role);
  const switchSeq = useRef(0);
  // Pause / resume the highlight recording from outside the engine effect
  // (End live stops it at the tap, not when the server answers).
  const recordingCtl = useRef<{ stop: () => void; resume: () => void }>({ stop: () => {}, resume: () => {} });
  // Declared before the lifecycle effect, so a join reads the current role.
  useEffect(() => {
    wantedRole.current = role;
  }, [role]);

  // ---------- lifecycle ----------
  useEffect(() => {
    if (!enabled || !channel || !uid) return;
    let cancelled = false;
    const recordLive = recordLiveId ?? null;
    const seqRef = switchSeq;
    let engine: IRtcEngine;
    // A call (or another room) already has the one shared engine. Setting it
    // up again here would take it over: the call's microphone goes silent
    // while its screen still says connected, and leaving the room would
    // release the engine under the call. Wait for it instead (see below).
    if (agoraBusy()) {
      void Promise.resolve().then(() => {
        if (cancelled) return;
        setStatus('error');
        setError({ key: 'live.errors.agora_busy' });
        setEngineWait(true);
      });
      return () => {
        cancelled = true;
      };
    }
    // Stops a running walkie-talkie first: the engine is one shared object.
    const releaseClaim = claimAgora('live') ?? (() => {});
    try {
      engine = createAgoraRtcEngine();
      const rc = engine.initialize({
        appId: AGORA_APP_ID,
        channelProfile: ChannelProfileType.ChannelProfileLiveBroadcasting,
        audioScenario: AudioScenarioType.AudioScenarioChatroom,
      });
      if (rc < 0) throw new ApiError('agora_not_installed', `initialize ${rc}`);
    } catch (e) {
      // No native module (Expo Go, or a build without react-native-agora).
      console.warn('agora init:', (e as Error)?.message);
      void Promise.resolve().then(() => {
        if (cancelled) return;
        setStatus('error');
        setError({ key: 'live.errors.agora_not_installed' });
      });
      return () => {
        cancelled = true;
        releaseClaim();
      };
    }
    engineRef.current = engine;

    // The SDK reports the local speaker (uid 0) and remote speakers in two
    // separate callbacks, so the two halves are kept apart and merged.
    let localSpeaking = false;
    let remoteSpeaking: number[] = [];
    const remotes = new Set<number>();
    const publishSpeaking = () => speaking.set(localSpeaking ? [...remoteSpeaking, uid] : remoteSpeaking);

    // Highlight recording (host only). Started once the channel is joined;
    // a reconnect does not restart it. A failure only costs the highlight.
    // Once the host taps End live it stays stopped (held), unless ending
    // fails and the live carries on.
    let recording = false;
    let held = false;
    const startRecording = () => {
      if (held || recording || !recordLive || joinedRole.current !== 'host') return;
      try {
        const rc = engine.startAudioRecording({
          filePath: nativePath(newRecordingFile(recordLive)),
          encode: true,
          sampleRate: 32000,
          fileRecordingType: AudioFileRecordingType.AudioFileRecordingMixed,
          quality: AudioRecordingQualityType.AudioRecordingQualityMedium,
          recordingChannel: 1,
        });
        recording = rc >= 0;
        if (rc < 0) {
          endMoments();
          console.warn('live recording: start', rc);
        }
      } catch (e) {
        endMoments();
        console.warn('live recording:', (e as Error)?.message);
      }
    };

    const stopRecording = () => {
      held = true;
      if (!recording) return;
      recording = false;
      try {
        engine.stopAudioRecording();
      } catch {}
      endMoments();
    };
    recordingCtl.current = {
      stop: stopRecording,
      // Ending failed: carry on recording, as a new part of the same live.
      resume: () => {
        held = false;
        startRecording();
      },
    };

    const renew = (forRole: AgoraRole) => {
      fetchAgoraToken(channel, uid, forRole)
        .then((t) => {
          if (!cancelled && engineRef.current === engine) engine.renewToken(t.token);
        })
        .catch((e) => console.warn('agora renew:', (e as Error)?.message));
    };

    // Ejected because the same account joined elsewhere: the Failed state
    // that follows must not overwrite that explanation.
    let kicked = false;
    let micRestarts = 0;
    let lastMicRestart = 0;
    const markMuted = (remoteUid: number, isMuted: boolean) =>
      setRemoteMuted((list) => {
        const has = list.includes(remoteUid);
        if (isMuted === has) return list;
        return isMuted ? [...list, remoteUid] : list.filter((u) => u !== remoteUid);
      });
    const handler: IRtcEngineEventHandler = {
      onJoinChannelSuccess: () => {
        if (cancelled) return;
        setStatus('connected');
        startRecording();
      },
      onConnectionStateChanged: (_c, state, reason) => {
        if (cancelled || kicked) return;
        if (reason === ConnectionChangedReasonType.ConnectionChangedSameUidLogin) {
          kicked = true;
          setStatus('error');
          setError({ key: 'live.errors.same_uid_login' });
          return;
        }
        if (state === ConnectionStateType.ConnectionStateReconnecting) setStatus('reconnecting');
        else if (state === ConnectionStateType.ConnectionStateConnected) setStatus('connected');
        else if (state === ConnectionStateType.ConnectionStateFailed) {
          setStatus('error');
          setError({ key: 'live.errors.agora_join_failed' });
        }
      },
      onUserJoined: (_c, remoteUid) => {
        remotes.add(remoteUid);
        if (!cancelled) setRemoteCount(remotes.size);
      },
      onUserMuteAudio: (_c, remoteUid, isMuted) => {
        if (!cancelled) markMuted(remoteUid, isMuted);
      },
      onRemoteAudioStateChanged: (_c, remoteUid, _state, reason) => {
        if (cancelled) return;
        if (reason === RemoteAudioStateReason.RemoteAudioReasonRemoteMuted) markMuted(remoteUid, true);
        else if (reason === RemoteAudioStateReason.RemoteAudioReasonRemoteUnmuted) markMuted(remoteUid, false);
      },
      onUserOffline: (_c, remoteUid) => {
        if (!cancelled) markMuted(remoteUid, false);
        remotes.delete(remoteUid);
        remoteSpeaking = remoteSpeaking.filter((u) => u !== remoteUid);
        publishSpeaking();
        if (!cancelled) setRemoteCount(remotes.size);
      },
      onAudioVolumeIndication: (_c, speakers) => {
        if (cancelled) return;
        const isLocalReport = speakers.length === 1 && (speakers[0]?.uid ?? -1) === 0;
        if (isLocalReport) {
          const s = speakers[0]!;
          localSpeaking = joinedRole.current === 'host' && ((s.vad ?? 0) === 1 || (s.volume ?? 0) > SPEAKING_VOLUME);
        } else {
          remoteSpeaking = speakers
            .filter((s) => s.uid && (s.volume ?? 0) > SPEAKING_VOLUME)
            .map((s) => s.uid as number);
        }
        publishSpeaking();
      },
      // The microphone stopped by itself (iOS took the audio session away,
      // e.g. other audio in the app, or a route change). Without this the
      // speaker's mic stays dead while the button still says unmuted.
      onLocalAudioStateChanged: (_c, state, reason) => {
        if (cancelled || joinedRole.current !== 'host' || state !== LocalAudioStreamState.LocalAudioStreamStateFailed) return;
        void reportError('handled', new Error(`live mic failed: reason ${reason}`), true, 'live');
        if (reason === LocalAudioStreamReason.LocalAudioStreamReasonDeviceNoPermission) {
          setError({ key: 'live.errors.mic_denied' });
          return;
        }
        const now = Date.now();
        if (micRestarts >= MIC_RESTARTS || now - lastMicRestart < MIC_RESTART_GAP_MS) {
          if (micRestarts >= MIC_RESTARTS) setError({ key: 'live.errors.mic_failed' });
          return;
        }
        micRestarts++;
        lastMicRestart = now;
        // Not from inside the engine's own callback.
        setTimeout(() => {
          if (!cancelled && engineRef.current === engine) restartMic(engine);
        }, 0);
      },
      onTokenPrivilegeWillExpire: () => {
        if (joinedRole.current) renew(joinedRole.current);
      },
      onRequestToken: () => {
        if (joinedRole.current) renew(joinedRole.current);
      },
      onError: (err) => {
        if (err === ErrorCodeType.ErrTokenExpired || err === ErrorCodeType.ErrInvalidToken) {
          if (joinedRole.current) renew(joinedRole.current);
        }
      },
    };
    engine.registerEventHandler(handler);
    engine.enableAudio();
    engine.disableVideo();
    engine.setAudioProfile(AudioProfileType.AudioProfileDefault, AudioScenarioType.AudioScenarioChatroom);
    engine.setDefaultAudioRouteToSpeakerphone(true);
    engine.enableAudioVolumeIndication(350, 3, true);

    (async () => {
      setStatus('connecting');
      setError(null);
      let joinAs = wantedRole.current;
      if (joinAs === 'host' && !(await micAllowed())) {
        if (cancelled) return;
        setError({ key: 'live.errors.mic_denied' });
        joinAs = 'audience';
      }
      const tok = await fetchAgoraToken(channel, uid, joinAs);
      if (cancelled) return;
      // agora-token signs for the account's own uid (agoraUidFor, same hash);
      // join with the uid the token was signed for.
      const rc = engine.joinChannel(tok.token, channel, tok.uid || uid, {
        channelProfile: ChannelProfileType.ChannelProfileLiveBroadcasting,
        clientRoleType: joinAs === 'host' ? ClientRoleType.ClientRoleBroadcaster : ClientRoleType.ClientRoleAudience,
        audienceLatencyLevel: AudienceLatencyLevelType.AudienceLatencyLevelLowLatency,
        publishMicrophoneTrack: joinAs === 'host',
        publishCameraTrack: false,
        autoSubscribeAudio: true,
        autoSubscribeVideo: false,
      });
      if (rc < 0) throw new ApiError('agora_join_failed', `joinChannel ${rc}`);
      joinedRole.current = joinAs;
      setActiveRole(joinAs);
    })().catch((e) => {
      if (cancelled) return;
      console.warn('agora join:', (e as Error)?.message);
      setStatus('error');
      setError(liveError(e, 'live.errors.agora_join_failed'));
    });

    return () => {
      cancelled = true;
      seqRef.current++;
      recordingCtl.current = { stop: () => {}, resume: () => {} };
      try {
        engine.unregisterEventHandler(handler);
        setRemoteMuted([]);
      } catch {}
      if (recording) {
        try {
          engine.stopAudioRecording();
        } catch {}
        endMoments();
      }
      try {
        engine.leaveChannel();
      } catch {}
      try {
        engine.release();
      } catch {}
      releaseClaim();
      engineRef.current = null;
      joinedRole.current = null;
      speaking.set([]);
      setActiveRole(null);
      setRemoteCount(0);
      setMutedState(false);
      setStatus('idle');
    };
  }, [channel, uid, enabled, speaking, recordLiveId, attempt]);

  // Joined while a call held the engine: try again once it is free, so the
  // room's audio starts by itself when the call ends.
  useEffect(() => {
    if (!engineWait) return;
    const timer = setInterval(() => {
      if (agoraBusy()) return;
      setEngineWait(false);
      setError((e) => (e?.key === 'live.errors.agora_busy' ? null : e));
      setAttempt((n) => n + 1);
    }, 2000);
    return () => clearInterval(timer);
  }, [engineWait]);

  // ---------- role switching (guests, client note 6) ----------
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || !channel || !uid) return;
    if (status !== 'connected' && status !== 'reconnecting') return;
    if (joinedRole.current === null || joinedRole.current === role) return;
    const seq = ++switchSeq.current;

    if (role === 'audience') {
      // At once: stop publishing before anything else. The publisher token
      // still in hand stays valid until it expires.
      try {
        engine.updateChannelMediaOptions({
          publishMicrophoneTrack: false,
          clientRoleType: ClientRoleType.ClientRoleAudience,
        });
        engine.setClientRole(ClientRoleType.ClientRoleAudience, {
          audienceLatencyLevel: AudienceLatencyLevelType.AudienceLatencyLevelLowLatency,
        });
      } catch {}
      joinedRole.current = 'audience';
      void (async () => {
        setActiveRole('audience');
        setMutedState(false);
        try {
          const t = await fetchAgoraToken(channel, uid, 'audience');
          if (seq === switchSeq.current && engineRef.current === engine) engine.renewToken(t.token);
        } catch {}
      })();
      return;
    }

    void (async () => {
      if (!(await micAllowed())) throw new ApiError('mic_denied');
      const tok = await fetchAgoraToken(channel, uid, 'host');
      if (seq !== switchSeq.current || engineRef.current !== engine) return;
      engine.renewToken(tok.token);
      engine.setClientRole(ClientRoleType.ClientRoleBroadcaster);
      engine.updateChannelMediaOptions({
        token: tok.token,
        clientRoleType: ClientRoleType.ClientRoleBroadcaster,
        publishMicrophoneTrack: true,
      });
      engine.muteLocalAudioStream(false);
      joinedRole.current = 'host';
      setActiveRole('host');
      setMutedState(false);
    })().catch((e) => {
      if (seq !== switchSeq.current) return;
      console.warn('agora role switch:', (e as Error)?.message);
      setError(liveError(e, 'live.errors.agora_join_failed'));
    });
  }, [role, status, channel, uid]);

  const setMuted = useCallback((next: boolean) => {
    const engine = engineRef.current;
    if (!engine || joinedRole.current !== 'host') return;
    // Unmuting also reopens the capture device, so turning the mic off and
    // on is a way back when iOS stopped it without telling the engine.
    if (!next) restartMic(engine);
    engine.muteLocalAudioStream(next);
    setMutedState(next);
  }, []);

  const clearError = useCallback(() => setError(null), []);

  // While this phone publishes (host, or a guest on stage) the microphone
  // must survive the app being minimised: Android 14+ foreground service.
  const onLeaveRef = useRef(onLeave);
  useEffect(() => {
    onLeaveRef.current = onLeave;
  }, [onLeave]);
  const hasLeave = !!onLeave;
  const publishing = enabled && activeRole === 'host';
  useEffect(() => {
    if (!publishing) return;
    return startAudioForeground(
      'live',
      // Ending from the notification stops the highlight recording at once too.
      hasLeave
        ? {
            onEnd: () => {
              recordingCtl.current.stop();
              onLeaveRef.current?.();
            },
          }
        : {},
    );
  }, [publishing, hasLeave]);

  const stopRecording = useCallback(() => recordingCtl.current.stop(), []);
  const resumeRecording = useCallback(() => recordingCtl.current.resume(), []);

  return { status, error, clearError, muted, setMuted, activeRole, remoteCount, remoteMuted, stopRecording, resumeRecording };
}
