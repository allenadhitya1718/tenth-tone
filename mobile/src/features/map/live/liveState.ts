// Live location on this phone: is it on, until when, and how it is running.
// Saved to AsyncStorage because the background task (liveTask.ts) runs when
// the screens are gone, sometimes in a fresh JavaScript runtime started by
// the system, and needs to know when to stop and what the Android
// notification says (it cannot use the i18n hooks, so the screen that starts
// live location saves the translated text here).
//
// Safe for the headless runtime: no React, router or UI here.
import AsyncStorage from '@react-native-async-storage/async-storage';

/** The expo-task-manager task that receives background fixes. */
export const LIVE_TASK = 'flyp-live-location';

const KEY = 'tt-live-location';

export type LiveMode =
  // Fixes keep coming with the app closed or the phone locked.
  | 'background'
  // No "Always" permission, or a build without background location: the pin
  // moves only while FLYP is open.
  | 'foreground';

export type LiveState = {
  /** When it ends (ISO), as the server stored it. */
  until: string;
  mode: LiveMode;
  /** Sharing was off before live started, so it is switched off again at the end. */
  restoreSharingOff: boolean;
  /** The Android notification, already in the person's language. */
  title: string;
  body: string;
};

let current: LiveState | null = null;
let loaded = false;
const listeners = new Set<() => void>();

function emit() {
  for (const l of listeners) l();
}

function isState(v: unknown): v is LiveState {
  const s = v as LiveState | null;
  return !!s && typeof s.until === 'string' && (s.mode === 'background' || s.mode === 'foreground');
}

/** Reads the saved state once per runtime; later calls use memory. */
export async function loadLiveState(): Promise<LiveState | null> {
  if (loaded) return current;
  try {
    const raw = await AsyncStorage.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    current = isState(parsed) ? parsed : null;
  } catch {
    current = null;
  }
  loaded = true;
  emit();
  return current;
}

export async function saveLiveState(state: LiveState | null): Promise<void> {
  current = state;
  loaded = true;
  emit();
  try {
    if (state) await AsyncStorage.setItem(KEY, JSON.stringify(state));
    else await AsyncStorage.removeItem(KEY);
  } catch (e) {
    console.warn('live location state:', (e as Error)?.message);
  }
}

/** For useSyncExternalStore: the state in memory (null until loaded). */
export function getLiveSnapshot(): LiveState | null {
  return current;
}

export function subscribeLive(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function liveEnded(state: LiveState | null, now = Date.now()): boolean {
  return !state || new Date(state.until).getTime() <= now;
}
