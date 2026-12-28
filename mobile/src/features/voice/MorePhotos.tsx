import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import * as ImageManipulator from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import type { LocalMedia } from '@/api/upload';
import { showAlert } from '@/components/Dialog';
import { AppText } from '@/components/ui';
import { reportError } from '@/lib/errorReport';
import { useTheme } from '@/providers/ThemeProvider';

const MAX_SIDE = 1080;

// The other photos of a voice clip (client item 4, 28 Dec 2026: "attach more
// than one picture, at most 10"). They follow the cover and change while the
// voice plays. Picked several at a time, in the order they are tapped.
export function MorePhotos({
  photos,
  max,
  used,
  onChange,
  disabled,
}: {
  photos: LocalMedia[];
  /** How many can be here (9 when there is a cover of its own). */
  max: number;
  /** Photos in all, the cover included. */
  used: number;
  onChange: (p: LocalMedia[]) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const [adding, setAdding] = useState(false);
  const room = max - photos.length;

  async function add() {
    if (adding || room <= 0) return;
    try {
      const res = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsMultipleSelection: true,
        orderedSelection: true,
        selectionLimit: room,
        quality: 1,
      });
      if (res.canceled || !res.assets.length) return;
      setAdding(true);
      const next: LocalMedia[] = [];
      // Android ignores selectionLimit on some phones.
      for (const a of res.assets.slice(0, room)) {
        const long = Math.max(a.width, a.height);
        const resize = long > MAX_SIDE ? [{ resize: a.width >= a.height ? { width: MAX_SIDE } : { height: MAX_SIDE } }] : [];
        const out = await ImageManipulator.manipulateAsync(a.uri, resize, { compress: 0.85, format: ImageManipulator.SaveFormat.JPEG });
        next.push({ uri: out.uri, mimeType: 'image/jpeg', name: 'photo.jpg' });
      }
      onChange([...photos, ...next]);
    } catch (e) {
      reportError('handled', e, false, 'voice-photos');
      showAlert(t('voicePhotos.failed'));
    } finally {
      setAdding(false);
    }
  }

  return (
    <View style={[styles.box, { backgroundColor: colors.bg2, borderColor: colors.border }]}>
      <View style={styles.head}>
        <View style={{ flex: 1, gap: 2 }}>
          <AppText style={{ fontWeight: '700' }}>{t('voicePhotos.title')}</AppText>
          <Text style={[styles.small, { color: colors.muted }]}>{t('voicePhotos.sub')}</Text>
        </View>
        {used ? <Text style={[styles.small, { color: colors.muted, fontWeight: '700' }]}>{t('voicePhotos.count', { n: used })}</Text> : null}
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row}>
        {photos.map((p, i) => (
          <View key={p.uri} style={styles.thumb}>
            <Image source={{ uri: p.uri }} style={StyleSheet.absoluteFill} contentFit="cover" accessibilityIgnoresInvertColors />
            <Pressable
              onPress={() => onChange(photos.filter((x) => x !== p))}
              disabled={disabled}
              hitSlop={10}
              style={styles.remove}
              accessibilityRole="button"
              accessibilityLabel={t('voicePhotos.remove', { n: i + 1 })}
            >
              <Ionicons name="close" size={14} color="#fff" />
            </Pressable>
          </View>
        ))}
        {room > 0 ? (
          <Pressable
            onPress={() => void add()}
            disabled={disabled || adding}
            style={[styles.thumb, styles.add, { borderColor: colors.muted2 }]}
            accessibilityRole="button"
            accessibilityLabel={t('voicePhotos.add')}
          >
            {adding ? <ActivityIndicator color={colors.muted} /> : <Ionicons name="images-outline" size={24} color={colors.text} />}
          </Pressable>
        ) : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, padding: 10, marginBottom: 16, gap: 10 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  small: { fontSize: 13 },
  row: { gap: 8 },
  thumb: { width: 68, height: 68, borderRadius: 10, overflow: 'hidden' },
  add: { alignItems: 'center', justifyContent: 'center', borderWidth: 1.5, borderStyle: 'dashed' },
  remove: { position: 'absolute', top: 4, end: 4, width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.65)' },
});
