import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import {
  ActivityIndicator,
  FlatList,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { adKeys, type FeedAd, fetchFeedAds } from '@/api/ads';
import { fetchFollowingHighlights, fetchHighlight, fetchRecentHighlights, highlightKeys, type LiveHighlight } from '@/api/highlights';
import { fetchLiveStreams, liveKeys } from '@/api/live';
import { fetchFollowingIds, fetchProfile, profileKeys } from '@/api/profiles';
import { fetchFollowingReposts, type FollowingRepost, type RepostedBy, repostKeys } from '@/api/reposts';
import type { Video } from '@/api/types';
import { type FeedTab, fetchVideo } from '@/api/videos';
import { AdPage } from '@/features/ads/AdPage';
import { NotFoundState } from '@/components/NotFoundState';
import { HighlightFeedCard, highlightDeletedHere } from '@/features/highlights/HighlightFeedCard';
import { Button } from '@/components/ui';
import { useAuth } from '@/providers/AuthProvider';

import { FollowingEmpty } from './FollowingEmpty';
import { FollowingLiveRow } from './FollowingLiveRow';
import { wasDeletedHere } from './useDeleteVideo';
import { VideoCard } from './VideoCard';
import './strings';

// Following refreshes when you come back to it after this long.
const FOLLOWING_STALE = 60_000;

type ViewToken = { isViewable: boolean; index?: number | null };

// A page of the feed: a video, or a live highlight (lives are audio, and
// permanent posts are gone). For You is highlights only (client, Nov 2026);
// Following (client item 3, Dec 2026: like TikTok) is the highlights and
// voice clips of the people you follow, plus the clips they reposted (0176)
// placed at the time of the repost, newest first, with the people you follow
// who are live right now in a row of avatars at the top. A video only shows
// when it is pinned (an old link): the videos table is empty.
type FeedItem =
  | { kind: 'video'; id: string; at: number; v: Video }
  | { kind: 'highlight'; id: string; at: number; h: LiveHighlight; by?: RepostedBy };
// What the pager draws: a clip, or an ad between two clips (0187). Repeated
// rounds reuse ids, so each page has a key of its own.
type FeedPage = { key: string; item: FeedItem } | { key: string; ad: FeedAd };
const asVideo = (v: Video): FeedItem => ({ kind: 'video', id: v.id, at: Date.parse(v.created_at) || 0, v });
const asHighlight = (h: LiveHighlight, by?: RepostedBy): FeedItem => ({ kind: 'highlight', id: h.id, at: Date.parse(h.created_at) || 0, h, by });
const asRepost = (r: FollowingRepost): FeedItem => ({ kind: 'highlight', id: r.highlight.id, at: Date.parse(r.at) || 0, h: r.highlight, by: r.by });

// A video or a highlight to show first, ahead of the normal feed (`at`
// changes on every open, so the same clip can be pinned again). Grid tiles,
// notifications and links open clips this way, so a swipe carries on into
// the feed, as on Reels.
export type Pin = { kind: 'video' | 'highlight'; id: string; at: string };

// One tab of the home feed: a vertical pager of full-height clips (For You:
// everyone's highlights, newest first; Following: clips of the people you
// follow). It snaps
// every `height` with interval momentum off, so any flick, however light,
// or a drag past half way moves exactly one clip, as on Reels / TikTok.
// (pagingEnabled on Android only turned the page on a hard fling, and a
// gentle swipe sprang back.)
export function FeedList({
  tab,
  pin: pinProp,
  height,
  focused,
  muted,
  onToggleMute,
  onOpenForYou,
}: {
  tab: FeedTab;
  pin?: Pin;
  height: number;
  // The tab is the one on screen; off-screen tabs keep no clip playing.
  focused: boolean;
  muted: boolean;
  onToggleMute: () => void;
  /** Following: turns Home to For You (empty state, end of the feed). */
  onOpenForYou?: () => void;
}) {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  // A pinned clip the user has just deleted is dropped (the normal feed
  // shows) rather than turning into "Video not found".
  const pin =
    pinProp && !(pinProp.kind === 'video' ? wasDeletedHere(pinProp.id) : highlightDeletedHere(pinProp.id)) ? pinProp : undefined;
  const forYou = tab === 'foryou';
  const [index, setIndex] = useState(0);
  const list = useRef<FlatList<FeedPage>>(null);
  // Both under highlightKeys, so a like / save / repost on a card patches the
  // counters here too (features/highlights/cache).
  const hl = useQuery({
    queryKey: forYou ? highlightKeys.recent() : highlightKeys.following(),
    queryFn: () => (forYou ? fetchRecentHighlights(50) : fetchFollowingHighlights(50)),
    staleTime: 30_000,
    // For You stays as it was dealt; Following catches up on return (below).
    refetchOnWindowFocus: false,
  });
  // Ads (0187), For You only: one after every few clips, how many is set in
  // the admin panel; none while ads are off or when this fails.
  const { i18n } = useTranslation();
  const adsKey = adKeys.feed(i18n.language);
  const ads = useQuery({
    queryKey: adsKey,
    queryFn: () => fetchFeedAds(i18n.language),
    enabled: forYou,
    staleTime: 10 * 60_000,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
  const queryClient = useQueryClient();
  // Reposts by the people you follow (0176): their own pages on Following,
  // and a "<name> reposted" line on the same clip in For You. null before
  // the migration: nothing changes.
  const { session } = useAuth();
  const me = session?.user.id;
  const reposts = useQuery({
    queryKey: repostKeys.following(),
    queryFn: () => fetchFollowingReposts(50),
    enabled: !!me,
    staleTime: 30_000,
    retry: false,
  });
  const repostedBy = useMemo(() => {
    const m = new Map<string, RepostedBy>();
    for (const r of reposts.data ?? []) m.set(r.highlight.id, r.by);
    return m;
  }, [reposts.data]);
  const pinned = useQuery<FeedItem | null>({
    queryKey: ['feed-pin', pin?.kind, pin?.id],
    queryFn: async () => {
      if (pin!.kind === 'highlight') {
        const h = await fetchHighlight(pin!.id);
        return h ? asHighlight(h) : null;
      }
      const v = await fetchVideo(pin!.id);
      return v ? asVideo(v) : null;
    },
    enabled: !!pin,
  });
  // Following: how many people you follow (shared with the profile screen,
  // whose cache every Follow button refreshes). It picks the empty-state
  // wording, and a change (someone followed from the suggestions, a card or
  // a profile) reloads the tab.
  const following = !forYou;
  const followingCount = useQuery({
    queryKey: profileKeys.profile(me ?? ''),
    queryFn: () => fetchProfile(me),
    enabled: following && !!me,
    select: (p) => p?.following_count ?? 0,
  });
  // The people you follow who are live right now (the avatar row).
  const lives = useQuery({
    queryKey: liveKeys.list(),
    queryFn: fetchLiveStreams,
    enabled: following && focused,
    refetchInterval: following && focused ? 20_000 : false,
  });
  const follows = useQuery({ queryKey: ['follows', 'ids'], queryFn: fetchFollowingIds, enabled: following && !!me, staleTime: 60_000 });
  const liveNow = useMemo(
    () => (following ? (lives.data ?? []).filter((s) => !!s.host?.id && s.host.id !== me && !!follows.data?.has(s.host.id)) : []),
    [following, lives.data, follows.data, me],
  );
  const { refetch: refetchHl } = hl;
  const { refetch: refetchReposts } = reposts;
  const { refetch: refetchFollows } = follows;
  const count = followingCount.data;
  const seenCount = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!following || count === undefined) return;
    if (seenCount.current !== undefined && seenCount.current !== count) {
      void refetchFollows();
      void refetchHl();
      void refetchReposts();
    }
    seenCount.current = count;
  }, [following, count, refetchFollows, refetchHl, refetchReposts]);
  // Back on Following after a while: new clips from the people you follow.
  const hlUpdated = hl.dataUpdatedAt;
  useEffect(() => {
    if (following && focused && hlUpdated && Date.now() - hlUpdated > FOLLOWING_STALE) {
      void refetchHl();
      void refetchReposts();
    }
  }, [following, focused, hlUpdated, refetchHl, refetchReposts]);

  const videos = useMemo(() => {
    const first = pin && pinned.data?.kind === pin.kind && pinned.data.id === pin.id ? pinned.data : null;
    let all: FeedItem[];
    if (forYou) {
      all = (hl.data ?? []).map((h) => asHighlight(h, repostedBy.get(h.id)));
    } else {
      // A clip both posted by someone you follow and reposted by another
      // shows once, as the original.
      const own = (hl.data ?? []).map((h) => asHighlight(h));
      const ids = new Set(own.map((x) => x.id));
      all = [...own, ...(reposts.data ?? []).filter((r) => !ids.has(r.highlight.id)).map(asRepost)];
    }
    const rest = all.filter((x) => !(first && x.kind === first.kind && x.id === first.id)).sort((a, b) => b.at - a.at);
    // A pinned clip stays first.
    return first ? [first, ...rest] : rest;
  }, [forYou, hl.data, pin, pinned.data, reposts.data, repostedBy]);

  // For You loops: after the last highlight the same ones follow again
  // instead of the "all caught up" card. Following still ends.
  const looping = forYou && hl.isSuccess && videos.length > 0;
  const [rounds, setRounds] = useState(1);
  // Ads that arrive late only go in after the clip on screen, so nothing
  // moves under the viewer.
  const [adsFrom, setAdsFrom] = useState<number | null>(null);
  if (adsFrom === null && ads.data) setAdsFrom(index);
  const items = useMemo<FeedPage[]>(() => {
    const every = forYou ? (ads.data?.every_n ?? 0) : 0;
    const pool = ads.data?.ads ?? [];
    const out: FeedPage[] = [];
    const total = videos.length * (looping ? rounds + 1 : 1);
    let shown = 0;
    for (let i = 0; i < total; i++) {
      const item = videos[i % videos.length];
      const round = Math.floor(i / videos.length);
      out.push({ key: `${item.kind}:${item.id}${round ? `:${round}` : ''}`, item });
      if (every > 0 && pool.length && adsFrom !== null && i >= adsFrom && (i + 1) % every === 0) {
        out.push({ key: `ad:${i}`, ad: pool[shown % pool.length] });
        shown++;
      }
    }
    return out;
  }, [forYou, looping, videos, rounds, ads.data, adsFrom]);

  // Back to the top whenever a video is pinned, so it is the one playing.
  const pinKey = pin ? `${pin.id}:${pin.at}` : '';
  const [seenPin, setSeenPin] = useState(pinKey);
  if (seenPin !== pinKey) {
    setSeenPin(pinKey);
    if (pinKey) setIndex(0);
  }
  useEffect(() => {
    if (pinKey) list.current?.scrollToOffset({ offset: 0, animated: false });
  }, [pinKey]);

  // Stable identity: FlatList refuses a changing onViewableItemsChanged.
  const onViewable = useCallback(({ viewableItems }: { viewableItems: ViewToken[] }) => {
    const first = viewableItems.find((v) => v.isViewable);
    if (first?.index != null) setIndex(first.index);
  }, []);
  // The clip the snap settled on plays at once, without waiting for the
  // viewability pass.
  const onSettled = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (height > 0) setIndex(Math.max(0, Math.round(e.nativeEvent.contentOffset.y / height)));
    },
    [height],
  );

  const renderItem = useCallback(
    ({ item: page, index: i }: { item: FeedPage; index: number }) => {
      if ('ad' in page) return <AdPage ad={page.ad} height={height} active={focused && i === index} />;
      const { item } = page;
      return item.kind === 'video' ? (
        <VideoCard
          video={item.v}
          height={height}
          active={focused && i === index}
          near={Math.abs(i - index) <= 1}
          muted={muted}
          onToggleMute={onToggleMute}
        />
      ) : (
        <HighlightFeedCard
          item={item.h}
          height={height}
          active={focused && i === index}
          near={Math.abs(i - index) <= 1}
          muted={muted}
          onToggleMute={onToggleMute}
          repostedBy={item.by}
        />
      );
    },
    [height, focused, index, muted, onToggleMute],
  );

  // Wait for the pinned clip too, so the feed is not re-sorted under the
  // viewer when it arrives.
  if (hl.isLoading || (following && reposts.isLoading) || height === 0 || (pin && pinned.isLoading)) {
    return (
      <View style={[styles.center, { height }]}>
        <ActivityIndicator color="#fff" />
      </View>
    );
  }

  // A link to a clip that is gone (or never existed): say so, with a way
  // out, instead of silently showing the normal feed.
  if (pin && pinned.isSuccess && !pinned.data) {
    return (
      <View style={{ height, backgroundColor: '#000' }}>
        {pin.kind === 'highlight' ? (
          <NotFoundState dark embedded icon="mic-off-outline" title={t('live.highlight.gone')} />
        ) : (
          <NotFoundState dark embedded icon="videocam-off-outline" title={t('fix4.notFoundVideoTitle')} body={t('fix4.notFoundVideoBody')} />
        )}
      </View>
    );
  }

  if (hl.isError) {
    return (
      <View style={[styles.center, { height }]}>
        <Text style={styles.msg}>{t('feed.error')}</Text>
        <Button title={t('feed.retry')} onPress={() => void hl.refetch()} style={{ paddingHorizontal: 28 }} />
      </View>
    );
  }

  // Under the Home tabs (Following · Live · For You).
  const rowTop = insets.top + 44;
  const liveRow = <FollowingLiveRow streams={liveNow} top={rowTop} />;

  if (!videos.length) {
    // Following with nothing to show: say why, suggest people to follow and
    // offer For You, instead of a dead end. Who is live still shows on top.
    if (following) {
      return (
        <View style={{ height }}>
          <FollowingEmpty
            height={height}
            followsSomeone={(count ?? 0) > 0}
            topInset={liveNow.length ? rowTop + 96 : insets.top + 64}
            onOpenForYou={onOpenForYou}
          />
          {liveRow}
        </View>
      );
    }
    return (
      <View style={[styles.center, { height }]}>
        <Text style={styles.msg}>{t('feed.empty')}</Text>
      </View>
    );
  }

  return (
    <View style={{ height }}>
      <FlatList
        ref={list}
        data={items}
        keyExtractor={(p) => p.key}
        renderItem={renderItem}
        snapToInterval={height}
        snapToAlignment="start"
        disableIntervalMomentum
        decelerationRate="fast"
        onMomentumScrollEnd={onSettled}
        showsVerticalScrollIndicator={false}
        getItemLayout={(_, i) => ({ length: height, offset: height * i, index: i })}
        onViewableItemsChanged={onViewable}
        viewabilityConfig={{ itemVisiblePercentThreshold: 80 }}
        windowSize={3}
        initialNumToRender={2}
        maxToRenderPerBatch={2}
        removeClippedSubviews
        onEndReachedThreshold={2}
        onEndReached={() => {
          if (looping) setRounds((r) => Math.min(r + 1, 50));
        }}
        // A full-height last page, so a swipe past the final video always lands
        // somewhere and says why there is nothing more (like Instagram).
        ListFooterComponent={
          looping ? undefined : (
            <View style={[styles.center, { height }]}>
              <Ionicons name="checkmark-circle-outline" size={56} color="#fff" />
              <Text style={styles.endTitle}>{t('feed.caughtUpTitle')}</Text>
              <Text style={styles.msg}>{t('feed.caughtUpBody')}</Text>
              {following && onOpenForYou ? <Button title={t('homeFeed.toForYou')} onPress={onOpenForYou} style={styles.endBtn} /> : null}
              <Button
                title={t('feed.caughtUpCta')}
                variant={following && onOpenForYou ? 'secondary' : 'primary'}
                onPress={() => router.navigate('/discover')}
                style={styles.endBtn}
              />
            </View>
          )
        }
        refreshControl={
          <RefreshControl
            refreshing={hl.isRefetching}
            onRefresh={() => {
              setIndex(0);
              setRounds(1);
              setAdsFrom(0);
              if (forYou) void queryClient.invalidateQueries({ queryKey: adsKey });
              void hl.refetch();
              void reposts.refetch();
              if (following) void lives.refetch();
            }}
            tintColor="#fff"
            colors={['#1e56d6']}
          />
        }
      />
      {/* The live row belongs to the top of the feed, like TikTok's: it goes
        away once you swipe on to the next clip. */}
      {following && index === 0 ? liveRow : null}
    </View>
  );
}

const styles = StyleSheet.create({
  center: { alignItems: 'center', justifyContent: 'center', gap: 14, paddingHorizontal: 32, backgroundColor: '#000' },
  msg: { color: '#fff', fontSize: 15, textAlign: 'center', lineHeight: 22 },
  endTitle: { color: '#fff', fontSize: 20, fontWeight: '800', textAlign: 'center' },
  endBtn: { alignSelf: 'stretch', paddingHorizontal: 28 },
});
