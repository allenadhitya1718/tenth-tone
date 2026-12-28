import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import { memo, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { I18nManager, Linking, Pressable, StyleSheet, Text, View } from 'react-native';

import { countAd, type FeedAd } from '@/api/ads';
import { showAlert } from '@/components/Dialog';
import { userPath } from '@/features/discover/nav';
import { HighlightCover } from '@/features/highlights/HighlightCover';
import { ReportSheet } from '@/features/safety/ReportSheet';

// Seen for this long before it counts as a view.
const VIEW_MS = 1000;

/** The picture an ad shows: its own, else the clip's cover, else the owner's photo. */
export const adPicture = (a: Pick<FeedAd, 'image_url' | 'clip' | 'owner'>) => a.image_url || a.clip?.cover_url || a.owner?.avatar_url || null;

// One ad as a page of For You: a picture of any shape shown whole over a
// blurred copy of itself, always marked "Ad", with one button. Also the
// preview in the ad editor (preview: nothing opens, nothing is counted).
export const AdPage = memo(function AdPage({ ad, height, active, preview }: { ad: FeedAd; height: number; active: boolean; preview?: boolean }) {
  const { t } = useTranslation();
  const [reporting, setReporting] = useState(false);
  const picture = adPicture(ad);
  const name = ad.owner?.name || ad.owner?.handle || '';

  useEffect(() => {
    if (!active || preview) return;
    const timer = setTimeout(() => countAd(ad.id, 'view'), VIEW_MS);
    return () => clearTimeout(timer);
  }, [active, preview, ad.id]);

  function open() {
    if (preview) return;
    countAd(ad.id, 'tap');
    if (ad.kind === 'business' && ad.link_url) Linking.openURL(ad.link_url).catch(() => showAlert(t('ads.gone')));
    else if (ad.kind === 'clip' && ad.highlight_id) router.push(`/highlight/${ad.highlight_id}`);
    else if (ad.owner) router.push(userPath(ad.owner.id) as never);
  }

  return (
    <View style={[styles.page, { height }]}>
      {picture ? (
        <>
          <Image source={{ uri: picture }} style={StyleSheet.absoluteFill} contentFit="cover" blurRadius={30} />
          <View style={styles.veil} />
          <Image source={{ uri: picture }} style={StyleSheet.absoluteFill} contentFit="contain" />
        </>
      ) : (
        <HighlightCover uri={null} hostName={name} />
      )}
      <LinearGradient pointerEvents="none" colors={['transparent', 'rgba(0,0,0,0.85)']} style={styles.shade} />
      <Pressable style={StyleSheet.absoluteFill} onPress={open} disabled={preview} accessibilityElementsHidden importantForAccessibility="no" />

      <View style={styles.foot} pointerEvents="box-none">
        <View style={styles.who} pointerEvents="none">
          <Text style={styles.tag}>{t('ads.label')}</Text>
          <Text style={styles.name} numberOfLines={1}>
            {name}
          </Text>
        </View>
        <Text style={styles.headline} numberOfLines={2}>
          {ad.headline}
        </Text>
        {ad.body ? (
          <Text style={styles.body} numberOfLines={3}>
            {ad.body}
          </Text>
        ) : null}
        <View style={styles.row}>
          <Pressable onPress={open} disabled={preview} style={({ pressed }) => [styles.cta, pressed && { opacity: 0.8 }]} accessibilityRole="button">
            <Text style={styles.ctaText}>{t(`ads.cta_${ad.cta}`)}</Text>
            <Ionicons name={I18nManager.isRTL ? 'chevron-back' : 'chevron-forward'} size={18} color="#000" />
          </Pressable>
          {preview || !ad.owner ? null : (
            <Pressable onPress={() => setReporting(true)} hitSlop={8} style={styles.flag} accessibilityRole="button" accessibilityLabel={t('ugc.report')}>
              <Ionicons name="flag-outline" size={20} color="#fff" />
            </Pressable>
          )}
        </View>
      </View>
      {ad.owner && !preview ? (
        <ReportSheet visible={reporting} onClose={() => setReporting(false)} targetType="user" targetId={ad.owner.id} note={`[ad ${ad.id}]`} />
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  page: { width: '100%', backgroundColor: '#000', overflow: 'hidden' },
  veil: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0,0,0,0.35)' },
  shade: { position: 'absolute', start: 0, end: 0, bottom: 0, height: '50%' },
  foot: { position: 'absolute', start: 16, end: 16, bottom: 22, gap: 8 },
  who: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  tag: { color: '#000', backgroundColor: '#fff', fontSize: 12, fontWeight: '800', paddingHorizontal: 7, paddingVertical: 2, borderRadius: 5, overflow: 'hidden' },
  name: { color: '#fff', fontWeight: '800', fontSize: 15, flexShrink: 1 },
  headline: { color: '#fff', fontSize: 20, lineHeight: 26, fontWeight: '800' },
  body: { color: 'rgba(255,255,255,0.9)', fontSize: 15, lineHeight: 21 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 4 },
  cta: { flex: 1, minHeight: 48, borderRadius: 12, backgroundColor: '#fff', flexDirection: 'row', gap: 4, alignItems: 'center', justifyContent: 'center' },
  ctaText: { color: '#000', fontSize: 16, fontWeight: '800' },
  flag: { width: 48, height: 48, borderRadius: 12, backgroundColor: 'rgba(255,255,255,0.18)', alignItems: 'center', justifyContent: 'center' },
});
