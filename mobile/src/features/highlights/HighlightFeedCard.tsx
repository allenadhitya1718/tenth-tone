import { Ionicons } from '@expo/vector-icons';
import { useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { memo, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Animated, I18nManager, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { countHighlightPlay, type LiveHighlight } from '@/api/highlights';
import type { RepostedBy } from '@/api/reposts';
import { go, tagPath, userPath } from '@/features/discover/nav';
import { formatClock } from '@/features/stories/SoundPicker';
import { pauseIfPlaying, voiceSessionActive } from '@/lib/audioSession';
import { useAppActive } from '@/lib/useAppActive';

import { ClipActionRail } from './ClipActionRail';
import { clipByKey, coverArtSize, coverFitOf, HighlightCover, highlightCoverUri } from './HighlightCover';
import { useClipLike } from './useClipLike';

// Deleting happens in the action column; FeedList asks here.
export { highlightDeletedHere } from './ClipActionRail';

type Props = {
  item: LiveHighlight;
  height: number;
  // On screen: plays. Off screen: paused and back to the start.
  active: boolean;
  // On screen or next to it: holds an audio player, ready to start at once.
  near: boolean;
  muted: boolean;
  onToggleMute: () => void;
  // Shown here because someone you follow reposted it (0176): a
  // "<name> reposted" line above the creator.
  repostedBy?: RepostedBy | null;
};

// A live highlight as one page of the Home feed (For You, Following), in the
// same frame as a video: the live's cover blurred behind, the cover in the
// middle, the host and title at the bottom, and the minute playing while the
// page is on screen. Tap to pause; with sound off, a tap turns it on.
// Double tap likes.
// The action column (creator, like, comment, save, repost, share, delete)
// is ClipActionRail. A clip shown because someone you follow reposted it
// carries "<name> reposted" above the creator (0176).
export const HighlightFeedCard = memo(function HighlightFeedCard({ item, height, active, near, muted, onToggleMute, repostedBy }: Props) {
  const { t } = useTranslation();
  const host = item.host?.name || item.host?.handle || '';
  // A voice clip with several photos (0186): they change as the voice plays.
  const photos = item.photo_urls && item.photo_urls.length > 1 ? item.photo_urls : null;
  const [slide, setSlide] = useState(0);
  const shown = photos ? Math.min(slide, photos.length - 1) : 0;
  const cover = highlightCoverUri(photos ? photos[shown] : item.cover_url, item.host?.avatar_url);
  // The next photo is ready before its turn, so the change never blinks.
  const upNext = photos && near ? photos[(shown + 1) % photos.length] : null;
  useEffect(() => {
    if (upNext) void Image.prefetch(upNext).catch(() => {});
  }, [upNext]);
  // The layout the host chose (0173): a card in the middle, or the photo
  // filling the page.
  const fit = coverFitOf(item.cover_fit);
  const full = fit === 'full';
  const { width: pageW } = useWindowDimensions();
  const artSize = coverArtSize(fit, pageW, height);
  const [paused, setPaused] = useState(false);
  const reposter = repostedBy ? repostedBy.name || repostedBy.handle || '' : '';
  // Leaving the page forgets a pause, as videos do.
  const [wasActive, setWasActive] = useState(active);
  if (wasActive !== active) {
    setWasActive(active);
    if (!active) setPaused(false);
  }

  // The play / pause mark flashes and fades, as on Instagram, instead of
  // sitting on the cover (it hid the FLYP card's logo). The stopped
  // progress line shows that it is paused.
  const [flash] = useState(() => new Animated.Value(0));
  const [flashIcon, setFlashIcon] = useState<'play' | 'pause'>('pause');
  const singleTap = () => {
    if (muted) {
      onToggleMute();
      return;
    }
    const next = !paused;
    setPaused(next);
    setFlashIcon(next ? 'pause' : 'play');
    flash.stopAnimation();
    flash.setValue(1);
    Animated.timing(flash, { toValue: 0, duration: 650, delay: 250, useNativeDriver: true }).start();
  };

  // Double tap likes (never unlikes) with a big heart, like video posts and
  // Instagram (owner, 22 Dec 2026). A single tap waits a moment to be sure it
  // was not the first of two, then pauses or turns the sound on.
  const like = useClipLike(item);
  const [heart] = useState(() => new Animated.Value(0));
  const lastTap = useRef(0);
  const tapTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (tapTimer.current) clearTimeout(tapTimer.current);
  }, []);
  const onPress = () => {
    const now = Date.now();
    if (now - lastTap.current < DOUBLE_TAP_MS) {
      lastTap.current = 0;
      if (tapTimer.current) clearTimeout(tapTimer.current);
      tapTimer.current = null;
      if (!like.ready) return;
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      like.setLiked(true);
      heart.stopAnimation();
      heart.setValue(0);
      Animated.sequence([
        Animated.spring(heart, { toValue: 1, useNativeDriver: true, friction: 4 }),
        Animated.timing(heart, { toValue: 0, duration: 250, delay: 300, useNativeDriver: true }),
      ]).start();
      return;
    }
    lastTap.current = now;
    tapTimer.current = setTimeout(() => {
      tapTimer.current = null;
      singleTap();
    }, DOUBLE_TAP_MS);
  };

  return (
    <Pressable
      onPress={onPress}
      style={[styles.card, { height }]}
      accessibilityRole="button"
      accessibilityLabel={`${reposter ? `${t('repost.byLine', { name: reposter })}, ` : ''}${item.title || t(clipByKey(item.kind), { name: host })}, ${formatClock(item.duration_ms / 1000)}`}
      accessibilityHint={muted ? t('feed.tapForSound') : undefined}
    >
      {full ? (
        <HighlightCover uri={cover} hostName={host} recyclingKey={item.id} fadeMs={photos ? PHOTO_FADE_MS : undefined} />
      ) : cover ? (
        <Image source={{ uri: cover }} style={StyleSheet.absoluteFill} contentFit="cover" blurRadius={30} recyclingKey={item.id} transition={photos ? PHOTO_FADE_MS : undefined} />
      ) : null}
      <View style={[styles.shade, full && styles.shadeLight]} />
      {full ? <LinearGradient pointerEvents="none" colors={['rgba(0,0,0,0.45)', 'transparent']} style={styles.topShade} /> : null}
      <LinearGradient pointerEvents="none" colors={['transparent', 'rgba(0,0,0,0.65)']} style={styles.bottomShade} />

      <View style={styles.middle} pointerEvents="none">
        <View style={styles.chip}>
          <Ionicons name="mic" size={12} color="#fff" />
          <Text style={styles.chipText}>{item.kind === 'voice' ? t('voice.chip') : t('live.highlight.feedChip')}</Text>
        </View>
        <View style={[styles.art, full ? styles.artFull : artSize]}>
          {full ? null : <HighlightCover uri={cover} hostName={host} recyclingKey={item.id} fadeMs={photos ? PHOTO_FADE_MS : undefined} />}
          <Animated.View style={[styles.pausedMark, { opacity: flash }]}>
            <Ionicons name={flashIcon} size={34} color="#fff" style={flashIcon === 'play' ? { marginStart: 4 } : undefined} />
          </Animated.View>
        </View>
        {photos ? (
          <View style={styles.dots} accessible accessibilityLabel={t('voicePhotos.pos', { n: shown + 1, total: photos.length })}>
            {photos.map((u, i) => (
              <View key={u} style={[styles.dot, i === shown && styles.dotOn]} />
            ))}
          </View>
        ) : null}
      </View>

      <Animated.View
        pointerEvents="none"
        style={[styles.bigHeart, { opacity: heart, transform: [{ scale: heart.interpolate({ inputRange: [0, 1], outputRange: [0.4, 1] }) }] }]}
      >
        <Ionicons name="heart" size={110} color="#ff2d55" />
      </Animated.View>

      {active && muted ? (
        <View style={styles.mutedPill} pointerEvents="none">
          <Ionicons name="volume-mute" size={14} color="#fff" />
          <Text style={styles.mutedText}>{t('feed.tapForSound')}</Text>
        </View>
      ) : null}

      <View style={styles.caption} pointerEvents="box-none">
        {repostedBy && reposter ? (
          <Pressable onPress={() => go(userPath(repostedBy.id))} style={styles.repostLine} accessibilityRole="link" hitSlop={6}>
            <Ionicons name="repeat" size={14} color="rgba(255,255,255,0.9)" />
            <Text style={styles.repostText} numberOfLines={1}>
              {t('repost.byLine', { name: reposter })}
            </Text>
          </Pressable>
        ) : null}
        <Pressable onPress={() => go(userPath(item.host_id))} style={styles.who} accessibilityRole="link" hitSlop={6}>
          <Text style={styles.handle} numberOfLines={1}>
            {host}
          </Text>
        </Pressable>
        <Text style={styles.title} numberOfLines={2}>
          {item.title ? <CaptionWithTags text={item.title} /> : t(clipByKey(item.kind), { name: host })}
        </Text>
        <View style={styles.metaRow}>
          <Ionicons name="time-outline" size={13} color="rgba(255,255,255,0.85)" />
          <Text style={styles.meta}>{formatClock(item.duration_ms / 1000)}</Text>
        </View>
      </View>

      <ClipActionRail item={item} />

      {near ? <Sound item={item} active={active && !paused} muted={muted} onSlide={photos ? setSlide : undefined} /> : null}
    </Pressable>
  );
});

// The audio, only for the pages on screen or next to it, so a long feed
// never holds dozens of players.
function Sound({
  item,
  active,
  muted,
  onSlide,
}: {
  item: LiveHighlight;
  active: boolean;
  muted: boolean;
  /** Which photo belongs to the moment being played (clips with several). */
  onSlide?: (i: number) => void;
}) {
  const player = useAudioPlayer({ uri: item.audio_url });
  const status = useAudioPlayerStatus(player);
  const counted = useRef(false);
  // Phone locked or FLYP in the background: stop, or the looping clip keeps
  // playing over and over (client report, 14 Dec 2026).
  const appActive = useAppActive();
  const playing = active && appActive;

  // expo-audio's API is a mutable player object; assigning is how it is driven.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/immutability
    player.loop = true;
  }, [player]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/immutability
    player.muted = muted;
  }, [player, muted]);
  useEffect(() => {
    // Silent during a call, live stage or walkie-talkie (lib/audioSession).
    if (playing && !voiceSessionActive()) {
      player.play();
      if (!counted.current) {
        counted.current = true;
        countHighlightPlay(item.id);
      }
    } else {
      pauseIfPlaying(player);
    }
  }, [player, playing, item.id]);
  // Off screen: back to the start for the next visit.
  useEffect(() => {
    if (!active) void player.seekTo(0).catch(() => {});
  }, [player, active]);

  const total = status.duration > 0 ? status.duration : item.duration_ms / 1000;
  const pct = total ? Math.min(1, status.currentTime / total) : 0;
  // Every photo gets an equal share of the clip, kept between 3 and 8 seconds:
  // a long clip goes round again, a short one still gives each time to be seen.
  const count = item.photo_urls?.length ?? 0;
  const each = count ? Math.min(8, Math.max(3, total / count)) : 0;
  const slide = each ? Math.floor(status.currentTime / each) % count : 0;
  useEffect(() => {
    onSlide?.(slide);
  }, [slide, onSlide]);
  return (
    <View style={styles.track} pointerEvents="none">
      <View style={[styles.fill, { width: `${pct * 100}%` }]} />
    </View>
  );
}

// Hashtags in a caption open their page, as on TikTok (client item 12).
const TAG_RE = /(#[^\s#]+)/; // same rule as the database (0180)
function CaptionWithTags({ text }: { text: string }) {
  const parts = text.split(TAG_RE);
  if (parts.length === 1) return <>{text}</>;
  return (
    <>
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          <Text key={i} style={styles.tag} onPress={() => go(tagPath(part))} accessibilityRole="link" suppressHighlighting>
            {part}
          </Text>
        ) : (
          part
        ),
      )}
    </>
  );
}

const PHOTO_FADE_MS = 350;

// Two taps closer than this are a double tap.
const DOUBLE_TAP_MS = 260;

const styles = StyleSheet.create({
  bigHeart: { position: 'absolute', top: 0, bottom: 0, start: 0, end: 0, alignItems: 'center', justifyContent: 'center' },
  card: { width: '100%', backgroundColor: '#000000', overflow: 'hidden' },
  shade: { position: 'absolute', top: 0, bottom: 0, start: 0, end: 0, backgroundColor: 'rgba(0,4,33,0.55)' },
  // Full-screen cover: only a light veil, so the photo is the page.
  shadeLight: { backgroundColor: 'rgba(0,4,33,0.08)' },
  topShade: { position: 'absolute', top: 0, left: 0, right: 0, height: 140 },
  artFull: { backgroundColor: 'transparent', width: 240, height: 240 },
  bottomShade: { position: 'absolute', bottom: 0, left: 0, right: 0, height: '40%' },
  middle: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 16, paddingBottom: 60 },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: 'rgba(30,86,214,0.9)',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
  },
  chipText: { color: '#fff', fontSize: 12, fontWeight: '700' },
  dots: { flexDirection: 'row', gap: 5, minHeight: 7, alignItems: 'center' },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: 'rgba(255,255,255,0.4)' },
  dotOn: { width: 7, height: 7, borderRadius: 4, backgroundColor: '#fff' },
  art: {
    width: 240,
    height: 240,
    borderRadius: 24,
    overflow: 'hidden',
    backgroundColor: '#121c4a',
    alignItems: 'center',
    justifyContent: 'center',
  },
  pausedMark: {
    width: 68,
    height: 68,
    borderRadius: 34,
    backgroundColor: 'rgba(0,0,0,0.45)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  mutedPill: {
    position: 'absolute',
    top: 110,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(0,0,0,0.45)',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
  },
  mutedText: { color: '#fff', fontSize: 12, fontWeight: '600' },
  // Clear of the action column, which stays on the right in every language.
  caption: { position: 'absolute', ...(I18nManager.isRTL ? { start: 76, end: 12 } : { start: 12, end: 76 }), bottom: 22, gap: 4 },
  who: { flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'flex-start', maxWidth: '100%' },
  handle: { flexShrink: 1, color: '#fff', fontWeight: '800', fontSize: 15, textShadowColor: 'rgba(0,0,0,0.6)', textShadowRadius: 4 },
  title: { color: '#fff', fontSize: 15, lineHeight: 21, fontWeight: '600', textShadowColor: 'rgba(0,0,0,0.6)', textShadowRadius: 4 },
  tag: { fontWeight: '800' },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  repostLine: { flexDirection: 'row', alignItems: 'center', gap: 5, alignSelf: 'flex-start', maxWidth: '100%' },
  repostText: { flexShrink: 1, color: 'rgba(255,255,255,0.9)', fontSize: 13, fontWeight: '700', textShadowColor: 'rgba(0,0,0,0.6)', textShadowRadius: 4 },
  meta: { color: 'rgba(255,255,255,0.85)', fontSize: 13 },
  track: { direction: 'ltr', position: 'absolute', start: 0, end: 0, bottom: 0, height: 3, backgroundColor: 'rgba(255,255,255,0.2)' },
  fill: { height: 3, backgroundColor: '#fff' },
});
