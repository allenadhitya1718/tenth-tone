import { useEffect, useRef, useState } from 'react';

import { distanceMeters, type LatLng } from './geo';

// Client, 28 Dec 2026: "live tracking on the map for the moving point". Fixes
// arrive a few seconds apart, so a pin set straight to each one jumps. This
// moves it there smoothly instead: each glide lasts about as long as the gap
// since the previous fix, so someone driving looks like they never stop.
const STEP_MS = 80;
const MIN_MS = 700;
const MAX_MS = 6_000;
// Nothing to see below this; above it, it is a new place, not a movement.
const SNAP_BELOW_M = 1;
const SNAP_ABOVE_M = 3_000;

/** How long to take to reach a fix that came `gapMs` after the last one. */
export const glideMs = (gapMs: number) => Math.min(MAX_MS, Math.max(MIN_MS, gapMs));

export function useGlide(target: LatLng): LatLng {
  const { latitude, longitude } = target;
  const [pos, setPos] = useState<LatLng>({ latitude, longitude });
  const at = useRef<LatLng>({ latitude, longitude });
  const lastFix = useRef(0);

  useEffect(() => {
    const now = Date.now();
    const ms = glideMs(now - lastFix.current);
    lastFix.current = now;
    const from = at.current;
    const to = { latitude, longitude };
    const moved = distanceMeters(from, to);
    const put = (p: LatLng) => {
      at.current = p;
      setPos(p);
    };
    if (moved < SNAP_BELOW_M) return;
    if (moved > SNAP_ABOVE_M) {
      put(to);
      return;
    }
    const id = setInterval(() => {
      const k = Math.min(1, (Date.now() - now) / ms);
      put({
        latitude: from.latitude + (to.latitude - from.latitude) * k,
        longitude: from.longitude + (to.longitude - from.longitude) * k,
      });
      if (k >= 1) clearInterval(id);
    }, STEP_MS);
    return () => clearInterval(id);
  }, [latitude, longitude]);

  return pos;
}

/** Paces something else (the camera) with the pin: how long its next move
 *  should take, from the time since the last call. */
export function glidePace(last: { current: number }): number {
  const now = Date.now();
  const ms = glideMs(now - last.current);
  last.current = now;
  return ms;
}
