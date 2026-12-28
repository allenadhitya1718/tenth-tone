// Starting, running and ending live location (0175). The screens call
// startLive / endLive; liveTask.ts calls sendLiveFix and endLive from the
// background; useLiveLocationResume picks things up again when the app opens.
//
// Two ways it runs (LiveMode in liveState.ts):
//   background  expo-location's background updates: an Android foreground
//               service with its notification, the blue location indicator
//               on iPhone. Needs the "Always" permission AND a build with the
//               native background config (app.json, 3 Dec 2026).
//   foreground  a plain position watch while FLYP is open. Used when either
//               is missing, so an older build (or a "While using" answer)
//               still shares live, honestly labelled "only while FLYP is open".
// Every native call is guarded: an old build lacking the background config
// throws a normal error here and falls back to foreground; it never crashes.
//
// Fixes go through update_my_location like the map's own (0105), so the
// sharing switch, visibility and blocks apply exactly as before.
//
// Safe for the headless runtime: no React, router or UI here.
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import { AppState, Platform, type NativeEventSubscription } from 'react-native';

import { ApiError } from '@/api/client';
import {
  startLiveLocation,
  stopLiveLocation,
  stopSharingLocation,
  upsertLocation,
  type LiveMinutes,
} from '@/api/location';
import { largeSecureStorage } from '@/lib/secureStorage';
import { AUTH_STORAGE_KEY } from '@/lib/supabase';

import { distanceMeters, type LatLng } from '../distance';
import { LIVE_TASK, liveEnded, loadLiveState, saveLiveState, type LiveMode, type LiveState } from './liveState';

// Sending rules while live: at most one fix every 5 s, as soon as the person
// has moved 8 m, and one a minute even when standing still, so friends can
// tell the share is alive ("updated now"). It was 15 s and 25 m; the client
// asked for the point to be seen moving (28 Dec 2026). Standing still still
// costs one fix a minute.
const SEND_MIN_GAP_MS = 5_000;
const SEND_MOVED_M = 8;
const SEND_HEARTBEAT_MS = 60_000;

const NOTIFICATION_COLOR = '#1E56D6';

let lastSent: { at: number; p: LatLng } | null = null;

// ---------- Sending ----------

export type FixResult = 'sent' | 'skipped' | 'stopped';

/** Sends one fix if the throttle allows it. Ends live when the server says
 * sharing is off or the person is signed out. */
export async function sendLiveFix(loc: Location.LocationObject): Promise<FixResult> {
  const now = Date.now();
  const p = { latitude: loc.coords.latitude, longitude: loc.coords.longitude };
  if (lastSent) {
    const gap = now - lastSent.at;
    if (gap < SEND_MIN_GAP_MS) return 'skipped';
    if (gap < SEND_HEARTBEAT_MS && distanceMeters(lastSent.p, p) < SEND_MOVED_M) return 'skipped';
  }
  lastSent = { at: now, p };
  try {
    const stored = await upsertLocation({ lat: p.latitude, lng: p.longitude, accuracy: loc.coords.accuracy ?? null });
    if (stored) return 'sent';
    // Sharing was switched off (here, on another phone, or by the server):
    // nothing left to update, so stop the GPS too.
    await endLive({ tellServer: false });
    return 'stopped';
  } catch (e) {
    if (e instanceof ApiError && e.code === 'not_signed_in') {
      await endLive({ tellServer: false });
      return 'stopped';
    }
    // A dropped connection: try again with the next fix.
    lastSent = null;
    console.warn('live location fix:', (e as Error)?.message);
    return 'skipped';
  }
}

// ---------- Background updates ----------

/** Whether this build can share in the background at all (native config). */
export async function backgroundSupported(): Promise<boolean> {
  if (Platform.OS !== 'ios' && Platform.OS !== 'android') return false;
  try {
    if (!(await TaskManager.isAvailableAsync())) return false;
    if (!TaskManager.isTaskDefined(LIVE_TASK)) return false;
    // iPhone: false unless Info.plist lists the 'location' background mode.
    // Android has no such flag; a build without the manifest entries throws
    // when the permission is requested or the updates start (caught below).
    if (Platform.OS === 'ios') return !!(await Location.getProviderStatusAsync()).backgroundModeEnabled;
    return true;
  } catch {
    return false;
  }
}

export type AlwaysPermission = 'granted' | 'ask' | 'blocked';

export async function alwaysPermission(): Promise<AlwaysPermission> {
  try {
    const p = await Location.getBackgroundPermissionsAsync();
    if (p.granted) return 'granted';
    return p.canAskAgain ? 'ask' : 'blocked';
  } catch {
    return 'blocked';
  }
}

/** Shows the system's "Always" / "Allow all the time" step. */
export async function requestAlwaysPermission(): Promise<boolean> {
  try {
    return (await Location.requestBackgroundPermissionsAsync()).granted;
  } catch (e) {
    // An Android build without ACCESS_BACKGROUND_LOCATION in its manifest.
    console.warn('background location permission:', (e as Error)?.message);
    return false;
  }
}

async function startBackgroundUpdates(state: LiveState): Promise<boolean> {
  try {
    if (await Location.hasStartedLocationUpdatesAsync(LIVE_TASK)) return true;
    await Location.startLocationUpdatesAsync(LIVE_TASK, {
      accuracy: Location.Accuracy.High,
      // Android: a fix every 5 s. iPhone: fixes are batched to JavaScript
      // every 5 s. No distance filter, so a person standing still is still
      // reported (sendLiveFix throttles) and the task can notice the end time.
      timeInterval: SEND_MIN_GAP_MS,
      distanceInterval: 0,
      deferredUpdatesInterval: SEND_MIN_GAP_MS,
      pausesUpdatesAutomatically: false,
      activityType: Location.ActivityType.Other,
      // The blue pill on iPhone: the person can always see it is on.
      showsBackgroundLocationIndicator: true,
      foregroundService: {
        notificationTitle: state.title,
        notificationBody: state.body,
        notificationColor: NOTIFICATION_COLOR,
        // Keeps going if FLYP is swiped away; it ends by time or Stop.
        killServiceOnDestroy: false,
      },
    });
    return true;
  } catch (e) {
    console.warn('live location (background):', (e as Error)?.message);
    return false;
  }
}

async function stopBackgroundUpdates() {
  try {
    if (await Location.hasStartedLocationUpdatesAsync(LIVE_TASK)) await Location.stopLocationUpdatesAsync(LIVE_TASK);
  } catch (e) {
    console.warn('live location stop:', (e as Error)?.message);
  }
}

// ---------- Foreground fallback ----------

let watch: Location.LocationSubscription | null = null;
let watchStarting = false;

async function startForegroundWatch() {
  if (watch || watchStarting) return;
  watchStarting = true;
  try {
    const s = await Location.watchPositionAsync(
      { accuracy: Location.Accuracy.High, timeInterval: SEND_MIN_GAP_MS, distanceInterval: 0 },
      (loc) => {
        void (async () => {
          if (liveEnded(await loadLiveState())) await endLive();
          else await sendLiveFix(loc);
        })();
      },
      (reason) => console.warn('live location watch:', reason),
    );
    // Ended while the watch was starting.
    if (liveEnded(await loadLiveState())) s.remove();
    else watch = s;
  } catch (e) {
    console.warn('live location watch:', (e as Error)?.message);
  } finally {
    watchStarting = false;
  }
}

function stopForegroundWatch() {
  watch?.remove();
  watch = null;
}

// ---------- Ending on time while the app is open ----------

let endTimer: ReturnType<typeof setTimeout> | null = null;
let appStateSub: NativeEventSubscription | null = null;

function armEndTimer(state: LiveState) {
  if (endTimer) clearTimeout(endTimer);
  // Timers do not run while the app is suspended; resumeLive covers that.
  const ms = Math.max(0, new Date(state.until).getTime() - Date.now());
  endTimer = setTimeout(() => void endLive(), Math.min(ms, 2 ** 31 - 1));
  if (!appStateSub) {
    appStateSub = AppState.addEventListener('change', (s) => {
      if (s === 'active') void resumeLive();
    });
  }
}

function disarmEndTimer() {
  if (endTimer) clearTimeout(endTimer);
  endTimer = null;
  appStateSub?.remove();
  appStateSub = null;
}

// ---------- Public ----------

export type StartLiveOptions = {
  minutes: LiveMinutes;
  /** Ask for background updates; false shares only while the app is open. */
  background: boolean;
  restoreSharingOff: boolean;
  /** The Android notification, translated by the caller. */
  title: string;
  body: (until: Date) => string;
};

/** Starts live location on the server, then on this phone. Returns how it
 * ended up running (background can fall back to foreground). */
export async function startLive(o: StartLiveOptions): Promise<{ until: string; mode: LiveMode }> {
  const until = await startLiveLocation(o.minutes);
  // Readable when the phone is locked from now on (see secureStorage.ts).
  await largeSecureStorage.keepReadableWhenLocked(AUTH_STORAGE_KEY);
  const state: LiveState = {
    until,
    mode: o.background ? 'background' : 'foreground',
    restoreSharingOff: o.restoreSharingOff,
    title: o.title,
    body: o.body(new Date(until)),
  };
  lastSent = null;
  await saveLiveState(state);
  if (state.mode === 'background' && !(await startBackgroundUpdates(state))) {
    state.mode = 'foreground';
    await saveLiveState({ ...state });
  }
  if (state.mode === 'foreground') await startForegroundWatch();
  else stopForegroundWatch();
  armEndTimer(state);
  return { until, mode: state.mode };
}

let ending: Promise<void> | null = null;

/** Ends live location: GPS off, saved state gone, server told (unless it
 * already knows), and sharing switched off again if live turned it on. */
export function endLive({ tellServer = true }: { tellServer?: boolean } = {}): Promise<void> {
  if (ending) return ending;
  ending = (async () => {
    const state = await loadLiveState();
    disarmEndTimer();
    stopForegroundWatch();
    await stopBackgroundUpdates();
    await saveLiveState(null);
    lastSent = null;
    try {
      if (state?.restoreSharingOff) await stopSharingLocation();
      else if (tellServer) await stopLiveLocation();
    } catch (e) {
      // The badge still ends by itself at live_until.
      console.warn('live location end:', (e as Error)?.message);
    }
  })().finally(() => {
    ending = null;
  });
  return ending;
}

/** On app start and every return to the app: end an expired share, or make
 * sure the running one is still running. */
export async function resumeLive(): Promise<void> {
  const state = await loadLiveState();
  if (!state) return;
  if (liveEnded(state)) {
    await endLive();
    return;
  }
  if (state.mode === 'background') {
    // Restarted if iOS or a battery saver stopped it; foreground if it cannot.
    if (!(await startBackgroundUpdates(state))) {
      await saveLiveState({ ...state, mode: 'foreground' });
      await startForegroundWatch();
    }
  } else {
    await startForegroundWatch();
  }
  armEndTimer(state);
}

/** Signed out: stop on this phone only (the session is already gone). */
export async function dropLiveOnSignOut(): Promise<void> {
  if (!(await loadLiveState())) return;
  disarmEndTimer();
  stopForegroundWatch();
  await stopBackgroundUpdates();
  await saveLiveState(null);
}
