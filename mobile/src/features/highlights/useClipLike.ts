import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';

import { clipKeys, fetchMyLikedClipIds, likeClip, unlikeClip } from '@/api/clipEngagement';
import type { LiveHighlight } from '@/api/highlights';
import { showAlert } from '@/components/Dialog';
import { useAuth } from '@/providers/AuthProvider';

import { bumpHighlightCount } from './cache';

/**
 * Liking a clip, shared by the heart in the action column and a double tap on
 * the clip (owner, 22 Dec 2026: double tap to like on clips too, like video
 * posts and Instagram). One list of liked ids for every card, updated at once
 * and put back if the server says no.
 *
 * `ready` is false until the list has loaded (or before 0177 is applied), so
 * neither the heart nor the double tap can act on a wrong state.
 */
export function useClipLike(item: LiveHighlight) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { session } = useAuth();
  const me = session?.user.id;
  const likedIds = useQuery({ queryKey: clipKeys.likedIds(), queryFn: fetchMyLikedClipIds, staleTime: 60_000, retry: false, enabled: !!me });
  const liked = likedIds.data?.has(item.id) ?? false;

  const toggleIn = (next: boolean) =>
    qc.setQueryData<Set<string> | null>(clipKeys.likedIds(), (old) => {
      if (!old) return old;
      const ids = new Set(old);
      if (next) ids.add(item.id);
      else ids.delete(item.id);
      return ids;
    });

  const likeM = useMutation({
    mutationFn: (next: boolean) => (next ? likeClip(item.id) : unlikeClip(item.id)),
    onMutate: (next) => {
      toggleIn(next);
      bumpHighlightCount(qc, item.id, 'likes_count', next ? 1 : -1);
    },
    onError: (e, next) => {
      toggleIn(!next);
      bumpHighlightCount(qc, item.id, 'likes_count', next ? -1 : 1);
      const code = (e as { code?: string } | null)?.code;
      showAlert(t('live.errors.title'), code === 'rate_limited' ? t('repost.tooMany') : t('live.errors.generic'));
    },
  });

  return {
    ready: !!likedIds.data,
    liked,
    /** Sets the like; does nothing when it is already that way. */
    setLiked: (next: boolean) => {
      if (!likedIds.data || next === liked) return;
      likeM.mutate(next);
    },
  };
}
