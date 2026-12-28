import { Ionicons } from '@expo/vector-icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, I18nManager, Pressable, StyleSheet, Text, View } from 'react-native';

import { clipKeys, fetchMyFollowingIds } from '@/api/clipEngagement';
import { deleteHighlight, fetchSavedHighlightIds, highlightKeys, type LiveHighlight, saveHighlight, unsaveHighlight } from '@/api/highlights';
import { follow } from '@/api/profiles';
import { fetchMyRepostedIds, removeRepost, repostHighlight, repostKeys } from '@/api/reposts';
import { showAlert } from '@/components/Dialog';
import { showToast, type ToastOptions } from '@/components/Toast';
import { go, isImageUrl, userPath } from '@/features/discover/nav';
import { formatCount } from '@/features/feed/format';
import { ReportSheet } from '@/features/safety/ReportSheet';
import { SendToSheet } from '@/features/share/SendToSheet';
import { ClipSoundDisc } from '@/features/stories/ClipSoundDisc';
import { useAuth } from '@/providers/AuthProvider';

import { bumpHighlightCount } from './cache';
import { clipByKey } from './HighlightCover';
import { useClipLike } from './useClipLike';

// Toasts from the clip buttons sit under the feed's top tabs, not on them.
const BELOW_TABS: ToastOptions = { place: 'belowTabs' };

// Highlights deleted in this session: a pinned one (opened from the profile)
// is then dropped and the feed shows, instead of "this highlight is gone".
const deletedIds = new Set<string>();
export const highlightDeletedHere = (id: string) => deletedIds.has(id);

// The TikTok-style column on a highlight / voice clip page (client, 3 Dec
// 2026), top to bottom: the creator's photo (a "+" follows them), Like,
// Comment, Save, Repost, Share, Delete on your own clip, and the sound disc
// (use this sound in your story, client item 6). On the trailing
// edge, as on the video cards (so on the left in Arabic, like the rest of
// the app's mirrored layout).
//
// Each control appears only once the server supports it, so the card never
// shows a button that fails: Like needs 0177 (highlight_likes), Comment
// needs 0177 (comments_count), Repost needs 0176, Save needs 0171. Numbers
// show only when their counter column exists.
export function ClipActionRail({ item }: { item: LiveHighlight }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { session } = useAuth();
  const me = session?.user.id;
  const isMine = me === item.host_id;
  const host = item.host?.name || item.host?.handle || '';
  const avatar = isImageUrl(item.host?.avatar_url) ? item.host!.avatar_url : null;

  // Shared lists for every card: one query each, not one per page.
  const savedIds = useQuery({ queryKey: highlightKeys.savedIds(), queryFn: fetchSavedHighlightIds, staleTime: 60_000, retry: false });
  const like = useClipLike(item);
  const repostIds = useQuery({ queryKey: repostKeys.mineIds(), queryFn: fetchMyRepostedIds, staleTime: 60_000, retry: false, enabled: !!me });
  const followingIds = useQuery({ queryKey: clipKeys.followingIds(), queryFn: fetchMyFollowingIds, staleTime: 60_000, enabled: !!me && !isMine });

  const saved = savedIds.data?.has(item.id) ?? false;
  const liked = like.liked;
  const reposted = repostIds.data?.has(item.id) ?? false;
  // The "+" only once we know you do not follow them yet (no flash of a
  // "+" on someone you follow).
  const [followSent, setFollowSent] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const showFollow = !isMine && !!me && followingIds.isSuccess && !followingIds.data.has(item.host_id) && !followSent;

  const toggleIn = (key: readonly unknown[], next: boolean) =>
    qc.setQueryData<Set<string> | null>(key, (old) => {
      if (!old) return old;
      const ids = new Set(old);
      if (next) ids.add(item.id);
      else ids.delete(item.id);
      return ids;
    });
  const failed = (e: unknown) => {
    const code = (e as { code?: string } | null)?.code;
    showAlert(
      t('live.errors.title'),
      code === 'rate_limited' ? t('repost.tooMany') : code === 'not_allowed' || code === 'repost_not_allowed' ? t('repost.notAllowed') : t('live.errors.generic'),
    );
  };

  const saveM = useMutation({
    mutationFn: (next: boolean) => (next ? saveHighlight(item.id) : unsaveHighlight(item.id)),
    onMutate: (next) => {
      toggleIn(highlightKeys.savedIds(), next);
      bumpHighlightCount(qc, item.id, 'saves_count', next ? 1 : -1);
    },
    // Say what happened and where it went (it was only a colour change).
    onSuccess: (_d, next) => showToast(t(next ? 'live.highlight.savedToast' : 'live.highlight.unsavedToast'), next ? 'bookmark' : 'bookmark-outline', undefined, BELOW_TABS),
    onError: (e, next) => {
      toggleIn(highlightKeys.savedIds(), !next);
      bumpHighlightCount(qc, item.id, 'saves_count', next ? -1 : 1);
      failed(e);
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: highlightKeys.saved(), exact: true }),
  });

  // Reposts (0176): not your own clip, nor a private account's (the server
  // refuses those too).
  const canRepost = !isMine && !!repostIds.data && !item.host?.is_private;
  const repostM = useMutation({
    mutationFn: (next: boolean) => (next ? repostHighlight(item.id) : removeRepost(item.id)),
    onMutate: (next) => {
      toggleIn(repostKeys.mineIds(), next);
      bumpHighlightCount(qc, item.id, 'reposts_count', next ? 1 : -1);
    },
    onSuccess: (_d, next) =>
      next
        ? showToast(t('repost.done'), 'repeat', { label: t('repost.undo'), onPress: undoRepost }, BELOW_TABS)
        : showToast(t('repost.removed'), 'repeat', undefined, BELOW_TABS),
    onError: (e, next) => {
      toggleIn(repostKeys.mineIds(), !next);
      bumpHighlightCount(qc, item.id, 'reposts_count', next ? -1 : 1);
      failed(e);
    },
    // Your own Reposts tab.
    onSettled: () => {
      if (me) void qc.invalidateQueries({ queryKey: repostKeys.byUser(me) });
    },
  });
  function undoRepost() {
    repostM.mutate(false);
  }

  const followM = useMutation({
    mutationFn: () => follow(item.host_id),
    onMutate: () => setFollowSent(true),
    onSuccess: (result) => {
      if (result === 'following') {
        qc.setQueryData<Set<string>>(clipKeys.followingIds(), (old) => new Set(old).add(item.host_id));
        showToast(t('clip.followed', { name: host }), 'person-add', undefined, BELOW_TABS);
      } else {
        showToast(t('clip.requested', { name: host }), 'person-add', undefined, BELOW_TABS);
      }
    },
    onError: (e) => {
      setFollowSent(false);
      failed(e);
    },
  });

  const [shareOpen, setShareOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const remove = () =>
    showAlert(t('live.highlight.deleteTitle'), t('live.highlight.deleteBody'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('live.highlight.delete'),
        style: 'destructive',
        onPress: () => {
          setDeleting(true);
          deleteHighlight(item.id)
            .then(() => {
              deletedIds.add(item.id);
              void qc.invalidateQueries({ queryKey: highlightKeys.all });
              showToast(t('live.highlight.deleted'));
            })
            .catch(() => showAlert(t('live.errors.title'), t('live.errors.generic')))
            .finally(() => setDeleting(false));
        },
      },
    ]);

  const count = (n: number | undefined) => (typeof n === 'number' ? formatCount(n) : null);
  const a11y = (label: string, n: number | undefined) => (typeof n === 'number' ? `${label}, ${formatCount(n)}` : label);
  const commentsReady = typeof item.comments_count === 'number';
  const title = item.title || t(clipByKey(item.kind), { name: host });

  return (
    <View style={styles.rail} pointerEvents="box-none">
      <View style={styles.avatarWrap}>
        <Pressable
          onPress={() => go(userPath(item.host_id))}
          accessibilityRole="link"
          accessibilityLabel={t('clip.profileA11y', { name: host })}
          style={styles.avatarHit}
        >
          {avatar ? (
            <Image source={{ uri: avatar }} style={styles.avatar} recyclingKey={item.host_id} />
          ) : (
            <View style={[styles.avatar, styles.avatarEmpty]}>
              <Text style={styles.avatarLetter}>{(host[0] ?? '?').toUpperCase()}</Text>
            </View>
          )}
        </Pressable>
        {showFollow ? (
          <Pressable
            onPress={() => {
              void Haptics.selectionAsync().catch(() => {});
              followM.mutate();
            }}
            style={styles.followBadge}
            hitSlop={12}
            accessibilityRole="button"
            accessibilityLabel={t('clip.followA11y', { name: host })}
          >
            <Ionicons name="add" size={14} color="#fff" />
          </Pressable>
        ) : null}
      </View>

      {like.ready ? (
        <RailButton
          icon={liked ? 'heart' : 'heart-outline'}
          color={liked ? '#ff2d55' : '#fff'}
          label={count(item.likes_count)}
          a11y={a11y(t(liked ? 'feed.unlike' : 'feed.like'), item.likes_count)}
          selected={liked}
          onPress={() => {
            void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
            like.setLiked(!liked);
          }}
        />
      ) : null}
      {commentsReady ? (
        <RailButton
          icon="chatbubble-ellipses"
          label={count(item.comments_count)}
          a11y={a11y(t('feed.comments'), item.comments_count)}
          onPress={() => router.push({ pathname: '/comments/[id]', params: { id: item.id, k: 'clip' } })}
        />
      ) : null}
      {savedIds.isSuccess ? (
        <RailButton
          icon={saved ? 'bookmark' : 'bookmark-outline'}
          color={saved ? '#ffc83d' : '#fff'}
          label={count(item.saves_count)}
          a11y={a11y(t(saved ? 'feed.unsave' : 'feed.save'), item.saves_count)}
          selected={saved}
          onPress={() => saveM.mutate(!saved)}
        />
      ) : null}
      {canRepost ? (
        <RailButton
          icon="repeat"
          color={reposted ? '#4cd68a' : '#fff'}
          label={count(item.reposts_count)}
          a11y={a11y(t(reposted ? 'repost.remove' : 'repost.action'), item.reposts_count)}
          selected={reposted}
          disabled={repostM.isPending}
          onPress={() => repostM.mutate(!reposted)}
        />
      ) : null}
      <RailButton icon="arrow-redo" a11y={t('feed.share')} onPress={() => setShareOpen(true)} />
      {/* Report (App Review 1.2), as on video posts. The reports table has no
          clip type yet, so it is filed on the creator with the clip's id. */}
      {!isMine && me ? <RailButton icon="flag-outline" a11y={t('ugc.report')} onPress={() => setReportOpen(true)} /> : null}
      {isMine ? <RailButton icon="megaphone-outline" a11y={t('ads.promote')} onPress={() => router.push(`/ads/edit?clip=${item.id}` as never)} /> : null}
      {isMine ? <RailButton icon="trash-outline" a11y={t('live.highlight.delete')} busy={deleting} onPress={remove} /> : null}
      {/* Use this clip's sound in your story (client item 6), as TikTok's disc. */}
      {isMine || !item.host?.is_private ? (
        <ClipSoundDisc highlightId={item.id} cover={isImageUrl(item.cover_url) ? item.cover_url : avatar} hostName={host} />
      ) : null}

      <ReportSheet visible={reportOpen} onClose={() => setReportOpen(false)} targetType="user" targetId={item.host_id} note={`[clip ${item.id}]`} />
      {shareOpen ? (
        <SendToSheet
          videoId={item.id}
          clip={{ id: item.id, hostId: item.host_id, text: t('clip.shareText', { name: host, title }) }}
          visible={shareOpen}
          onClose={() => setShareOpen(false)}
          onShared={() => {}}
        />
      ) : null}
    </View>
  );
}

// 48 x 48 touch area (above the 44 pt minimum), a white icon with a soft
// shadow so it reads on any cover, and the number under it.
function RailButton({
  icon,
  color = '#fff',
  label,
  a11y,
  onPress,
  selected,
  disabled,
  busy,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  color?: string;
  label?: string | null;
  a11y: string;
  onPress: () => void;
  selected?: boolean;
  disabled?: boolean;
  busy?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || busy}
      style={({ pressed }) => [styles.btn, pressed && styles.pressed]}
      accessibilityRole="button"
      accessibilityLabel={a11y}
      accessibilityState={selected === undefined ? { busy: !!busy } : { selected, busy: !!busy }}
    >
      {busy ? (
        <ActivityIndicator color="#fff" style={styles.spinner} />
      ) : (
        <Ionicons name={icon} size={32} color={color} style={styles.icon} />
      )}
      {label ? (
        <Text style={styles.label} numberOfLines={1}>
          {label}
        </Text>
      ) : null}
    </Pressable>
  );
}

const SHADOW = { textShadowColor: 'rgba(0,0,0,0.55)', textShadowRadius: 6, textShadowOffset: { width: 0, height: 1 } } as const;

const styles = StyleSheet.create({
  // Always on the physical right, in Arabic too, as on TikTok (client: "the
  // same order as TikTok"). In RTL 'start' is the right-hand side.
  rail: { position: 'absolute', ...(I18nManager.isRTL ? { start: 8 } : { end: 8 }), bottom: 24, alignItems: 'center', gap: 10 },
  avatarWrap: { width: 52, height: 60, alignItems: 'center', marginBottom: 2 },
  avatarHit: { width: 52, height: 52, alignItems: 'center', justifyContent: 'center' },
  avatar: { width: 46, height: 46, borderRadius: 23, borderWidth: 2, borderColor: '#fff' },
  avatarEmpty: { backgroundColor: '#1e56d6', alignItems: 'center', justifyContent: 'center' },
  avatarLetter: { color: '#fff', fontWeight: '800', fontSize: 18 },
  followBadge: {
    position: 'absolute',
    bottom: 0,
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: '#ff2d55',
    alignItems: 'center',
    justifyContent: 'center',
  },
  btn: { minWidth: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  pressed: { opacity: 0.6, transform: [{ scale: 0.92 }] },
  icon: { ...SHADOW, width: 34, height: 34, textAlign: 'center' },
  spinner: { width: 34, height: 34 },
  label: { color: '#fff', fontSize: 12.5, fontWeight: '700', marginTop: 1, ...SHADOW },
});
