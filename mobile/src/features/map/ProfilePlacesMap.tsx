import { Ionicons } from '@expo/vector-icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Image, Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import MapView from 'react-native-maps';

import { deleteSavedPlace, fetchMapPlaces, PLACES_MAX, tagKeys, type MapPlace } from '@/api/places';
import { showAlert } from '@/components/Dialog';
import { showToast } from '@/components/Toast';
import { AppText, Button } from '@/components/ui';
import { PlacePicker } from '@/features/place/PlacePicker';
import { useTheme } from '@/providers/ThemeProvider';

import { regionAround } from './geo';
import { MapErrorBoundary, MapUnavailable } from './MapFallback';
import { DARK_MAP_STYLE, MAP_PROVIDER, MAPS_AVAILABLE } from './mapConfig';
import { PlaceCard } from './PlaceCard';
import { PlaceEditSheet, placeErrorKey, type PlaceDraft } from './PlaceEditSheet';
import { isImage, PlacePin, placeKey } from './PlacePin';

const PAGE = 30;

// Client item 9: the profile's Map tab is a person's own places map. They
// save places (search, current location, or press and hold to drop a pin),
// with an optional note; places on their old posts show too. Everyone who
// can see the profile sees the places read-only, with directions.
export function ProfilePlacesMap({
  userId,
  isMe,
  height = 420,
  style,
}: {
  userId: string;
  isMe?: boolean;
  height?: number;
  style?: StyleProp<ViewStyle>;
}) {
  const { t } = useTranslation();
  const { colors, isDark } = useTheme();
  const qc = useQueryClient();
  const mapRef = useRef<MapView>(null);
  const [failed, setFailed] = useState(!MAPS_AVAILABLE);
  const [ready, setReady] = useState(false);
  // The chosen place, and where it was chosen: a pin shows its card under
  // the map, a list row opens the card in place of the row.
  const [selected, setSelected] = useState<{ key: string; from: 'pin' | 'list' } | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [draft, setDraft] = useState<PlaceDraft | null>(null);
  const [shown, setShown] = useState(PAGE);
  // Set when a new place was just saved and shown: the refit that its new
  // count would cause is skipped once, so the map stays on it.
  const skipFit = useRef(false);

  const places = useQuery({
    queryKey: tagKeys.profilePlaces(userId),
    queryFn: () => fetchMapPlaces(userId),
  });
  const data = useMemo(() => places.data ?? [], [places.data]);
  const savedCount = useMemo(() => data.filter((p) => p.kind === 'saved').length, [data]);
  const current = selected ? (data.find((p) => placeKey(p) === selected.key) ?? null) : null;

  const showOnMap = useCallback((p: MapPlace) => {
    mapRef.current?.animateToRegion(regionAround({ latitude: p.lat, longitude: p.lng }, 0.02), 350);
  }, []);

  // With no places the map is unmounted; a new one reports ready again.
  if (ready && !data.length) setReady(false);

  // Everything in view on opening, and again when the number of places
  // changes.
  useEffect(() => {
    if (!ready || !data.length) return;
    if (skipFit.current) {
      skipFit.current = false;
      return;
    }
    if (data.length === 1) {
      mapRef.current?.animateToRegion(regionAround({ latitude: data[0].lat, longitude: data[0].lng }, 0.05), 0);
      return;
    }
    mapRef.current?.fitToCoordinates(
      data.map((p) => ({ latitude: p.lat, longitude: p.lng })),
      { edgePadding: { top: 60, bottom: 60, left: 50, right: 50 }, animated: false },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refit on a new count, not on every refetch
  }, [ready, data.length]);

  const onPin = useCallback(
    (p: MapPlace) => setSelected((s) => (s?.key === placeKey(p) ? null : { key: placeKey(p), from: 'pin' })),
    [],
  );

  function onRow(p: MapPlace) {
    const key = placeKey(p);
    if (selected?.key === key) {
      setSelected(null);
      return;
    }
    setSelected({ key, from: 'list' });
    showOnMap(p);
  }

  function startAdd() {
    if (savedCount >= PLACES_MAX) {
      showAlert(t('map.errTitle'), t('map.placeLimit'));
      return;
    }
    setPickerOpen(true);
  }

  const remove = useMutation({
    mutationFn: (id: string) => deleteSavedPlace(id),
    onSuccess: async () => {
      setSelected(null);
      await qc.invalidateQueries({ queryKey: tagKeys.profilePlaces(userId) });
      showToast(t('map.placeDeleted'), 'trash-outline');
    },
    onError: (e) => showAlert(t('map.errTitle'), t(placeErrorKey(e))),
  });

  function confirmDelete(p: MapPlace) {
    showAlert(t('map.placeDeleteQ', { name: p.name || t('map.aPlace') }), t('map.placeDeleteBody'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('map.placeDelete'), style: 'destructive', onPress: () => remove.mutate(p.id) },
    ]);
  }

  function edit(p: MapPlace) {
    setDraft({ id: p.id, name: p.name ?? '', address: p.address, note: p.note, lat: p.lat, lng: p.lng });
  }

  const card = (p: MapPlace) => (
    <PlaceCard
      place={p}
      canEdit={!!isMe}
      deleting={remove.isPending && remove.variables === p.id}
      onClose={() => setSelected(null)}
      onEdit={() => edit(p)}
      onDelete={() => confirmDelete(p)}
    />
  );

  const mapHeight = Math.min(height, 380);
  const box = [styles.box, { height: mapHeight, backgroundColor: colors.bg2 }];

  let body;
  if (places.isLoading) {
    body = (
      <View style={[box, styles.center]}>
        <ActivityIndicator color={colors.muted} />
      </View>
    );
  } else if (places.isError) {
    body = (
      <Pressable style={[box, styles.center]} onPress={() => void places.refetch()} accessibilityRole="button">
        <Ionicons name="refresh" size={24} color={colors.muted} />
        <AppText variant="small" muted center>
          {t('map.loadFailedRetry')}
        </AppText>
      </Pressable>
    );
  } else if (!data.length) {
    body = (
      <View style={[styles.empty, { backgroundColor: colors.bg2 }]}>
        <Ionicons name="map-outline" size={44} color={colors.muted} />
        {isMe ? (
          <>
            <AppText variant="label" center>
              {t('map.placesEmptyMeTitle')}
            </AppText>
            <AppText muted center>
              {t('map.placesEmptyMe')}
            </AppText>
            <Button title={t('map.addPlace')} onPress={startAdd} style={styles.emptyBtn} />
          </>
        ) : (
          <AppText muted center>
            {t('map.placesEmpty')}
          </AppText>
        )}
      </View>
    );
  } else {
    const list = data.slice(0, shown);
    body = (
      <>
        <View style={styles.bar}>
          <AppText variant="label" style={styles.flex} numberOfLines={1}>
            {t('map.placesCount', { count: data.length })}
          </AppText>
          {isMe ? (
            <Pressable
              onPress={startAdd}
              style={({ pressed }) => [styles.addBtn, { backgroundColor: pressed ? colors.primaryPressed : colors.primary }]}
              accessibilityRole="button"
              accessibilityLabel={t('map.addPlace')}
            >
              <Ionicons name="add" size={18} color={colors.onPrimary} />
              <AppText variant="small" style={{ color: colors.onPrimary, fontWeight: '700' }}>
                {t('map.addPlace')}
              </AppText>
            </Pressable>
          ) : null}
        </View>

        <View style={box}>
          {failed ? (
            <MapUnavailable compact />
          ) : (
            <MapErrorBoundary fallback={<MapUnavailable compact />} onError={() => setFailed(true)}>
              <MapView
                ref={mapRef}
                style={StyleSheet.absoluteFill}
                provider={MAP_PROVIDER}
                customMapStyle={isDark ? DARK_MAP_STYLE : undefined}
                userInterfaceStyle={isDark ? 'dark' : 'light'}
                onMapReady={() => setReady(true)}
                toolbarEnabled={false}
                rotateEnabled={false}
                pitchEnabled={false}
                onPress={(e) => {
                  if (e.nativeEvent.action !== 'marker-press') setSelected(null);
                }}
                onLongPress={
                  isMe
                    ? (e) => {
                        if (savedCount >= PLACES_MAX) return startAdd();
                        const c = e.nativeEvent.coordinate;
                        setDraft({ name: '', address: null, note: null, lat: c.latitude, lng: c.longitude });
                      }
                    : undefined
                }
                accessibilityLabel={t('map.placesA11y', { count: data.length })}
              >
                {data.map((p) => (
                  <PlacePin key={placeKey(p)} place={p} selected={selected?.key === placeKey(p)} onPress={onPin} />
                ))}
              </MapView>
            </MapErrorBoundary>
          )}
        </View>
        {isMe && !failed ? (
          <AppText variant="small" muted style={styles.hint}>
            {t('map.longPressHint')}
          </AppText>
        ) : null}

        {current && selected?.from === 'pin' ? <View style={styles.cardWrap}>{card(current)}</View> : null}

        <View style={styles.list}>
          {list.map((p) =>
            current && selected?.from === 'list' && placeKey(p) === selected.key ? (
              <View key={placeKey(p)} style={styles.cardWrap}>
                {card(p)}
              </View>
            ) : (
              <PlaceRow key={placeKey(p)} place={p} picked={selected?.key === placeKey(p)} onPress={() => onRow(p)} />
            ),
          )}
          {data.length > shown ? (
            <Button title={t('map.showMore')} variant="ghost" onPress={() => setShown((n) => n + PAGE)} />
          ) : null}
        </View>
      </>
    );
  }

  return (
    <View style={style}>
      {body}
      {isMe ? (
        <>
          <PlacePicker
            open={pickerOpen}
            precise
            title={t('map.pickPlaceTitle')}
            hint={t('map.pickPlaceHint')}
            onClose={() => setPickerOpen(false)}
            onPick={(p) => setDraft({ name: p.name, address: null, note: null, lat: p.lat, lng: p.lng })}
          />
          <PlaceEditSheet
            draft={draft}
            userId={userId}
            onClose={() => setDraft(null)}
            onSaved={(id) => {
              setDraft(null);
              // The list was refetched before this runs: choose the place
              // and bring it into view.
              const key = placeKey({ kind: 'saved', id });
              const fresh = qc.getQueryData<MapPlace[]>(tagKeys.profilePlaces(userId)) ?? [];
              const p = fresh.find((x) => placeKey(x) === key);
              if (!p) return;
              if (ready && !data.some((x) => placeKey(x) === key)) skipFit.current = true;
              setSelected((s) => ({ key, from: s?.key === key ? s.from : 'pin' }));
              showOnMap(p);
            }}
          />
        </>
      ) : null}
    </View>
  );
}

function PlaceRow({ place, picked, onPress }: { place: MapPlace; picked: boolean; onPress: () => void }) {
  const { t } = useTranslation();
  const { colors, isDark } = useTheme();
  const tint = isDark ? colors.primary2 : colors.primary;
  const sub = place.note || (place.address !== place.name ? place.address : null) || (place.kind === 'post' ? t('map.fromPost') : null);
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        { borderTopColor: colors.border },
        (pressed || picked) && { backgroundColor: colors.bg2 },
      ]}
      accessibilityRole="button"
      accessibilityHint={t('map.placeRowHint')}
    >
      <View style={[styles.rowIcon, { backgroundColor: place.kind === 'saved' ? colors.primarySoft : colors.bg2 }]}>
        {place.kind === 'saved' ? (
          <Ionicons name="location" size={18} color={tint} />
        ) : isImage(place.thumbnail) ? (
          <Image source={{ uri: place.thumbnail! }} style={styles.rowThumb} />
        ) : (
          <Ionicons name="play" size={16} color={colors.muted} />
        )}
      </View>
      <View style={styles.flex}>
        <AppText numberOfLines={1} style={{ fontWeight: '600' }}>
          {place.name || t('map.aPlace')}
        </AppText>
        {sub ? (
          <AppText variant="small" muted numberOfLines={1}>
            {sub}
          </AppText>
        ) : null}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  box: { borderRadius: 16, overflow: 'hidden', marginHorizontal: 12 },
  center: { alignItems: 'center', justifyContent: 'center', gap: 10, padding: 20 },
  flex: { flex: 1 },
  empty: {
    margin: 12,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    paddingHorizontal: 24,
    paddingVertical: 36,
  },
  emptyBtn: { alignSelf: 'stretch', marginTop: 6 },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingVertical: 10 },
  addBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    minHeight: 40,
    paddingHorizontal: 14,
    borderRadius: 20,
  },
  hint: { paddingHorizontal: 16, paddingTop: 8 },
  cardWrap: { paddingHorizontal: 12, paddingVertical: 8 },
  list: { marginTop: 8, paddingBottom: 24 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    minHeight: 60,
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  rowIcon: { width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  rowThumb: { width: '100%', height: '100%' },
});
