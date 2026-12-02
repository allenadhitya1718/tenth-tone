import { type AudioPlayer, setAudioModeAsync } from 'expo-audio';
import type { IRtcEngine } from 'react-native-agora';

import { otherAgoraSessionActive } from '@/features/call/agoraGuard';

// The iPhone has ONE audio session per app, shared by Agora (calls, live
// rooms, walkie-talkie) and expo-audio (voice notes, story songs, clips).
// expo-audio changes it under Agora's feet in two ways that cut the
// microphone of a running call or live stage:
//   - setAudioModeAsync({ allowsRecording: false }) switches the session to
//     playback only, so the microphone goes silent;
//   - pausing or finishing a player deactivates the whole session about
//     100 ms later (expo-audio ios/AudioModule.swift, deactivateSession),
//     which stops Agora's audio, both ways, until it is restarted. It does
//     this even for a player that was not playing, as long as expo-audio
//     itself switched the session on earlier (any voice note or song).
// So while Agora holds the session, expo-audio leaves it alone: no mode
// changes, no new playback or recording, and no pause of a silent player.

/** True while a call, a live room or walkie-talkie holds the microphone. */
export function voiceSessionActive(): boolean {
  return otherAgoraSessionActive();
}

/** Playback through the speaker. Skipped while Agora holds the session. */
export function setPlaybackMode(): Promise<void> {
  if (voiceSessionActive()) return Promise.resolve();
  return setAudioModeAsync({ playsInSilentMode: true, allowsRecording: false }).catch(() => {});
}

/**
 * Pause that leaves a call alone. Outside a call it is a plain pause. During
 * one, only a player that is playing (or loading to play) is paused: a pause
 * of an idle player would still deactivate the session under the call.
 */
export function pauseIfPlaying(player: AudioPlayer) {
  try {
    if (!voiceSessionActive() || player.playing || (player.isLoaded && player.isBuffering)) player.pause();
  } catch {}
}

/**
 * Closes and reopens Agora's capture device: what brings the microphone back
 * after iOS stopped it under the engine (the engine does not always notice).
 */
export function restartMic(engine: IRtcEngine) {
  try {
    engine.enableLocalAudio(false);
    engine.enableLocalAudio(true);
  } catch {}
}
