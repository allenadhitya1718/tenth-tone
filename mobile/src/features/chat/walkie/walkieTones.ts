import { Asset } from 'expo-asset';
import type { IRtcEngine } from 'react-native-agora';

// Walkie-talkie start / end tones (client request, item 1b): a rising chirp
// when a talk starts and a falling "roger beep" when it ends, for the talker
// and for everyone listening. assets/sounds/walkie_start.wav, walkie_end.wav.
//
// They are played by the walkie's own Agora engine (playEffect, publish
// false), NOT by expo-audio:
//   - the tone is mixed into Agora's own playback, so it follows the walkie's
//     route (speaker, headphones, Bluetooth) and volume;
//   - nothing touches the audio session. An expo-audio player that finishes
//     deactivates the iPhone's session ~100 ms later (expo-audio
//     AudioModule.swift onPlaybackComplete -> deactivateSession; see
//     lib/audioSession.ts), which would cut the walkie's audio after every
//     beep. Inside iOS Push to Talk, Agora is told to leave the session alone
//     (usePttListener) and its effect player still plays in it;
//   - publish: false, so the tone is only heard on this phone and never sent
//     into the channel (the talker's echo cancelling removes what the
//     microphone picks up from the speaker).

export type WalkieTone = 'start' | 'end';

const TONES: Record<WalkieTone, { id: number; module: number }> = {
  start: { id: 7101, module: require('../../../../assets/sounds/walkie_start.wav') as number },
  end: { id: 7102, module: require('../../../../assets/sounds/walkie_end.wav') as number },
};
// 0-100; the files themselves are already soft.
const GAIN = 70;
// A transmission that ends this soon after it was heard to start is a
// flicker of the signals, not a talk: the end tone waits this long.
export const TONE_END_DEBOUNCE_MS = 450;

const paths: Partial<Record<WalkieTone, Promise<string | null>>> = {};

function pathOf(tone: WalkieTone): Promise<string | null> {
  const known = paths[tone];
  if (known) return known;
  const p = (async () => {
    try {
      const asset = Asset.fromModule(TONES[tone].module);
      if (!asset.localUri) await asset.downloadAsync();
      const uri = asset.localUri ?? asset.uri;
      if (!uri) return null;
      // Agora wants an absolute path on iOS (a file URL is not accepted).
      return uri.startsWith('file://') ? decodeURI(uri.slice('file://'.length)) : uri;
    } catch (e) {
      console.warn('walkie tone:', (e as Error)?.message);
      return null;
    }
  })();
  paths[tone] = p;
  // A failed copy may work next time.
  void p.then((v) => {
    if (!v && paths[tone] === p) delete paths[tone];
  });
  return p;
}

/** Copies both tones to local files, so the first beep is not late. */
export function prepareWalkieTones(): void {
  void pathOf('start');
  void pathOf('end');
}

/**
 * Plays a tone on this phone only, through `engine`. `alive` is checked once
 * the file is ready, so a tone never plays on an engine that was released.
 */
export function playWalkieTone(engine: IRtcEngine | null, tone: WalkieTone, alive?: () => boolean): void {
  if (!engine) return;
  void pathOf(tone).then((path) => {
    if (!path || (alive && !alive())) return;
    const { id } = TONES[tone];
    try {
      // The other tone may still be ringing out (a very short press).
      engine.stopEffect(TONES[tone === 'start' ? 'end' : 'start'].id);
      engine.stopEffect(id);
      engine.playEffect(id, path, 0, 1.0, 0.0, GAIN, false, 0);
    } catch {}
  });
}

/**
 * Start / end tones for listeners, driven by "is anyone else talking".
 * The start tone plays as soon as somebody is on air; the end tone only once
 * nobody has been for TONE_END_DEBOUNCE_MS, so a hand-over or a signal
 * flicker does not chatter. Used by the background listeners, which are not
 * React; useWalkie does the same with an effect.
 */
export function createToneGate(play: (tone: WalkieTone) => void) {
  let onAir = false;
  let endTimer: ReturnType<typeof setTimeout> | null = null;
  const clear = () => {
    if (endTimer) clearTimeout(endTimer);
    endTimer = null;
  };
  return {
    set(talking: boolean) {
      if (talking) {
        clear();
        if (!onAir) {
          onAir = true;
          play('start');
        }
        return;
      }
      if (!onAir || endTimer) return;
      endTimer = setTimeout(() => {
        endTimer = null;
        onAir = false;
        play('end');
      }, TONE_END_DEBOUNCE_MS);
    },
    /** Stops without a tone (the listener is going away). */
    reset() {
      clear();
      onAir = false;
    },
  };
}
