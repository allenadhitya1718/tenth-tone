import { Ionicons } from '@expo/vector-icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Image } from 'expo-image';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';

import { adKeys, type AdState, deleteAd, fetchMyAds, type MyAd, setAdPaused } from '@/api/ads';
import { showAlert } from '@/components/Dialog';
import { AppText, Button, Screen, TopBar } from '@/components/ui';
import { formatCount } from '@/features/feed/format';
import { useTheme } from '@/providers/ThemeProvider';

import { adPicture } from './AdPage';

// "Promote on FLYP" (client item 6, 28 Dec 2026): a person's own ads, how
// each is doing, and what can be done with it. An admin approves every ad.
export function AdsHome() {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const ads = useQuery({ queryKey: adKeys.mine(), queryFn: fetchMyAds });
  const create = () => router.push('/ads/edit' as never);
  return (
    <Screen header={<TopBar title={t('ads.entry')} />} scroll={false} contentStyle={{ padding: 0 }}>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={ads.isRefetching} onRefresh={() => void ads.refetch()} tintColor={colors.muted} />}
      >
        <AppText muted>{t('ads.lead')}</AppText>
        <Button title={t('ads.create')} onPress={create} />
        {ads.isLoading ? (
          <ActivityIndicator style={{ marginTop: 32 }} color={colors.muted} />
        ) : ads.isError ? (
          <View style={styles.center}>
            <AppText center>{t('ads.loadFailed')}</AppText>
            <Button title={t('ads.retry')} variant="secondary" onPress={() => void ads.refetch()} style={{ paddingHorizontal: 28 }} />
          </View>
        ) : ads.data?.length ? (
          ads.data.map((a) => <AdRow key={a.id} ad={a} />)
        ) : (
          <View style={styles.center}>
            <Ionicons name="megaphone-outline" size={44} color={colors.muted} />
            <AppText muted center>
              {t('ads.empty')}
            </AppText>
          </View>
        )}
        <AppText variant="small" muted center style={{ marginTop: 8 }}>
          {t('ads.web')}
        </AppText>
      </ScrollView>
    </Screen>
  );
}

function AdRow({ ad }: { ad: MyAd }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: adKeys.mine() });
  const failed = () => showAlert(t('ads.err_failed'));
  const pause = useMutation({ mutationFn: (on: boolean) => setAdPaused(ad.id, on), onSuccess: refresh, onError: failed });
  const remove = useMutation({ mutationFn: () => deleteAd(ad.id), onSuccess: refresh, onError: failed });
  const picture = adPicture(ad);
  const tone: Record<AdState, string> = {
    running: colors.success,
    pending: colors.warn,
    scheduled: colors.warn,
    rejected: colors.danger,
    stopped: colors.danger,
    paused: colors.muted,
    ended: colors.muted,
  };
  const askDelete = () =>
    showAlert(t('ads.deleteQ'), t('ads.deleteBody'), [
      { text: t('ads.cancel'), style: 'cancel' },
      { text: t('ads.delete'), style: 'destructive', onPress: () => remove.mutate() },
    ]);
  const busy = pause.isPending || remove.isPending;
  return (
    <View style={[styles.card, { backgroundColor: colors.bg2, borderColor: colors.border }]}>
      <View style={styles.top}>
        <View style={[styles.thumb, { backgroundColor: colors.bg3 }]}>
          {picture ? <Image source={{ uri: picture }} style={StyleSheet.absoluteFill} contentFit="cover" /> : <Ionicons name="megaphone-outline" size={22} color={colors.muted} />}
        </View>
        <View style={{ flex: 1, gap: 3 }}>
          <AppText style={{ fontWeight: '800' }} numberOfLines={2}>
            {ad.headline}
          </AppText>
          <View style={styles.state}>
            <View style={[styles.dot, { backgroundColor: tone[ad.state] }]} />
            <AppText variant="small" style={{ fontWeight: '700' }}>
              {t(`ads.state_${ad.state}`)}
            </AppText>
          </View>
          <AppText variant="small" muted>
            {t(`ads.kind_${ad.kind}`)}
          </AppText>
        </View>
      </View>
      {ad.review_note && (ad.state === 'rejected' || ad.state === 'stopped') ? <AppText variant="small">{t('ads.reason', { note: ad.review_note })}</AppText> : null}
      {ad.views || ad.taps ? (
        <Numbers ad={ad} />
      ) : ad.state === 'running' ? (
        <AppText variant="small" muted>
          {t('ads.noNumbers')}
        </AppText>
      ) : null}
      <View style={styles.actions}>
        {ad.state === 'running' || ad.state === 'scheduled' ? <Action icon="pause-outline" label={t('ads.pause')} onPress={() => pause.mutate(true)} disabled={busy} /> : null}
        {ad.state === 'paused' ? <Action icon="play-outline" label={t('ads.resume')} onPress={() => pause.mutate(false)} disabled={busy} /> : null}
        {ad.state !== 'stopped' ? (
          <Action
            icon={ad.state === 'ended' ? 'refresh-outline' : 'create-outline'}
            label={ad.state === 'ended' ? t('ads.again') : t('ads.edit')}
            onPress={() => router.push(`/ads/edit?id=${ad.id}` as never)}
            disabled={busy}
          />
        ) : null}
        <Action icon="trash-outline" label={t('ads.delete')} onPress={askDelete} disabled={busy} danger />
      </View>
    </View>
  );
}

// People reached and taps, with a bar for each of the last 14 days.
function Numbers({ ad }: { ad: MyAd }) {
  const { t } = useTranslation();
  const { colors, isDark } = useTheme();
  const max = Math.max(1, ...ad.days.map((d) => d.views));
  return (
    <View style={{ gap: 8 }}>
      <View style={styles.numbers}>
        {(['views', 'taps'] as const).map((k) => (
          <View key={k} style={{ flex: 1 }} accessible>
            <AppText style={{ fontSize: 20, fontWeight: '800' }}>{formatCount(ad[k])}</AppText>
            <AppText variant="small" muted>
              {t(`ads.${k}`)}
            </AppText>
          </View>
        ))}
      </View>
      {ad.days.length > 1 ? (
        <View style={{ gap: 4 }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <View style={styles.bars}>
            {ad.days.map((d) => (
              <View key={d.day} style={[styles.bar, { height: Math.max(3, (d.views / max) * 40), backgroundColor: isDark ? colors.primary2 : colors.primary }]} />
            ))}
          </View>
          <AppText variant="small" muted>
            {t('ads.last14')}
          </AppText>
        </View>
      ) : null}
    </View>
  );
}

function Action({ icon, label, onPress, disabled, danger }: { icon: 'pause-outline' | 'play-outline' | 'create-outline' | 'refresh-outline' | 'trash-outline'; label: string; onPress: () => void; disabled?: boolean; danger?: boolean }) {
  const { colors } = useTheme();
  const color = danger ? colors.danger : colors.text;
  return (
    <Pressable onPress={onPress} disabled={disabled} style={[styles.action, { borderColor: colors.border }, disabled && { opacity: 0.5 }]} accessibilityRole="button">
      <Ionicons name={icon} size={16} color={color} />
      <AppText variant="small" style={{ color, fontWeight: '700' }} numberOfLines={1}>
        {label}
      </AppText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  content: { padding: 20, gap: 14, paddingBottom: 40 },
  center: { alignItems: 'center', gap: 12, paddingVertical: 32 },
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 16, padding: 14, gap: 12 },
  top: { flexDirection: 'row', gap: 12 },
  thumb: { width: 64, height: 80, borderRadius: 10, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  state: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  numbers: { flexDirection: 'row' },
  bars: { flexDirection: 'row', alignItems: 'flex-end', gap: 4, height: 40 },
  bar: { flex: 1, maxWidth: 20, borderRadius: 3 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  action: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 40, paddingHorizontal: 12, borderRadius: 20, borderWidth: 1 },
});
