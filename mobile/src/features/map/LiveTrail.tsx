import { memo, useEffect, useRef, useState } from 'react';
import { Polyline } from 'react-native-maps';

import type { LatLng } from './geo';
import { useGlide } from './useGlide';

const MAX_POINTS = 300;

// The path someone sharing live has travelled since this map was opened. It
// ends at their gliding pin (same glide, so the two stay together). Kept in
// memory on this phone only and gone when the map closes: FLYP stores no
// movement history (privacy policy, "Location in detail").
export const LiveTrail = memo(function LiveTrail({ coordinate, color }: { coordinate: LatLng; color: string }) {
  const { latitude, longitude } = coordinate;
  const head = useGlide(coordinate);
  const [past, setPast] = useState<LatLng[]>([]);
  const last = useRef<LatLng | null>(null);

  useEffect(() => {
    const before = last.current;
    last.current = { latitude, longitude };
    if (before) setPast((p) => [...p, before].slice(-MAX_POINTS));
  }, [latitude, longitude]);

  if (!past.length) return null;
  return <Polyline coordinates={[...past, head]} strokeColor={color} strokeWidth={5} lineCap="round" lineJoin="round" zIndex={5} />;
});
