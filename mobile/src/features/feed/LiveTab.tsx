import { Ionicons } from '@expo/vector-icons';
import { useQuery } from '@tanstack/react-query';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import { memo, useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ActivityIndicator,
  Animated,
  Easing,
  FlatList,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { fetchLiveStreams, liveKeys, type LiveStreamSummary } from '@/api/live';
import { Button } from '@/components/ui';

import { formatCount } from './format';
import './strings';

// Home → Live: everyone live right now, one live per full-screen page, swiped
// vertically like the clips (client item 3, Dec 2026: like TikTok's LIVE
// feed). Each page shows the cover and the host, the title, how many are
// listening and a big Join; a tap anywhere on the page joins (/live/<id>).
// Lives are audio rooms, so there is no picture to preview, and joining
// for a preview would count the viewer in the room: the page stays a cover.
export function LiveTab({ height, focused }: { height: number; focused: boolean }) {
  const { t } = useTranslation();
  const q = useQuery({
    queryKey: liveKeys.list(),
    queryFn: fetchLiveStreams,
    enabled: focused,
    refetchInterval: focused ? 20_000 : false,
  });
  const streams = q.data ?? [];
  const [index, setIndex] = useState(0);

  const onSettled = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (height > 0) setIndex(Math.max(0, Math.round(e.nativeEvent.contentOffset.y / height)));
    },
    [height],
  );
  const renderItem = useCallback(
    ({ item, index: i }: { item: LiveStreamSummary; index: number }) => (
      <LivePage stream={item} height={height} active={focused && i === index} first={i === 0 && streams.length > 1} />
    ),
    [height, focused, index, streams.length],
  );

  if (height === 0 || q.isPending) {
    return (
      <View style={[styles.center, { height }]}>
        <ActivityIndicator color="#fff" />
      </View>
    );
  }

  if (q.isError && !streams.length) {
    return (
      <View style={[styles.center, { height }]}>
        <Text style={styles.msg}>{t('feed.error')}</Text>
        <Button title={t('feed.retry')} onPress={() => void q.refetch()} style={styles.btn} />
      </View>
    );
  }

  if (!streams.length) {
    return (
      <View style={[styles.center, { height }]}>
        <Ionicons name="radio-outline" size={48} color="#98a3c7" />
        <Text style={styles.msg}>{t('feed.noLive')}</Text>
        <Button title={t('feed.goLive')} onPress={() => router.push('/live/start')} style={styles.btn} />
        <Button title={t('feed.retry')} variant="ghost" onPress={() => void q.refetch()} style={styles.btn} />
      </View>
    );
  }

  return (
    <FlatList
      data={streams}
      keyExtractor={(s) => s.id}
      renderItem={renderItem}
      snapToInterval={height}
      snapToAlignment="start"
      disableIntervalMomentum
      decelerationRate="fast"
      onMomentumScrollEnd={onSettled}
      showsVerticalScrollIndicator={false}
      getItemLayout={(_, i) => ({ length: height, offset: height * i, index: i })}
      windowSize={3}
      initialNumToRender={2}
      maxToRenderPerBatch={2}
      removeClippedSubviews
      // A full-height last page, so a swipe past the last live lands on
      // something that says so and offers to go live.
      ListFooterComponent={
        <View style={[styles.center, { height }]}>
          <Ionicons name="radio-outline" size={52} color="#fff" />
          <Text style={styles.endTitle}>{t('homeFeed.livesEndTitle')}</Text>
          <Text style={styles.msg}>{t('homeFeed.livesEndBody')}</Text>
          <Button title={t('feed.goLive')} onPress={() => router.push('/live/start')} style={styles.btn} />
        </View>
      }
      refreshControl={
        <RefreshControl
          refreshing={q.isRefetching}
          onRefresh={() => {
            setIndex(0);
            void q.refetch();
          }}
          tintColor="#fff"
          colors={['#1e56d6']}
        />
      }
    />
  );
}

// One live, full screen.
const LivePage = memo(function LivePage({
  stream,
  height,
  active,
  first,
}: {
  stream: LiveStreamSummary;
  height: number;
  active: boolean;
  /** The first of several lives: says that a swipe brings the next one. */
  first: boolean;
}) {
  const { t } = useTranslation();
  const name = stream.host?.name || stream.host?.handle || t('homeFeed.someone');
  const avatar = stream.host?.avatar_url;
  const cover = stream.thumbnail || avatar;
  const title = stream.title?.trim() || t('homeFeed.noTitle', { name });
  const join = () => router.push(`/live/${stream.id}`);

  // The red ring round the host breathes while the page is on screen.
  const [pulse] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (!active) {
      pulse.stopAnimation();
      pulse.setValue(0);
      return;
    }
    const loop = Animated.loop(
      Animated.timing(pulse, { toValue: 1, duration: 1400, easing: Easing.out(Easing.quad), useNativeDriver: true }),
    );
    loop.start();
    return () => loop.stop();
  }, [active, pulse]);

  return (
    <Pressable
      onPress={join}
      style={[styles.page, { height }]}
      accessibilityRole="button"
      accessibilityLabel={t('homeFeed.liveA11y', { name, title })}
    >
      {cover ? (
        <Image source={{ uri: cover }} style={StyleSheet.absoluteFill} contentFit="cover" blurRadius={28} recyclingKey={stream.id} />
      ) : null}
      <View style={styles.shade} />
      <LinearGradient pointerEvents="none" colors={['rgba(0,0,0,0.5)', 'transparent']} style={styles.topShade} />
      <LinearGradient pointerEvents="none" colors={['transparent', 'rgba(0,0,0,0.7)']} style={styles.bottomShade} />

      <View style={styles.middle} pointerEvents="none">
        <View style={styles.hostWrap}>
          <Animated.View
            style={[
              styles.pulse,
              {
                opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.7, 0] }),
                transform: [{ scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 1.35] }) }],
              },
            ]}
          />
          <View style={styles.ring}>
            {stream.thumbnail ? (
              <Image source={{ uri: stream.thumbnail }} style={styles.hostPhoto} contentFit="cover" recyclingKey={`${stream.id}:c`} />
            ) : avatar ? (
              <Image source={{ uri: avatar }} style={styles.hostPhoto} contentFit="cover" recyclingKey={`${stream.id}:a`} />
            ) : (
              <View style={[styles.hostPhoto, styles.noPhoto]}>
                <Text style={styles.initial}>{name.trim().charAt(0).toUpperCase()}</Text>
              </View>
            )}
          </View>
          <Text style={styles.badge}>{t('homeFeed.liveBadge')}</Text>
        </View>
        <View style={styles.viewers}>
          <Ionicons name="headset" size={13} color="#fff" />
          <Text style={styles.viewersText}>{t('homeFeed.listening', { count: stream.viewer_count, formatted: formatCount(stream.viewer_count) })}</Text>
        </View>
      </View>

      <View style={styles.foot} pointerEvents="box-none">
        <View style={styles.who}>
          {avatar && stream.thumbnail ? <Image source={{ uri: avatar }} style={styles.smallAvatar} contentFit="cover" /> : null}
          <Text style={styles.host} numberOfLines={1}>
            {name}
          </Text>
        </View>
        <Text style={styles.title} numberOfLines={2}>
          {title}
        </Text>
        <Pressable onPress={join} style={({ pressed }) => [styles.join, pressed && styles.joinPressed]} accessibilityRole="button" accessibilityLabel={t('homeFeed.join')}>
          <Ionicons name="radio" size={18} color="#fff" />
          <Text style={styles.joinText}>{t('homeFeed.join')}</Text>
        </Pressable>
        {first ? (
          <View style={styles.hint} pointerEvents="none">
            <Ionicons name="chevron-up" size={14} color="rgba(255,255,255,0.75)" />
            <Text style={styles.hintText}>{t('homeFeed.nextLive')}</Text>
          </View>
        ) : null}
      </View>
    </Pressable>
  );
});

// A live in a grid (Discover). The Home Live tab uses full-screen pages.
export function LiveCard({ stream }: { stream: LiveStreamSummary }) {
  const { t } = useTranslation();
  return (
    <Pressable style={styles.card} onPress={() => router.push(`/live/${stream.id}`)} accessibilityRole="button">
      {stream.thumbnail || stream.host?.avatar_url ? (
        <Image source={{ uri: (stream.thumbnail || stream.host?.avatar_url)! }} style={StyleSheet.absoluteFill} contentFit="cover" />
      ) : (
        // No cover and no photo: the host's initial on a lit circle, so the
        // card never reads as an empty box.
        <View style={styles.noCover}>
          <View style={styles.noCoverRing}>
            <Text style={styles.noCoverInitial}>
              {(stream.host?.name || stream.host?.handle || '?').trim().charAt(0).toUpperCase()}
            </Text>
          </View>
          <Ionicons name="radio" size={18} color="rgba(255,255,255,0.7)" style={styles.noCoverIcon} />
        </View>
      )}
      <View style={styles.cardShade} />
      <View style={styles.badges}>
        <Text style={styles.livePill}>{t('home.live')}</Text>
        <Text style={styles.cardViewers}>
          <Ionicons name="eye" size={10} color="#fff" /> {formatCount(stream.viewer_count)}
        </Text>
      </View>
      <View style={styles.cardFoot}>
        <Text style={styles.cardHost} numberOfLines={1}>
          {stream.host?.name ?? stream.host?.handle ?? ''}
        </Text>
        {stream.title ? (
          <Text style={styles.cardTitle} numberOfLines={2}>
            {stream.title}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}

const HOST = 132;

const styles = StyleSheet.create({
  center: { alignItems: 'center', justifyContent: 'center', gap: 14, paddingHorizontal: 32, backgroundColor: '#000000' },
  msg: { color: '#fff', fontSize: 15, textAlign: 'center', lineHeight: 22 },
  endTitle: { color: '#fff', fontSize: 20, fontWeight: '800', textAlign: 'center' },
  btn: { alignSelf: 'stretch', paddingHorizontal: 28 },

  page: { width: '100%', backgroundColor: '#000000', overflow: 'hidden' },
  shade: { position: 'absolute', top: 0, bottom: 0, start: 0, end: 0, backgroundColor: 'rgba(0,4,33,0.45)' },
  topShade: { position: 'absolute', top: 0, left: 0, right: 0, height: 140 },
  bottomShade: { position: 'absolute', bottom: 0, left: 0, right: 0, height: '45%' },
  middle: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 18, paddingBottom: 120 },
  hostWrap: { width: HOST + 24, height: HOST + 24, alignItems: 'center', justifyContent: 'center' },
  pulse: { position: 'absolute', width: HOST + 12, height: HOST + 12, borderRadius: (HOST + 12) / 2, borderWidth: 3, borderColor: '#ff2d55' },
  ring: { width: HOST + 12, height: HOST + 12, borderRadius: (HOST + 12) / 2, borderWidth: 3, borderColor: '#ff2d55', alignItems: 'center', justifyContent: 'center' },
  hostPhoto: { width: HOST, height: HOST, borderRadius: HOST / 2, backgroundColor: '#121c4a' },
  noPhoto: { alignItems: 'center', justifyContent: 'center', backgroundColor: '#1E56D6' },
  initial: { color: '#fff', fontSize: 52, fontWeight: '800' },
  badge: {
    position: 'absolute',
    bottom: 2,
    color: '#fff',
    backgroundColor: '#ff2d55',
    fontSize: 12,
    fontWeight: '800',
    paddingHorizontal: 9,
    paddingVertical: 2,
    borderRadius: 6,
    overflow: 'hidden',
  },
  viewers: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: 'rgba(0,0,0,0.45)', paddingHorizontal: 12, paddingVertical: 5, borderRadius: 999 },
  viewersText: { color: '#fff', fontSize: 13, fontWeight: '700' },
  foot: { position: 'absolute', start: 16, end: 16, bottom: 22, gap: 8 },
  who: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  smallAvatar: { width: 28, height: 28, borderRadius: 14, borderWidth: 1.5, borderColor: '#fff' },
  host: { flexShrink: 1, color: '#fff', fontWeight: '800', fontSize: 16, textShadowColor: 'rgba(0,0,0,0.6)', textShadowRadius: 4, textAlign: 'left' },
  title: { color: '#fff', fontSize: 15, lineHeight: 21, fontWeight: '600', textShadowColor: 'rgba(0,0,0,0.6)', textShadowRadius: 4, textAlign: 'left' },
  join: {
    marginTop: 6,
    height: 52,
    borderRadius: 26,
    backgroundColor: '#ff2d55',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  joinPressed: { opacity: 0.85 },
  joinText: { color: '#fff', fontSize: 17, fontWeight: '800' },
  hint: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4 },
  hintText: { color: 'rgba(255,255,255,0.75)', fontSize: 12.5, fontWeight: '600' },

  card: { flex: 1, aspectRatio: 3 / 4, borderRadius: 16, overflow: 'hidden', backgroundColor: '#121c4a' },
  noCover: { position: 'absolute', top: 0, bottom: 0, start: 0, end: 0, alignItems: 'center', justifyContent: 'center', backgroundColor: '#1E56D6' },
  noCoverRing: { width: 72, height: 72, borderRadius: 36, borderWidth: 3, borderColor: '#ff2d55', backgroundColor: 'rgba(255,255,255,0.16)', alignItems: 'center', justifyContent: 'center' },
  noCoverInitial: { color: '#fff', fontSize: 30, fontWeight: '800' },
  noCoverIcon: { marginTop: 10 },
  cardShade: { position: 'absolute', top: 0, bottom: 0, start: 0, end: 0, backgroundColor: 'rgba(0,0,0,0.25)' },
  badges: { position: 'absolute', top: 8, start: 8, flexDirection: 'row', gap: 6 },
  livePill: { color: '#fff', backgroundColor: '#ff2d55', fontSize: 10, fontWeight: '800', paddingHorizontal: 7, paddingVertical: 2, borderRadius: 5, overflow: 'hidden' },
  cardViewers: { color: '#fff', backgroundColor: 'rgba(0,0,0,0.45)', fontSize: 10, fontWeight: '700', paddingHorizontal: 7, paddingVertical: 2, borderRadius: 5, overflow: 'hidden' },
  cardFoot: { position: 'absolute', bottom: 8, start: 8, end: 8 },
  cardHost: { color: '#fff', fontWeight: '800', fontSize: 13 },
  cardTitle: { color: '#fff', fontSize: 12, opacity: 0.9 },
});
