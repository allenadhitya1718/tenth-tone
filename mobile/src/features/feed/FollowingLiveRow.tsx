import { Image } from 'expo-image';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { ScrollView, StyleSheet, Text, View, Pressable } from 'react-native';

import type { LiveStreamSummary } from '@/api/live';

import './strings';

// Home → Following: the people you follow who are live right now, as a row
// of avatars with a red ring and a LIVE tag (TikTok's LIVE row). A tap
// joins the live. Nothing is drawn when nobody is live.
export function FollowingLiveRow({ streams, top }: { streams: LiveStreamSummary[]; top: number }) {
  const { t } = useTranslation();
  if (!streams.length) return null;
  return (
    <View style={[styles.wrap, { top }]} pointerEvents="box-none">
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row}>
        {streams.map((s) => {
          const name = s.host?.name || s.host?.handle || t('homeFeed.someone');
          const photo = s.host?.avatar_url || s.thumbnail;
          return (
            <Pressable
              key={s.id}
              onPress={() => router.push(`/live/${s.id}`)}
              style={styles.item}
              accessibilityRole="button"
              accessibilityLabel={t('homeFeed.liveRowA11y', { name })}
              hitSlop={4}
            >
              <View style={styles.ring}>
                {photo ? (
                  <Image source={{ uri: photo }} style={styles.avatar} contentFit="cover" recyclingKey={s.id} />
                ) : (
                  <View style={[styles.avatar, styles.noPhoto]}>
                    <Text style={styles.initial}>{name.trim().charAt(0).toUpperCase()}</Text>
                  </View>
                )}
                <Text style={styles.badge}>{t('homeFeed.liveBadge')}</Text>
              </View>
              <Text style={styles.name} numberOfLines={1}>
                {name}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

const AVATAR = 54;

const styles = StyleSheet.create({
  wrap: { position: 'absolute', start: 0, end: 0 },
  row: { paddingHorizontal: 12, gap: 14 },
  item: { width: AVATAR + 14, alignItems: 'center', gap: 6 },
  ring: { width: AVATAR + 8, height: AVATAR + 8, borderRadius: (AVATAR + 8) / 2, borderWidth: 2.5, borderColor: '#ff2d55', alignItems: 'center', justifyContent: 'center' },
  avatar: { width: AVATAR, height: AVATAR, borderRadius: AVATAR / 2, backgroundColor: '#121c4a' },
  noPhoto: { alignItems: 'center', justifyContent: 'center', backgroundColor: '#1E56D6' },
  initial: { color: '#fff', fontSize: 22, fontWeight: '800' },
  badge: {
    position: 'absolute',
    bottom: -6,
    color: '#fff',
    backgroundColor: '#ff2d55',
    fontSize: 9,
    fontWeight: '800',
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 4,
    overflow: 'hidden',
  },
  name: { color: '#fff', fontSize: 11.5, fontWeight: '700', textShadowColor: 'rgba(0,0,0,0.6)', textShadowRadius: 4 },
});
