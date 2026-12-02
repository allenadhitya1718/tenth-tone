// Likes on highlights and voice clips (0177), and the people I follow (the
// "+" on the creator's photo in the feed card's action column).
//
// Before 0177 is applied highlight_likes does not exist: fetchMyLikedClipIds
// answers null and the card hides its Like button. Counts live on
// live_highlights (likes_count, comments_count, saves_count, reposts_count)
// and are simply absent before their migration.
import type { PostgrestError } from '@supabase/supabase-js';

import { ApiError, supabase, uid } from './client';
import type { Uuid } from './types';

export const clipKeys = {
  likedIds: () => ['clips', 'liked', 'ids'] as const,
  followingIds: () => ['clips', 'following', 'ids'] as const,
};

/** A table / relationship / column the app asked for does not exist yet. */
export function isMissingSchema(e: unknown, name?: string): boolean {
  const err = e as PostgrestError | null;
  if (!err) return false;
  if (['PGRST205', 'PGRST200', 'PGRST204', '42P01', '42703'].includes(err.code ?? '')) return true;
  return !!name && new RegExp(name).test(err.message ?? '');
}

/** Ids of the clips I liked; null when likes are not available yet. */
export async function fetchMyLikedClipIds(): Promise<Set<string> | null> {
  const me = await uid();
  if (!me) return null;
  const { data, error } = await supabase.from('highlight_likes').select('highlight_id').eq('user_id', me).limit(2000);
  if (error) {
    if (isMissingSchema(error, 'highlight_likes')) return null;
    throw error;
  }
  return new Set(((data ?? []) as { highlight_id: Uuid }[]).map((r) => r.highlight_id));
}

function asLikeError(e: PostgrestError): unknown {
  if (e.code === '42501') return new ApiError('not_allowed');
  if (/^too many/.test(e.message ?? '')) return new ApiError('rate_limited', e.message);
  return e;
}

export async function likeClip(id: string): Promise<void> {
  const me = await uid();
  if (!me) throw new ApiError('not_signed_in');
  const { error } = await supabase.from('highlight_likes').upsert({ user_id: me, highlight_id: id }, { ignoreDuplicates: true });
  if (error) throw asLikeError(error);
}

export async function unlikeClip(id: string): Promise<void> {
  const me = await uid();
  if (!me) throw new ApiError('not_signed_in');
  const { error } = await supabase.from('highlight_likes').delete().eq('user_id', me).eq('highlight_id', id);
  if (error) throw error;
}

/** Everyone I follow, for the "+" on each card (one query for the feed). */
export async function fetchMyFollowingIds(): Promise<Set<string>> {
  const me = await uid();
  if (!me) return new Set();
  const { data, error } = await supabase.from('follows').select('followed_id').eq('follower_id', me).limit(5000);
  if (error) throw error;
  return new Set(((data ?? []) as { followed_id: Uuid }[]).map((r) => r.followed_id));
}
