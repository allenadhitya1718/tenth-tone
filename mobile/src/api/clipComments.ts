// Comments on highlights and voice clips (0177, table highlight_comments).
// Same shape as video comments (api/comments.ts) so the comments sheet draws
// both; no likes on these comments and no reporting (the clip's creator can
// delete them, anyone can block).
//
// Before 0177 is applied the table does not exist: fetchClipCommentsAccess
// says so (available: false) and the sheet explains instead of failing.
import { ApiError, requireUid, supabase, uid } from './client';
import { asCommentError, type Comment, containsHiddenWord, type OnCommentWithdrawn, type PostedComment } from './comments';
import { isMissingSchema } from './clipEngagement';
import { checkText } from './moderation';
import type { Uuid } from './types';

export const clipCommentKeys = {
  thread: (highlightId: Uuid) => ['clipComments', highlightId] as const,
  access: (highlightId: Uuid) => ['clipCommentsAccess', highlightId] as const,
};

const COLS = 'id, text, created_at, user_id, parent_id, gif_url, user:profiles!highlight_comments_user_id_fkey ( id, name, handle, avatar_url )';

export async function fetchClipComments(highlightId: Uuid): Promise<Comment[]> {
  const { data, error } = await supabase
    .from('highlight_comments')
    .select(COLS)
    .eq('highlight_id', highlightId)
    .order('created_at', { ascending: false })
    .limit(500);
  if (error) throw error;
  let rows = ((data ?? []) as unknown as Omit<Comment, 'likes_count'>[]).map((r) => ({ ...r, likes_count: 0 }) as Comment);
  const me = await uid();
  if (!me) return rows;
  // Hidden words and Restrict are per viewer, as for video comments.
  try {
    const [wordsRes, restrictedRes] = await Promise.all([
      supabase.from('hidden_words').select('word').eq('user_id', me),
      supabase.from('restricted_users').select('restricted_id').eq('user_id', me),
    ]);
    const words = wordsRes.error ? [] : ((wordsRes.data ?? []) as { word: string }[]).map((r) => String(r.word).toLowerCase()).filter(Boolean);
    const restricted = new Set(
      restrictedRes.error ? [] : ((restrictedRes.data ?? []) as { restricted_id: Uuid | null }[]).map((r) => r.restricted_id).filter(Boolean),
    );
    if (restricted.size) rows = rows.filter((r) => !restricted.has(r.user_id ?? null) || r.user_id === me);
    if (words.length) rows = rows.filter((r) => !containsHiddenWord(r.text, words));
  } catch {
    /* filters are best-effort: never hide the whole thread */
  }
  return rows;
}

export type ClipCommentsAccess = {
  /** 0177 is applied. */
  available: boolean;
  /** The clip exists and I may see it. */
  exists: boolean;
  /** Its creator (may delete any comment on it). */
  hostId: Uuid | null;
};

export async function fetchClipCommentsAccess(highlightId: Uuid): Promise<ClipCommentsAccess | null> {
  const { data, error } = await supabase.from('live_highlights').select('id, host_id, comments_count').eq('id', highlightId).maybeSingle();
  if (error) {
    // No comments_count column: 0177 is not applied yet.
    if (isMissingSchema(error, 'comments_count')) return { available: false, exists: true, hostId: null };
    return null;
  }
  if (!data) return { available: true, exists: false, hostId: null };
  return { available: true, exists: true, hostId: (data as { host_id: Uuid }).host_id };
}

export async function postClipComment(
  highlightId: Uuid,
  text: string,
  onWithdrawn?: OnCommentWithdrawn,
  parentId?: Uuid | null,
  gifUrl?: string | null,
): Promise<PostedComment> {
  const me = await requireUid();
  // Screened alongside the insert, as video comments are (api/comments.ts).
  const screening = text.trim() ? checkText('comment', text).catch(() => null) : Promise.resolve(null);
  const { data, error } = await supabase
    .from('highlight_comments')
    .insert({
      highlight_id: highlightId,
      user_id: me,
      text,
      ...(parentId ? { parent_id: parentId } : {}),
      ...(gifUrl ? { gif_url: gifUrl } : {}),
    })
    .select(COLS)
    .single();
  if (error) {
    if (error.code === '42501') throw new ApiError('not_allowed');
    throw asCommentError(error);
  }
  const row = { ...(data as unknown as Omit<Comment, 'likes_count'>), likes_count: 0 } as Comment;
  void screening.then(async (verdict) => {
    if (!verdict?.blocked || !row.id) return;
    try {
      await supabase.from('highlight_comments').delete().eq('id', row.id);
    } catch {
      /* the comment stands; same fail-open as video comments */
    }
    onWithdrawn?.(row.id, verdict.message);
  });
  return row;
}

export async function deleteClipComment(id: Uuid): Promise<void> {
  const { error } = await supabase.from('highlight_comments').delete().eq('id', id);
  if (error) throw error;
}
