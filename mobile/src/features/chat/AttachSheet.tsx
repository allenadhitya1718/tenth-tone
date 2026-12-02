import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { BottomSheet } from '@/features/safety/BottomSheet';
import { useTheme } from '@/providers/ThemeProvider';

export type AttachKind = 'camera' | 'photos' | 'video' | 'location' | 'document' | 'contact' | 'poll';

const ITEMS: { kind: AttachKind; icon: keyof typeof Ionicons.glyphMap; color: string }[] = [
  { kind: 'camera', icon: 'camera', color: '#F43F5E' },
  { kind: 'photos', icon: 'images', color: '#8B5CF6' },
  { kind: 'video', icon: 'videocam', color: '#F59E0B' },
  { kind: 'location', icon: 'location', color: '#10B981' },
  { kind: 'document', icon: 'document-text', color: '#6366F1' },
  { kind: 'contact', icon: 'person', color: '#0EA5E9' },
  { kind: 'poll', icon: 'stats-chart', color: '#EAB308' },
];

// The composer's "+" (as in the earlier app and WhatsApp): camera, photos,
// a video, a location, and (0178) a document, a contact or a poll. Entries
// listed in `hidden` are left out: the server is not ready for them yet, or
// this build lacks the native picker (attachPickers.ts).
export function AttachSheet({
  open,
  onClose,
  onPick,
  hidden,
}: {
  open: boolean;
  onClose: () => void;
  onPick: (k: AttachKind) => void;
  hidden?: ReadonlySet<AttachKind>;
}) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const items = hidden?.size ? ITEMS.filter((it) => !hidden.has(it.kind)) : ITEMS;
  return (
    <BottomSheet visible={open} onClose={onClose}>
      <Text style={[styles.title, { color: colors.text }]} accessibilityRole="header">
        {t('attach.title')}
      </Text>
      <View style={styles.grid}>
        {items.map((it) => (
          <Pressable
            key={it.kind}
            onPress={() => {
              onClose();
              onPick(it.kind);
            }}
            style={({ pressed }) => [styles.item, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel={t(`attach.${it.kind}`)}
          >
            <View style={[styles.icon, { backgroundColor: it.color }]}>
              <Ionicons name={it.icon} size={26} color="#FFFFFF" />
            </View>
            <Text style={[styles.label, { color: colors.text }]} numberOfLines={1}>
              {t(`attach.${it.kind}`)}
            </Text>
          </Pressable>
        ))}
      </View>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 16, fontWeight: '700', textAlign: 'center', paddingVertical: 10 },
  // Four to a row; a second row starts from the reading side (RTL too).
  grid: { flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: 8, paddingTop: 8, paddingBottom: 12, rowGap: 18 },
  item: { alignItems: 'center', gap: 8, width: '25%' },
  pressed: { opacity: 0.6 },
  icon: { width: 58, height: 58, borderRadius: 29, alignItems: 'center', justifyContent: 'center' },
  label: { fontSize: 13, fontWeight: '600', paddingHorizontal: 2 },
});
