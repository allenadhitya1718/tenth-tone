import { Ionicons } from '@expo/vector-icons';
import { memo, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Image, StyleSheet, View } from 'react-native';
import { Marker } from 'react-native-maps';

import type { MapPlace } from '@/api/places';

export const isImage = (u: string | null) => !!u && !/\.(mp4|mov|webm)(\?|$)/i.test(u);
export const placeKey = (p: Pick<MapPlace, 'kind' | 'id'>) => `${p.kind}:${p.id}`;

const BLUE = '#1E56D6';
const PICKED = '#F59E0B';

// One place on the profile map. A saved place is a round pin; a place from
// an old post keeps the post's thumbnail. The chosen one is drawn larger and
// in amber so it stands out among the others.
export const PlacePin = memo(function PlacePin({
  place,
  selected,
  onPress,
}: {
  place: MapPlace;
  selected: boolean;
  onPress: (p: MapPlace) => void;
}) {
  const { t } = useTranslation();
  // Custom marker views are snapshotted: track changes only briefly after
  // mounting or after the selection changes, then stop for performance.
  const [tracking, setTracking] = useState(true);
  useEffect(() => {
    setTracking(true);
    const id = setTimeout(() => setTracking(false), 600);
    return () => clearTimeout(id);
  }, [selected]);
  const name = place.name || t('map.aPlace');
  return (
    <Marker
      coordinate={{ latitude: place.lat, longitude: place.lng }}
      anchor={{ x: 0.5, y: 1 }}
      tracksViewChanges={tracking}
      zIndex={selected ? 10 : place.kind === 'saved' ? 2 : 1}
      onPress={() => onPress(place)}
      accessibilityLabel={t(place.kind === 'saved' ? 'map.savedPinA11y' : 'map.placePinA11y', { place: name })}
      accessibilityRole="button"
    >
      {place.kind === 'saved' ? (
        <View style={styles.wrap} collapsable={false}>
          <View style={[styles.dot, selected && styles.dotBig, { backgroundColor: selected ? PICKED : BLUE }]}>
            <Ionicons name="location" size={selected ? 20 : 16} color="#fff" />
          </View>
          <View style={styles.pointer} />
        </View>
      ) : (
        <View style={styles.wrap} collapsable={false}>
          <View style={[styles.thumb, selected && { borderColor: PICKED }]}>
            {isImage(place.thumbnail) ? (
              <Image source={{ uri: place.thumbnail! }} style={styles.fill} onLoadEnd={() => setTracking(false)} />
            ) : (
              <View style={[styles.fill, styles.center, { backgroundColor: BLUE }]}>
                <Ionicons name="play" size={18} color="#fff" />
              </View>
            )}
          </View>
          <View style={[styles.pointer, selected && { borderTopColor: PICKED }]} />
        </View>
      )}
    </Marker>
  );
});

const styles = StyleSheet.create({
  wrap: { alignItems: 'center' },
  center: { alignItems: 'center', justifyContent: 'center' },
  fill: { width: '100%', height: '100%' },
  dot: {
    width: 32,
    height: 32,
    borderRadius: 16,
    borderWidth: 3,
    borderColor: '#fff',
    alignItems: 'center',
    justifyContent: 'center',
  },
  dotBig: { width: 42, height: 42, borderRadius: 21 },
  thumb: {
    width: 48,
    height: 60,
    borderRadius: 10,
    borderWidth: 3,
    borderColor: '#fff',
    overflow: 'hidden',
    backgroundColor: '#ddd',
  },
  pointer: {
    width: 0,
    height: 0,
    marginTop: -1,
    borderLeftWidth: 7,
    borderRightWidth: 7,
    borderTopWidth: 9,
    borderLeftColor: 'transparent',
    borderRightColor: 'transparent',
    borderTopColor: '#fff',
  },
});
