// Sounds and hashtags. Port of the matching parts of web/js/db.js.
//
// An "original sound" is the audio of someone's own video. No licensing is
// involved, which is why it is the only kind of sound the app creates. Its
// audio_url points at the origin video file; players happily play just the
// audio track of an mp4, so no separate audio file is extracted.
//
// ApiError codes introduced here: clip_not_found, clip_private, needs_update
// (the clip sound functions at the end; see there).
import { ApiError, requireUid, supabase, uid } from './client';
import type { Iso, UserSummary, Uuid } from './types';
import { type LocalMedia, type Progress, uploadToR2 } from './upload';
import type { VideoTile } from './videos';

export const soundKeys = {
  sound: (id: Uuid) => ['sound', id] as const,
  soundVideos: (id: Uuid) => ['soundVideos', id] as const,
  favorited: (id: Uuid) => ['soundFavorited', id] as const,
  list: () => ['sounds'] as const,
  byUser: (userId: Uuid) => ['sounds', 'by', userId] as const,
  clips: () => ['sounds', 'clips'] as const,
  mine: () => ['sounds', 'mine'] as const,
  hashtag: (tag: string) => ['hashtag', normalizeTag(tag)] as const,
  hashtagVideos: (tag: string) => ['hashtagVideos', normalizeTag(tag)] as const,
};

export type Sound = {
  id: Uuid;
  title: string | null;
  author_name: string | null;
  cover_url: string | null;
  audio_url: string | null;
  duration: number | null;
  usage_count?: number | null;
  created_by?: Uuid | null;
  origin_video_id?: Uuid | null;
  /** The clip (live_highlights) this sound was taken from (0184). */
  origin_highlight_id?: Uuid | null;
  is_original?: boolean | null;
  /** Audio the person added from their own phone (0186): theirs only. */
  is_upload?: boolean | null;
  created_at?: Iso;
  creator?: Pick<UserSummary, 'id' | 'name' | 'handle' | 'avatar_url'> | null;
  [column: string]: unknown;
};

export type Hashtag = { tag: string; usage_count: number; [column: string]: unknown };

// ---------- Original sounds ----------

export async function createOriginalSound({
  videoId,
  title,
  coverUrl = null,
  duration = 30,
  audioUrl = null,
}: {
  videoId?: Uuid | null;
  title?: string | null;
  coverUrl?: string | null;
  duration?: number | null;
  audioUrl?: string | null;
}): Promise<Sound> {
  const me = await requireUid();
  const { data: prof } = await supabase.from('profiles').select('name, handle').eq('id', me).maybeSingle();
  const p = prof as { name: string | null; handle: string | null } | null;
  const author = (p && (p.name || p.handle)) || '';
  const { data, error } = await supabase
    .from('sounds')
    .insert({
      // Stored data, not UI text: every client shows this title as is.
      title: title || 'صوت أصلي',
      author_name: author,
      cover_url: coverUrl,
      audio_url: audioUrl,
      duration: Math.max(1, Math.round(duration || 30)),
      created_by: me,
      origin_video_id: videoId || null,
      is_original: true,
    })
    .select()
    .single();
  if (error) throw error;
  return data as Sound;
}

// The creator join needs sounds.created_by (0023). Falls back to a plain
// read so the page still works before that is applied.
export async function fetchSound(soundId: Uuid): Promise<Sound | null> {
  const withCreator = await supabase
    .from('sounds')
    .select('*, creator:profiles!sounds_created_by_fkey ( id, name, handle, avatar_url )')
    .eq('id', soundId)
    .maybeSingle();
  if (!withCreator.error) return (withCreator.data as Sound | null) ?? null;
  const { data, error } = await supabase.from('sounds').select('*').eq('id', soundId).maybeSingle();
  if (error) throw error;
  return (data as Sound | null) ?? null;
}

export async function fetchSoundVideos(soundId: Uuid, limit = 60): Promise<VideoTile[]> {
  const { data, error } = await supabase
    .from('videos')
    .select('id, description, thumbnail, video_url, likes_count, views_count, created_at')
    .eq('sound_id', soundId)
    .eq('is_draft', false)
    .eq('is_hidden', false)
    .order('likes_count', { ascending: false })
    .limit(limit);
  if (error) throw error;
  return (data ?? []) as VideoTile[];
}

export async function isSoundFavorited(soundId: Uuid): Promise<boolean> {
  const me = await uid();
  if (!me) return false;
  const { count } = await supabase
    .from('sound_favorites')
    .select('*', { count: 'exact', head: true })
    .eq('user_id', me)
    .eq('sound_id', soundId);
  return (count || 0) > 0;
}

export async function favoriteSound(soundId: Uuid): Promise<void> {
  const me = await requireUid();
  const { error } = await supabase.from('sound_favorites').insert({ user_id: me, sound_id: soundId });
  if (error && error.code !== '23505') throw error;
}

export async function unfavoriteSound(soundId: Uuid): Promise<void> {
  const me = await uid();
  if (!me) return;
  const { error } = await supabase.from('sound_favorites').delete().eq('user_id', me).eq('sound_id', soundId);
  if (error) throw error;
}

// The most used sounds. Never throws: an error gives an empty list.
export async function fetchSounds(): Promise<Sound[]> {
  const { data, error } = await supabase.from('sounds').select('*').eq('is_upload', false).order('usage_count', { ascending: false }).limit(50);
  if (error && error.code !== 'PGRST116') return [];
  return (data ?? []) as Sound[];
}

// The original sounds someone's videos created: the profile's Audio tab
// (client note 28). created_by is set by createOriginalSound (0023), and only
// public posts get one, so nothing private is exposed here.
export async function fetchUserSounds(userId: Uuid, limit = 60): Promise<Sound[]> {
  const { data, error } = await supabase
    .from('sounds')
    .select('*')
    .eq('created_by', userId)
    .eq('is_upload', false)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw error;
  return (data ?? []) as Sound[];
}

// ---------- Hashtags ----------
// Lookups go through the video_hashtags join table (0025), so a tag match is
// exact and indexed. The old path was a LIKE over captions, which also
// matched #travelling when you asked for #travel. usage_count is maintained
// by the triggers and counts videos AND clips (0180); the clips of a tag come
// from fetchHighlightsByTag in highlights.ts.

function normalizeTag(tag: string | null | undefined) {
  return String(tag ?? '').replace(/^#/, '').toLowerCase();
}

export async function fetchHashtag(tag: string): Promise<Hashtag> {
  const clean = normalizeTag(tag);
  const { data, error } = await supabase.from('hashtags').select('*').eq('tag', clean).maybeSingle();
  if (error) console.warn('[hashtags] fetchHashtag failed', error.message);
  return (data as Hashtag | null) ?? { tag: clean, usage_count: 0 };
}

export async function fetchHashtagVideos(tag: string, limit = 60): Promise<VideoTile[]> {
  const clean = normalizeTag(tag);
  const link = await supabase.from('video_hashtags').select('video_id').eq('tag', clean).limit(limit);
  if (link.error) {
    // Before 0025 there is no join table: fall back to the caption search.
    const { data } = await supabase
      .from('videos')
      .select('id, description, thumbnail, video_url, likes_count, views_count, created_at')
      .ilike('description', `%#${clean}%`)
      .eq('is_draft', false)
      .limit(limit);
    return (data ?? []) as VideoTile[];
  }
  const ids = ((link.data ?? []) as { video_id: Uuid }[]).map((r) => r.video_id);
  if (!ids.length) return [];
  const { data, error } = await supabase
    .from('videos')
    .select('id, description, thumbnail, video_url, likes_count, views_count, created_at')
    .in('id', ids)
    .eq('is_draft', false)
    .eq('is_hidden', false)
    .order('likes_count', { ascending: false });
  if (error) throw error;
  return (data ?? []) as VideoTile[];
}

// ---------- Clip sounds (0184) ----------
// A clip (a live highlight or voice clip, live_highlights) used as a story
// sound. Each clip has at most one sounds row, made on first use by the
// server and credited to the clip's host; its audio_url is the clip's own
// file. The story then points at that row as for any sound.
//
// ApiError codes: clip_not_found (gone, hidden, or a block), clip_private
// (the host's account is private), needs_update (0184 not applied yet).

export type ClipSound = {
  id: Uuid;
  title: string | null;
  audio_url: string;
  cover_url: string | null;
  duration_ms: number;
  plays_count: number;
  host_id: Uuid;
  host: (Pick<UserSummary, 'id' | 'name' | 'handle' | 'avatar_url'> & { is_private?: boolean | null }) | null;
};

const CLIP_SOUND_ERRORS = new Set(['clip_not_found', 'clip_private']);

export async function soundFromHighlight(highlightId: Uuid): Promise<Sound> {
  await requireUid();
  const { data, error, status } = await supabase.rpc('sound_from_highlight', { p_highlight_id: highlightId });
  if (error) {
    if (error.code === 'PGRST202' || error.code === '42883' || status === 404) throw new ApiError('needs_update', error.message, error);
    if (CLIP_SOUND_ERRORS.has(error.message)) throw new ApiError(error.message, error.message, error);
    throw error;
  }
  const row = (Array.isArray(data) ? data[0] : data) as Sound | null;
  if (!row?.id) throw new ApiError('clip_not_found');
  return row;
}

// Clips whose sound can be used, most played first: the "From clips" list
// of the story sound picker. A private account's clips are left out (the
// server refuses them), except your own. Never throws: an error gives an
// empty list.
export async function fetchClipSounds(limit = 40): Promise<ClipSound[]> {
  const me = await uid();
  const { data, error } = await supabase
    .from('live_highlights')
    .select('id, title, audio_url, cover_url, duration_ms, plays_count, host_id, host:profiles!live_highlights_host_id_fkey (id, name, handle, avatar_url, is_private)')
    .eq('is_hidden', false)
    .order('plays_count', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) return [];
  return ((data ?? []) as unknown as ClipSound[]).filter((c) => !!c.audio_url && (c.host_id === me || !c.host?.is_private));
}

// ---------- Your own audio (0186) ----------
// Audio added from the phone for a story (client item 5, 28 Dec 2026): an
// MP3 / M4A file, or a video whose sound is used (its audio_url is then the
// video file; players play just the sound, as for original sounds). Private:
// others hear it only on a story of yours they can see.
//
// ApiError codes: sound_limit, bad_duration, audio_not_uploaded, plus the
// upload's own (file_too_large, quota_exceeded, network, ...).

const MY_SOUND_ERRORS = new Set(['sound_limit', 'bad_duration', 'audio_not_uploaded', 'not_signed_in']);

export async function fetchMySounds(): Promise<Sound[]> {
  const me = await uid();
  if (!me) return [];
  const { data, error } = await supabase
    .from('sounds')
    .select('*')
    .eq('created_by', me)
    .eq('is_upload', true)
    .order('created_at', { ascending: false })
    .limit(100);
  if (error) throw error;
  return (data ?? []) as Sound[];
}

export async function addMySound(media: LocalMedia, title: string, durationS: number, onProgress?: Progress): Promise<Sound> {
  await requireUid();
  const url = await uploadToR2(media, onProgress);
  const { data, error } = await supabase.rpc('add_my_sound', {
    p_audio_url: url,
    p_title: title,
    p_duration: Math.max(1, Math.ceil(durationS)),
  });
  if (error) {
    if (MY_SOUND_ERRORS.has(error.message)) throw new ApiError(error.message, error.message, error);
    throw error;
  }
  return (Array.isArray(data) ? data[0] : data) as Sound;
}

export async function removeMySound(id: Uuid): Promise<void> {
  const me = await requireUid();
  const { error } = await supabase.from('sounds').delete().eq('id', id).eq('created_by', me).eq('is_upload', true);
  if (error) throw error;
}
