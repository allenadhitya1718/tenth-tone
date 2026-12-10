import { Ionicons } from '@expo/vector-icons';
import { useQuery } from '@tanstack/react-query';
import { type Href, router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, I18nManager, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { type ChatInfo, chatKeys, fetchChatInfo } from '@/api/chat';
import { NotFoundState } from '@/components/NotFoundState';
import { Button, Screen, TopBar } from '@/components/ui';
import { atHandle } from '@/lib/handle';
import { useTheme } from '@/providers/ThemeProvider';

import { Avatar } from './Avatar';
import { DisappearingRow, MediaSummaryRow } from './ChatInfoRows';
import { DisappearingSheet } from './DisappearingSheet';
import { GroupInfo } from './GroupInfo';
import { ImageViewer } from './ImageViewer';

// /chat-info/<id>: Group Info for a group; for a direct chat, WhatsApp's
// contact info (photo, name, media, disappearing messages, theme, profile).
// The chat's info is usually cached from the thread, so this shows at once.
export function ChatInfoScreen({ chatId }: { chatId: string }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const info = useQuery({ queryKey: chatKeys.info(chatId), queryFn: () => fetchChatInfo(chatId) });

  if (info.data?.type === 'group') return <GroupInfo chatId={chatId} />;
  if (info.isLoading) {
    return (
      <Screen scroll={false} header={<TopBar title={t('dmInfo.title')} />}>
        <ActivityIndicator style={styles.loading} color={colors.primary} accessibilityLabel={t('chat.loading')} />
      </Screen>
    );
  }
  if (info.isError && !info.data) {
    return (
      <Screen scroll={false} header={<TopBar title={t('dmInfo.title')} />}>
        <View style={styles.center}>
          <Text style={[styles.centerText, { color: colors.text }]} accessibilityRole="alert">
            {t('dmInfo.loadFailed')}
          </Text>
          <Button title={t('chat.retry')} variant="secondary" onPress={() => void info.refetch()} style={styles.retry} />
        </View>
      </Screen>
    );
  }
  if (!info.data || info.data.missing) {
    return <NotFoundState icon="chatbubbles-outline" title={t('fix4.notFoundChatTitle')} body={t('fix4.notFoundChatBody')} />;
  }
  return <DmInfo chatId={chatId} info={info.data} />;
}

function DmInfo({ chatId, info }: { chatId: string; info: ChatInfo }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const [sheet, setSheet] = useState(false);
  const [viewing, setViewing] = useState<string | null>(null);
  const other = info.others[0];
  const name = other?.name || other?.handle || t('chat.dmFallback');

  return (
    <Screen scroll={false} contentStyle={styles.screen} header={<TopBar title={t('dmInfo.title')} />}>
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.hero}>
          <Pressable
            onPress={() => info.photo && setViewing(info.photo)}
            disabled={!info.photo}
            accessibilityRole={info.photo ? 'imagebutton' : 'image'}
            accessibilityLabel={name}
          >
            <Avatar uri={info.photo || null} name={name} size={104} />
          </Pressable>
          <Text style={[styles.name, { color: colors.text }]} numberOfLines={2} accessibilityRole="header">
            {name}
          </Text>
          {other?.handle ? <Text style={[styles.sub, { color: colors.muted }]}>{atHandle(other.handle)}</Text> : null}
          {other ? (
            <Button
              title={t('dmInfo.viewProfile')}
              variant="secondary"
              onPress={() => router.push(`/user/${other.id}`)}
              style={styles.profileBtn}
            />
          ) : null}
        </View>

        <View style={[styles.section, { borderTopColor: colors.border }]}>
          <MediaSummaryRow chatId={chatId} />
        </View>
        <View style={[styles.section, { borderTopColor: colors.border }]}>
          {info.disappearing ? <DisappearingRow mode={info.disappearing} onPress={() => setSheet(true)} /> : null}
          <Pressable
            onPress={() => router.push(`/chat-theme/${chatId}` as Href)}
            style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.bg2 }]}
            accessibilityRole="button"
            accessibilityLabel={t('chatTheme.title')}
          >
            <View style={styles.icon}>
              <Ionicons name="color-palette-outline" size={22} color={colors.text} />
            </View>
            <Text style={[styles.rowLabel, { color: colors.text }]}>{t('chatTheme.title')}</Text>
            <Ionicons name={I18nManager.isRTL ? 'chevron-back' : 'chevron-forward'} size={18} color={colors.muted} />
          </Pressable>
        </View>
      </ScrollView>
      {info.disappearing ? (
        <DisappearingSheet chatId={chatId} visible={sheet} current={info.disappearing} canChange onClose={() => setSheet(false)} />
      ) : null}
      <ImageViewer uri={viewing} onClose={() => setViewing(null)} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  screen: { paddingHorizontal: 0, paddingVertical: 0 },
  content: { paddingBottom: 32 },
  loading: { marginTop: 60 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 12 },
  centerText: { fontSize: 15, textAlign: 'center' },
  retry: { paddingHorizontal: 24 },
  hero: { alignItems: 'center', paddingHorizontal: 20, paddingTop: 20, paddingBottom: 18, gap: 6 },
  name: { fontSize: 22, fontWeight: '800', textAlign: 'center', marginTop: 6 },
  sub: { fontSize: 14, textAlign: 'center' },
  profileBtn: { marginTop: 8, paddingHorizontal: 24 },
  section: { borderTopWidth: StyleSheet.hairlineWidth, paddingVertical: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 9, minHeight: 60 },
  icon: { width: 46, alignItems: 'center' },
  rowLabel: { flex: 1, fontSize: 16, fontWeight: '600', textAlign: 'left' },
});
