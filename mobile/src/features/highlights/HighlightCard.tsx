import { Ionicons } from '@expo/vector-icons';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { LiveHighlight } from '@/api/highlights';
import { go } from '@/features/discover/nav';
import { formatCount } from '@/features/feed/format';
import { formatClock } from '@/features/stories/SoundPicker';

import { clipByKey, HighlightCover, highlightCoverUri } from './HighlightCover';

export const highlightPath = (id: string) => `/highlight/${encodeURIComponent(id)}`;

// A highlight in a grid (Explore, profile), like an Instagram grid tile: just
// the picture at full brightness, with the play count in a corner. No dark
// layer, no length badge, no title (owner, 15 Dec 2026: "just show the video
// content like Instagram"). No play button (owner: it looked awkward); a tap
// anywhere opens it. The title, host and length are read out by screen readers.
export const HighlightCard = memo(function HighlightCard({ item }: { item: LiveHighlight }) {
  const { t } = useTranslation();
  const host = item.host?.name || item.host?.handle || '';
  const cover = highlightCoverUri(item.cover_url, item.host?.avatar_url);
  const label = item.title || t(clipByKey(item.kind), { name: host });
  return (
    <Pressable
      style={styles.card}
      onPress={() => go(highlightPath(item.id))}
      accessibilityRole="button"
      accessibilityLabel={`${label}, ${host}, ${formatClock(item.duration_ms / 1000)}`}
    >
      <HighlightCover uri={cover} hostName={host} compact recyclingKey={item.id} />
      {/* An icon and a number: reads right in every language (no plural forms). */}
      {item.plays_count ? (
        <View style={styles.plays} accessibilityLabel={t('live.highlight.plays', { n: formatCount(item.plays_count) })}>
          <Ionicons name="play" size={12} color="#fff" style={styles.shadow} />
          <Text style={[styles.meta, styles.shadow]}>{formatCount(item.plays_count)}</Text>
        </View>
      ) : null}
    </Pressable>
  );
});

const styles = StyleSheet.create({
  card: { flex: 1, aspectRatio: 3 / 4, borderRadius: 16, overflow: 'hidden', backgroundColor: '#121212' },
  plays: { position: 'absolute', bottom: 8, start: 8, flexDirection: 'row', alignItems: 'center', gap: 3 },
  meta: { color: '#fff', fontSize: 12, fontWeight: '700' },
  // Readable on a bright picture without darkening it.
  shadow: { textShadowColor: 'rgba(0,0,0,0.6)', textShadowRadius: 3, textShadowOffset: { width: 0, height: 1 } },
});
