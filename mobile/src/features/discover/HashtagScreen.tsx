import { Ionicons } from '@expo/vector-icons';
import { useQuery } from '@tanstack/react-query';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { FlatList, Pressable, RefreshControl, Share, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { fetchHighlightsByTag, highlightKeys, type LiveHighlight } from '@/api/highlights';
import { fetchHashtag, fetchHashtagVideos, soundKeys } from '@/api/sounds';
import { TopBar } from '@/components/ui';
import { formatCount } from '@/features/feed/format';
import { HighlightCard } from '@/features/highlights/HighlightCard';
import { useTheme } from '@/providers/ThemeProvider';

import { EmptyState, ErrorState, LoadingState, SectionHead } from './parts';
import { GRID_GAP, useTileStyle, VideoTileCell } from './rows';

// Everything carrying one hashtag: clips (live highlights and voice clips,
// newest first, the same cards as Explore and the profile) and, under them,
// any older videos with the tag. Tapping a clip opens it like anywhere else.
export function HashtagScreen({ tag }: { tag: string }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const tile = useTileStyle();
  const clean = tag.replace(/^#+/, '').toLowerCase();

  const info = useQuery({ queryKey: soundKeys.hashtag(clean), queryFn: () => fetchHashtag(clean), enabled: !!clean });
  const clips = useQuery({
    queryKey: highlightKeys.byTag(clean),
    queryFn: () => fetchHighlightsByTag(clean),
    enabled: !!clean,
  });
  const videos = useQuery({
    queryKey: soundKeys.hashtagVideos(clean),
    queryFn: () => fetchHashtagVideos(clean),
    enabled: !!clean,
  });

  const { refetch: refetchInfo } = info;
  const { refetch: refetchClips } = clips;
  const { refetch: refetchVideos } = videos;
  const onRefresh = useCallback(() => {
    void refetchInfo();
    void refetchClips();
    void refetchVideos();
  }, [refetchInfo, refetchClips, refetchVideos]);

  const clipList = clips.data ?? [];
  const videoList = videos.data ?? [];
  // The trigger-maintained count can lag a little; never show fewer than
  // the page actually holds.
  const count = Math.max(info.data?.usage_count ?? 0, clipList.length + videoList.length);

  const header = (
    <View style={styles.header}>
      <View style={[styles.badge, { backgroundColor: colors.bg3 }]}>
        <Text style={[styles.hash, { color: colors.text }]}>#</Text>
      </View>
      <View style={styles.headerText}>
        <Text style={[styles.tag, { color: colors.text }]} numberOfLines={2} accessibilityRole="header">
          #{clean}
        </Text>
        <Text style={[styles.count, { color: colors.muted }]}>
          {t('discover.common.postsCount', { n: formatCount(count), count: Number(count ?? 0) })}
        </Text>
      </View>
    </View>
  );

  // Older videos with the tag, as a 3-column grid under the clips.
  const footer = videoList.length ? (
    <View style={styles.videos}>
      <SectionHead title={t('discover.hashtag.videos')} />
      <View style={styles.videoGrid}>
        {videoList.map((v) => (
          <VideoTileCell key={v.id} video={v} size={tile} />
        ))}
      </View>
    </View>
  ) : undefined;

  // An empty tag (a bad link) never loads; it falls to the empty state.
  const loading = !!clean && (clips.isLoading || videos.isLoading);
  // One half failing still shows the other; only both failing is an error.
  const failed = clips.isError && (videos.isError || !videoList.length);
  const empty = loading ? (
    <LoadingState />
  ) : failed ? (
    <ErrorState onRetry={onRefresh} />
  ) : videoList.length ? undefined : (
    <EmptyState icon="pricetag-outline" title={t('discover.hashtag.empty')} sub={t('discover.hashtag.emptySub', { tag: clean })} />
  );

  const renderItem = useCallback(
    ({ item, index }: { item: LiveHighlight; index: number }) => (
      <>
        <HighlightCard item={item} />
        {/* Keep a lone last card half width. */}
        {index === clipList.length - 1 && index % 2 === 0 ? <View style={styles.spacer} /> : null}
      </>
    ),
    [clipList.length],
  );

  const share = () => void Share.share({ message: `#${clean}` });

  return (
    <SafeAreaView style={[styles.root, { backgroundColor: colors.bg }]} edges={['top']}>
      <TopBar
        title={`#${clean}`}
        right={
          <Pressable onPress={share} hitSlop={10} accessibilityRole="button" accessibilityLabel={t('discover.common.share')}>
            <Ionicons name="share-social-outline" size={22} color={colors.text} />
          </Pressable>
        }
      />
      <FlatList<LiveHighlight>
        data={clipList}
        numColumns={2}
        keyExtractor={keyOf}
        renderItem={renderItem}
        ListHeaderComponent={header}
        ListFooterComponent={footer}
        ListEmptyComponent={empty}
        columnWrapperStyle={styles.row}
        contentContainerStyle={styles.content}
        initialNumToRender={8}
        windowSize={7}
        refreshControl={
          <RefreshControl
            refreshing={info.isRefetching || clips.isRefetching || videos.isRefetching}
            onRefresh={onRefresh}
            tintColor={colors.muted}
          />
        }
      />
    </SafeAreaView>
  );
}

const keyOf = (h: LiveHighlight) => h.id;

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, paddingVertical: 18 },
  badge: { width: 72, height: 72, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  hash: { fontSize: 36, fontWeight: '800' },
  headerText: { flex: 1, gap: 4 },
  tag: { fontSize: 22, fontWeight: '800', alignSelf: 'flex-start', maxWidth: '100%' },
  count: { fontSize: 14, alignSelf: 'flex-start' },
  row: { gap: 8, paddingHorizontal: 8 },
  content: { gap: 8, paddingBottom: 40 },
  spacer: { flex: 1 },
  videos: { marginTop: 16, gap: 8 },
  videoGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: GRID_GAP },
});
