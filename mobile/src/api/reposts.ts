// Reposts (0176, client 3 Dec 2026): like TikTok's Repost. Someone else's
// highlight or voice clip is passed on to your followers: it shows in their
// Following feed with "<you> reposted" above it, and on your profile's
// Reposts tab. The clip stays credited to its creator and opens the original.
//
// Before 0176 is applied the table does not exist. Every read here then
// answers null (not an error), and the app hides all repost controls.
//
// ApiError codes: not_signed_in, repost_not_allowed (own clip, hidden,
// blocked or a private account's), rate_limited.
import type { PostgrestError } from '@supabase/supabase-js';

import { ApiError, must, supabase, uid } from './client';
import { HIGHLIGHT_COLS, type LiveHighlight } from './highlights';
import type { Iso, Uuid } from './types';

export type RepostedBy = { id: Uuid; name: string | null; handle: string | null };

/** A clip someone you follow reposted, for the Following feed. */
export type FollowingRepost = { highlight: LiveHighlight; by: RepostedBy; at: Iso };

export const repostKeys = {
  all: ['reposts'] as const,
  /** Ids of the clips I reposted (the button state on every feed card). */
  mineIds: () => ['reposts', 'mine', 'ids'] as const,
  /** A profile's Reposts tab. */
  byUser: (userId: string) => ['reposts', 'user', userId] as const,
  /** Reposts by the people I follow (Following feed, and the line in For You). */
  following: () => ['reposts', 'following'] as const,
};

// The table (or its relationships) is missing: 0176 is not applied yet.
// PGRST205 = no such table in the schema cache, PGRST200 = no such
// relationship, 42P01 = undefined table.
function isMissing(e: unknown): boolean {
  const err = e as PostgrestError | null;
  if (!err) return false;
  return err.code === 'PGRST205' || err.code === 'PGRST200' || err.code === '42P01' || /highlight_reposts/.test(err.message ?? '');
}

/** Ids of the clips I reposted; null when reposts are not available yet. */
export async function fetchMyRepostedIds(): Promise<Set<string> | null> {
  const me = await uid();
  if (!me) return null;
  const { data, error } = await supabase.from('highlight_reposts').select('highlight_id').eq('user_id', me).limit(1000);
  if (error) {
    if (isMissing(error)) return null;
    throw error;
  }
  return new Set(((data ?? []) as { highlight_id: Uuid }[]).map((r) => r.highlight_id));
}

/** What a person reposted, newest repost first. Whatever the viewer may no
 *  longer see (deleted, hidden, blocked, private) is left out by the server.
 *  null when reposts are not available yet. */
export async function fetchUserReposts(userId: string, limit = 60): Promise<LiveHighlight[] | null> {
  const { data, error } = await supabase
    .from('highlight_reposts')
    .select(`created_at, highlight:live_highlights!highlight_reposts_highlight_id_fkey ( ${HIGHLIGHT_COLS} )`)
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) {
    if (isMissing(error)) return null;
    throw error;
  }
  return ((data ?? []) as unknown as { highlight: LiveHighlight | null }[]).map((r) => r.highlight).filter((h): h is LiveHighlight => !!h);
}

/** Clips the people I follow reposted, newest first, one entry per clip (the
 *  newest repost of it wins). My own clips are left out. null when reposts
 *  are not available yet. */
export async function fetchFollowingReposts(limit = 50): Promise<FollowingRepost[] | null> {
  const me = await uid();
  if (!me) return [];
  const { data: f, error: fe } = await supabase.from('follows').select('followed_id').eq('follower_id', me);
  if (fe) throw fe;
  const ids = ((f ?? []) as { followed_id: Uuid }[]).map((r) => r.followed_id);
  const { data, error } = await supabase
    .from('highlight_reposts')
    .select(
      `created_at, by:profiles!highlight_reposts_user_id_fkey ( id, name, handle ), highlight:live_highlights!highlight_reposts_highlight_id_fkey ( ${HIGHLIGHT_COLS} )`,
    )
    // An empty list still asks, so a missing table is noticed (and the feed
    // knows reposts exist) even for someone who follows nobody yet.
    .in('user_id', ids.length ? ids : [me])
    .order('created_at', { ascending: false })
    .limit(limit * 2);
  if (error) {
    if (isMissing(error)) return null;
    throw error;
  }
  const out: FollowingRepost[] = [];
  const seen = new Set<string>();
  for (const r of (data ?? []) as unknown as { created_at: Iso; by: RepostedBy | null; highlight: LiveHighlight | null }[]) {
    const h = r.highlight;
    if (!h || !r.by || r.by.id === me || h.host_id === me || seen.has(h.id)) continue;
    seen.add(h.id);
    out.push({ highlight: h, by: r.by, at: r.created_at });
    if (out.length >= limit) break;
  }
  return out;
}

function asRepostError(e: unknown): unknown {
  const err = e as PostgrestError | null;
  if (err?.code === '42501') return new ApiError('repost_not_allowed');
  if (/^too many/.test(err?.message ?? '')) return new ApiError('rate_limited', err?.message);
  return e;
}

export async function repostHighlight(id: string): Promise<void> {
  const me = await uid();
  if (!me) throw new ApiError('not_signed_in');
  const { error } = await supabase.from('highlight_reposts').upsert({ user_id: me, highlight_id: id }, { ignoreDuplicates: true });
  if (error) throw asRepostError(error);
}

export async function removeRepost(id: string): Promise<void> {
  const me = await uid();
  if (!me) throw new ApiError('not_signed_in');
  must(await supabase.from('highlight_reposts').delete().eq('user_id', me).eq('highlight_id', id));
}
