import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { isLiveUntil, locationKeys, type LocationSettings } from '@/api/location';

import { endLive } from './liveControl';
import { getLiveSnapshot, loadLiveState, subscribeLive, type LiveMode, type LiveState } from './liveState';

export type MyLive = {
  until: string;
  // null: live on the server but not run by this phone (another phone, or
  // a reinstall). Stop still works.
  mode: LiveMode | null;
};

/** Whether this phone is sharing live now, for the ways into the map: the
 * person must see it is on after leaving the map too. */
export function useAmLive(): boolean {
  const local = useSyncExternalStore(subscribeLive, getLiveSnapshot);
  useEffect(() => {
    void loadLiveState();
  }, []);
  return isLiveUntil(local?.until);
}

// My live location for the map: what this phone runs, else what the server
// says (live_until from the settings query). Ticks every 30 s so the time
// left stays current, and drops the banner the moment the period ends.
export function useLiveLocation(serverLiveUntil: string | null | undefined) {
  const qc = useQueryClient();
  const local = useSyncExternalStore(subscribeLive, getLiveSnapshot);
  useEffect(() => {
    void loadLiveState();
  }, []);

  const [now, setNow] = useState(() => Date.now());
  const until = local?.until ?? (isLiveUntil(serverLiveUntil, now) ? serverLiveUntil! : null);
  useEffect(() => {
    if (!until) return;
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, [until]);

  const live: MyLive | null = until && isLiveUntil(until, now) ? { until, mode: local?.mode ?? null } : null;

  // Ended on this phone (Stop, time up, sharing switched off, from any
  // screen or the background task): forget the server's live_until straight
  // away so the banner does not linger until the settings are read again.
  const prev = useRef<LiveState | null>(local);
  useEffect(() => {
    const ended = prev.current && !local;
    prev.current = local;
    if (!ended) return;
    qc.setQueryData<LocationSettings>(locationKeys.settings(), (old) => (old ? { ...old, live_until: null } : old));
    void qc.invalidateQueries({ queryKey: locationKeys.settings() });
    void qc.invalidateQueries({ queryKey: locationKeys.friends() });
  }, [local, qc]);

  const stop = useCallback(async () => {
    await endLive();
    // Live on the server only (mode null): nothing local changed above.
    qc.setQueryData<LocationSettings>(locationKeys.settings(), (old) => (old ? { ...old, live_until: null } : old));
    void qc.invalidateQueries({ queryKey: locationKeys.settings() });
  }, [qc]);

  return { live, now, stop };
}
