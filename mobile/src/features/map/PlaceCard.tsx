import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Image, Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import type { MapPlace } from '@/api/places';
import { AppText } from '@/components/ui';
import { useTheme } from '@/providers/ThemeProvider';

import { openDirections } from './geo';
import { isImage } from './PlacePin';

// The chosen place: name, address, note, and what can be done with it.
// Everyone gets Directions; a post's place opens the post; the owner of a
// saved place can edit or delete it.
export function PlaceCard({
  place,
  canEdit,
  deleting,
  onClose,
  onEdit,
  onDelete,
  style,
}: {
  place: MapPlace;
  canEdit: boolean;
  deleting?: boolean;
  onClose: () => void;
  onEdit: () => void;
  onDelete: () => void;
  style?: StyleProp<ViewStyle>;
}) {
  const { t } = useTranslation();
  const { colors, isDark } = useTheme();
  const tint = isDark ? colors.primary2 : colors.primary;
  const name = place.name || t('map.aPlace');
  const saved = place.kind === 'saved';
  const address = place.address && place.address !== place.name ? place.address : null;

  return (
    <View style={[styles.card, { backgroundColor: colors.bg2, borderColor: colors.border }, style]} accessibilityLiveRegion="polite">
      <View style={styles.top}>
        {saved ? (
          <View style={[styles.icon, { backgroundColor: colors.primarySoft }]}>
            <Ionicons name="location" size={20} color={tint} />
          </View>
        ) : (
          <View style={[styles.icon, { backgroundColor: colors.bg }]}>
            {isImage(place.thumbnail) ? (
              <Image source={{ uri: place.thumbnail! }} style={styles.thumb} />
            ) : (
              <Ionicons name="play" size={18} color={colors.muted} />
            )}
          </View>
        )}
        <View style={styles.flex}>
          <AppText variant="label" numberOfLines={2} accessibilityRole="header">
            {name}
          </AppText>
          {address ? (
            <AppText variant="small" muted numberOfLines={2}>
              {address}
            </AppText>
          ) : null}
          {!saved ? (
            <AppText variant="small" muted>
              {t('map.fromPost')}
            </AppText>
          ) : null}
        </View>
        <Pressable
          onPress={onClose}
          hitSlop={8}
          style={styles.close}
          accessibilityRole="button"
          accessibilityLabel={t('map.close')}
        >
          <Ionicons name="close" size={20} color={colors.muted} />
        </Pressable>
      </View>

      {place.note ? <AppText style={styles.note}>{place.note}</AppText> : null}

      <View style={styles.actions}>
        <Action
          icon="navigate-outline"
          label={t('map.directions')}
          tint={tint}
          onPress={() => openDirections({ latitude: place.lat, longitude: place.lng }, t)}
        />
        {!saved && place.video_id ? (
          <Action
            icon="play-circle-outline"
            label={t('map.openPost')}
            tint={tint}
            onPress={() => router.push(`/video/${place.video_id}`)}
          />
        ) : null}
        {saved && canEdit ? (
          <>
            <Action icon="create-outline" label={t('map.placeEditAction')} tint={tint} onPress={onEdit} />
            <Action
              icon="trash-outline"
              label={t('map.placeDelete')}
              tint={colors.danger}
              busy={deleting}
              onPress={onDelete}
            />
          </>
        ) : null}
      </View>
    </View>
  );
}

function Action({
  icon,
  label,
  tint,
  busy,
  onPress,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  tint: string;
  busy?: boolean;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={busy}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ busy: !!busy, disabled: !!busy }}
      style={({ pressed }) => [styles.action, { backgroundColor: pressed ? colors.border : colors.bg }]}
    >
      {busy ? <ActivityIndicator size="small" color={tint} /> : <Ionicons name={icon} size={20} color={tint} />}
      <AppText variant="small" style={{ color: tint, fontWeight: '600' }} numberOfLines={1}>
        {label}
      </AppText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, padding: 14, gap: 10 },
  top: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  icon: { width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  thumb: { width: '100%', height: '100%' },
  flex: { flex: 1, gap: 2 },
  close: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  note: { lineHeight: 21 },
  actions: { flexDirection: 'row', gap: 8 },
  action: {
    flex: 1,
    minHeight: 56,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingHorizontal: 4,
  },
});
