import { Ionicons } from '@expo/vector-icons';
import { useQuery } from '@tanstack/react-query';
import { type Href, router, useFocusEffect } from 'expo-router';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { I18nManager, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { chatKeys, type DisappearingMode, fetchChatMediaSummary } from '@/api/chat';
import { useTheme } from '@/providers/ThemeProvider';

import { disappearingLabel } from './format';
import { MediaThumb } from './MediaLinksDocs';

// Rows shared by Group Info and a direct chat's info (0181 notes).

// "Media, links and docs  12 >" with the newest photos underneath, as on
// WhatsApp. Opens the three-tab screen.
export function MediaSummaryRow({ chatId }: { chatId: string }) {
  const { t, i18n } = useTranslation();
  const { colors } = useTheme();
  const summary = useQuery({ queryKey: chatKeys.mediaSummary(chatId), queryFn: () => fetchChatMediaSummary(chatId) });
  const refetch = summary.refetch;
  useFocusEffect(
    useCallback(() => {
      void refetch();
    }, [refetch]),
  );
  const s = summary.data;
  // As many 64 px thumbnails as fit after the icon column.
  const { width } = useWindowDimensions();
  const fit = Math.max(1, Math.floor((width - 58 - 16 + 6) / 70));
  const total = s ? s.media + s.links + s.docs : 0;
  const count = s ? (total ? total.toLocaleString(i18n.language) : t('chatMedia.none')) : '';
  return (
    <Pressable
      onPress={() => router.push(`/chat-media/${chatId}` as Href)}
      style={({ pressed }) => [styles.wrap, pressed && { backgroundColor: colors.bg2 }]}
      accessibilityRole="button"
      accessibilityLabel={[t('chatMedia.title'), count].filter(Boolean).join(', ')}
    >
      <View style={styles.line}>
        <View style={styles.icon}>
          <Ionicons name="images-outline" size={22} color={colors.text} />
        </View>
        <Text style={[styles.label, { color: colors.text }]} numberOfLines={1}>
          {t('chatMedia.title')}
        </Text>
        <Text style={[styles.value, { color: colors.muted }]}>{count}</Text>
        <Ionicons name={I18nManager.isRTL ? 'chevron-back' : 'chevron-forward'} size={18} color={colors.muted} />
      </View>
      {s?.recent.length ? (
        <View style={styles.strip} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          {s.recent.slice(0, fit).map((m) => (
            <MediaThumb key={m.id} item={m} size={64} radius={8} />
          ))}
        </View>
      ) : null}
    </Pressable>
  );
}

// "Disappearing messages  24 hours >". Opens the choice sheet.
export function DisappearingRow({ mode, onPress }: { mode: DisappearingMode; onPress: () => void }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const value = disappearingLabel(mode, t);
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.wrap, pressed && { backgroundColor: colors.bg2 }]}
      accessibilityRole="button"
      accessibilityLabel={`${t('chatDisappear.title')}, ${value}`}
    >
      <View style={styles.line}>
        <View style={styles.icon}>
          <Ionicons name={mode === 'off' ? 'timer-outline' : 'timer'} size={22} color={mode === 'off' ? colors.text : colors.primary} />
        </View>
        <Text style={[styles.label, { color: colors.text }]} numberOfLines={1}>
          {t('chatDisappear.title')}
        </Text>
        <Text style={[styles.value, { color: mode === 'off' ? colors.muted : colors.primary }]}>{value}</Text>
        <Ionicons name={I18nManager.isRTL ? 'chevron-back' : 'chevron-forward'} size={18} color={colors.muted} />
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: 16, paddingVertical: 9, gap: 10 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 42 },
  icon: { width: 46, alignItems: 'center' },
  label: { flex: 1, fontSize: 16, fontWeight: '600', textAlign: 'left' },
  value: { fontSize: 14 },
  strip: { flexDirection: 'row', gap: 6, paddingStart: 58, overflow: 'hidden' },
});
