import { Ionicons } from '@expo/vector-icons';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import * as Location from 'expo-location';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  I18nManager,
  Keyboard,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import MapView, { Marker } from 'react-native-maps';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ApiError } from '@/api/client';
import {
  addSavedPlace,
  PLACE_NAME_MAX,
  PLACE_NOTE_MAX,
  tagKeys,
  updateSavedPlace,
} from '@/api/places';
import { showAlert } from '@/components/Dialog';
import { showToast } from '@/components/Toast';
import { AppText, Button } from '@/components/ui';
import { describeAddress, placeLabel } from '@/features/place/placeName';
import { useTheme } from '@/providers/ThemeProvider';

import { regionAround } from './geo';
import { MapErrorBoundary } from './MapFallback';
import { DARK_MAP_STYLE, MAP_PROVIDER, MAPS_AVAILABLE } from './mapConfig';

// What the sheet starts from: a place chosen in the picker, a pin dropped on
// the map (no name yet), or a saved place being edited (has an id).
export type PlaceDraft = {
  id?: string;
  name: string;
  address: string | null;
  note: string | null;
  lat: number;
  lng: number;
};

const ERRORS: Record<string, string> = {
  place_limit: 'map.placeLimit',
  place_blocked: 'map.placeBlocked',
  places_unavailable: 'map.placesUnavailable',
};

export function placeErrorKey(e: unknown) {
  if (e instanceof ApiError) return ERRORS[e.code] ?? (e.code === 'not_signed_in' ? 'map.errSignedOut' : 'map.errGeneric');
  return 'map.errGeneric';
}

// The address of a point, or null. Never throws.
async function lookup(lat: number, lng: number) {
  try {
    const [a] = await Location.reverseGeocodeAsync({ latitude: lat, longitude: lng });
    const d = a ? describeAddress(a) : null;
    return d ? { title: d.title, address: placeLabel(d.title, d.subtitle) } : null;
  } catch {
    return null;
  }
}

// Name the place, add a note, nudge the pin, save. Used for new places and
// for editing a saved one.
export function PlaceEditSheet({
  draft,
  userId,
  onClose,
  onSaved,
}: {
  draft: PlaceDraft | null;
  userId: string;
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const { t } = useTranslation();
  const { colors, isDark } = useTheme();
  const insets = useSafeAreaInsets();
  const qc = useQueryClient();
  const visible = !!draft;
  const editing = !!draft?.id;

  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const [address, setAddress] = useState<string | null>(null);
  const [coord, setCoord] = useState({ latitude: 0, longitude: 0 });
  const [mapFailed, setMapFailed] = useState(!MAPS_AVAILABLE);
  const nameTouched = useRef(false);
  const lookupId = useRef(0);

  // Opening the sheet starts from the draft.
  const [shownDraft, setShownDraft] = useState<PlaceDraft | null>(null);
  if (draft !== shownDraft) {
    setShownDraft(draft);
    if (draft) {
      setName(draft.name);
      setNote(draft.note ?? '');
      setAddress(draft.address);
      setCoord({ latitude: draft.lat, longitude: draft.lng });
    }
  }

  // A new place gets its address looked up, and a dropped pin its name too.
  useEffect(() => {
    if (!draft || draft.id) return;
    nameTouched.current = !!draft.name;
    const id = ++lookupId.current;
    void lookup(draft.lat, draft.lng).then((r) => {
      if (id !== lookupId.current) return;
      if (r && r.address !== draft.name) setAddress(r.address);
      if (!nameTouched.current) setName(r?.title ?? t('map.droppedPin'));
    });
  }, [draft, t]);

  function moveTo(latitude: number, longitude: number) {
    setCoord({ latitude, longitude });
    const id = ++lookupId.current;
    void lookup(latitude, longitude).then((r) => {
      if (id !== lookupId.current) return;
      setAddress(r?.address ?? null);
      if (!nameTouched.current && r) setName(r.title);
    });
  }

  const [kb, setKb] = useState(0);
  useEffect(() => {
    const ios = Platform.OS === 'ios';
    const show = Keyboard.addListener(ios ? 'keyboardWillShow' : 'keyboardDidShow', (e) => setKb(e.endCoordinates.height));
    const hide = Keyboard.addListener(ios ? 'keyboardWillHide' : 'keyboardDidHide', () => setKb(0));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);

  const save = useMutation({
    mutationFn: async () => {
      const input = { name, address, note, lat: coord.latitude, lng: coord.longitude };
      if (draft?.id) {
        await updateSavedPlace(draft.id, input);
        return draft.id;
      }
      return addSavedPlace(input);
    },
    onSuccess: async (id) => {
      await qc.invalidateQueries({ queryKey: tagKeys.profilePlaces(userId) });
      showToast(t(editing ? 'map.placeUpdated' : 'map.placeSaved'));
      onSaved(id);
    },
    onError: (e) => showAlert(t('map.errTitle'), t(placeErrorKey(e))),
  });

  const trimmed = name.trim();
  const inputDir = { textAlign: I18nManager.isRTL ? ('right' as const) : ('left' as const) };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <Pressable
        style={[StyleSheet.absoluteFill, { backgroundColor: colors.overlay }]}
        onPress={onClose}
        accessibilityRole="button"
        accessibilityLabel={t('map.close')}
      />
      <View style={[styles.avoid, { paddingBottom: kb }]} pointerEvents="box-none">
        <View
          style={[styles.panel, { backgroundColor: colors.bg, paddingBottom: (kb ? 0 : insets.bottom) + 14 }]}
          accessibilityViewIsModal
        >
          <View style={styles.head}>
            <AppText variant="label" style={styles.flex} accessibilityRole="header">
              {t(editing ? 'map.placeEdit' : 'map.placeNew')}
            </AppText>
            <Pressable
              onPress={onClose}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel={t('map.close')}
              style={styles.iconBtn}
            >
              <Ionicons name="close" size={22} color={colors.text} />
            </Pressable>
          </View>

          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 6 }} bounces={false}>
            {visible && !mapFailed && !kb ? (
              <View style={[styles.map, { backgroundColor: colors.bg2 }]}>
                <MapErrorBoundary fallback={null} onError={() => setMapFailed(true)}>
                  <MapView
                    style={StyleSheet.absoluteFill}
                    provider={MAP_PROVIDER}
                    customMapStyle={isDark ? DARK_MAP_STYLE : undefined}
                    userInterfaceStyle={isDark ? 'dark' : 'light'}
                    initialRegion={regionAround(coord, 0.006)}
                    toolbarEnabled={false}
                    rotateEnabled={false}
                    pitchEnabled={false}
                    onPress={(e) => {
                      if (e.nativeEvent.action === 'marker-press') return;
                      moveTo(e.nativeEvent.coordinate.latitude, e.nativeEvent.coordinate.longitude);
                    }}
                    accessibilityLabel={t('map.placeDragHint')}
                  >
                    <Marker
                      coordinate={coord}
                      draggable
                      onDragEnd={(e) => moveTo(e.nativeEvent.coordinate.latitude, e.nativeEvent.coordinate.longitude)}
                      pinColor="#1E56D6"
                    />
                  </MapView>
                </MapErrorBoundary>
              </View>
            ) : null}
            {!mapFailed && !kb ? (
              <AppText variant="small" muted>
                {t('map.placeDragHint')}
              </AppText>
            ) : null}
            {address ? (
              <View style={styles.addressRow}>
                <Ionicons name="location-outline" size={16} color={colors.muted} />
                <AppText variant="small" muted numberOfLines={2} style={styles.flex}>
                  {address}
                </AppText>
              </View>
            ) : null}

            <AppText variant="small" style={styles.label}>
              {t('map.placeName')}
            </AppText>
            <TextInput
              value={name}
              onChangeText={(v) => {
                nameTouched.current = true;
                setName(v.replace(/\n/g, ' ').slice(0, PLACE_NAME_MAX));
              }}
              placeholder={t('map.placeNamePlaceholder')}
              placeholderTextColor={colors.muted}
              maxLength={PLACE_NAME_MAX}
              returnKeyType="next"
              style={[styles.input, inputDir, { color: colors.text, backgroundColor: colors.bg2 }]}
              accessibilityLabel={t('map.placeName')}
            />

            <AppText variant="small" style={styles.label}>
              {t('map.placeNoteLabel')}
            </AppText>
            <TextInput
              value={note}
              onChangeText={(v) => setNote(v.replace(/\n/g, ' ').slice(0, PLACE_NOTE_MAX))}
              placeholder={t('map.placeNotePlaceholder')}
              placeholderTextColor={colors.muted}
              maxLength={PLACE_NOTE_MAX}
              multiline
              blurOnSubmit
              returnKeyType="done"
              style={[styles.input, styles.noteInput, inputDir, { color: colors.text, backgroundColor: colors.bg2 }]}
              accessibilityLabel={t('map.placeNoteLabel')}
            />
            <AppText variant="small" muted style={styles.count}>
              {`${note.length}/${PLACE_NOTE_MAX}`}
            </AppText>

            <AppText variant="small" muted>
              {t('map.placeWhoSees')}
            </AppText>
          </ScrollView>

          <Button
            title={t('map.placeSave')}
            onPress={() => save.mutate()}
            disabled={!trimmed}
            loading={save.isPending}
            style={styles.save}
          />
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  avoid: { flex: 1, justifyContent: 'flex-end' },
  panel: { borderTopLeftRadius: 22, borderTopRightRadius: 22, paddingHorizontal: 18, maxHeight: '92%' },
  head: { flexDirection: 'row', alignItems: 'center', paddingTop: 12 },
  iconBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  flex: { flex: 1 },
  map: { height: 190, borderRadius: 14, overflow: 'hidden' },
  addressRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4 },
  label: { fontWeight: '600', marginTop: 8 },
  input: { minHeight: 48, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 12, fontSize: 16 },
  noteInput: { minHeight: 72, textAlignVertical: 'top' },
  count: { alignSelf: 'flex-end' },
  save: { marginTop: 12 },
});
