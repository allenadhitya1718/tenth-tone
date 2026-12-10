// Saved places on a person's profile map (client item 9), next to the places
// on their old posts. Backed by supabase/migrations/0182_profile_places.sql,
// which may not be applied yet: reading falls back to the post places only
// (fetch_profile_places, 0101), and writing throws 'places_unavailable'.
//
// ApiError codes introduced here:
//   places_unavailable  0182 is not applied (no profile_places table)
//   place_limit         already 500 saved places
//   place_blocked       the name or note has words FLYP does not allow
//   place_failed        anything else (the message is kept for the log)
// Also thrown: 'not_signed_in' (client.ts).
import type { PostgrestError } from '@supabase/supabase-js';

import { ApiError, requireUid, supabase } from './client';
import { fetchProfilePlaces } from './tags';
import type { Iso, Uuid } from './types';

export { tagKeys } from './tags';

// The limits the database enforces (0182).
export const PLACE_NAME_MAX = 120;
export const PLACE_NOTE_MAX = 200;
export const PLACE_ADDRESS_MAX = 200;
export const PLACES_MAX = 500;

export type MapPlace = {
  kind: 'saved' | 'post';
  // The saved place's id, or the post's id.
  id: Uuid;
  name: string | null;
  address: string | null;
  note: string | null;
  lat: number;
  lng: number;
  thumbnail: string | null;
  video_id: Uuid | null;
  created_at: Iso;
};

export type PlaceInput = { name: string; address?: string | null; lat: number; lng: number; note?: string | null };

function isMissingFunction(e: PostgrestError | null) {
  return e?.code === 'PGRST202' || e?.code === '42883';
}
function isMissingTable(e: PostgrestError | null) {
  return e?.code === 'PGRST205' || e?.code === '42P01';
}

function placeError(e: PostgrestError): ApiError {
  const msg = e.message || '';
  if (isMissingTable(e)) return new ApiError('places_unavailable', msg);
  if (msg.includes('place_limit')) return new ApiError('place_limit', msg);
  if (msg.includes('place_blocked')) return new ApiError('place_blocked', msg);
  return new ApiError('place_failed', msg, e);
}

// Saved places first (newest first), then the places on posts. On a database
// without 0182 only the post places come back.
export async function fetchMapPlaces(userId: Uuid, limit = PLACES_MAX): Promise<MapPlace[]> {
  const { data, error } = await supabase.rpc('fetch_profile_places_v2', { p_user_id: userId, p_limit: limit });
  if (!error) return ((data ?? []) as MapPlace[]).filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
  if (!isMissingFunction(error)) throw error;
  const old = await fetchProfilePlaces(userId, Math.min(limit, 200));
  return old.map((p) => ({
    kind: 'post' as const,
    id: p.video_id,
    name: p.place_name,
    address: null,
    note: null,
    lat: p.lat,
    lng: p.lng,
    thumbnail: p.thumbnail,
    video_id: p.video_id,
    created_at: p.created_at,
  }));
}

const clean = (s: string | null | undefined, max: number) => {
  const v = (s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
  return v || null;
};

function row(p: PlaceInput) {
  return {
    name: (clean(p.name, PLACE_NAME_MAX) ?? '').slice(0, PLACE_NAME_MAX),
    address: clean(p.address, PLACE_ADDRESS_MAX),
    note: clean(p.note, PLACE_NOTE_MAX),
    lat: p.lat,
    lng: p.lng,
  };
}

export async function addSavedPlace(p: PlaceInput): Promise<Uuid> {
  await requireUid();
  const { data, error } = await supabase.from('profile_places').insert(row(p)).select('id').single();
  if (error) throw placeError(error);
  return (data as { id: Uuid }).id;
}

export async function updateSavedPlace(id: Uuid, p: PlaceInput): Promise<void> {
  await requireUid();
  const { error } = await supabase.from('profile_places').update(row(p)).eq('id', id);
  if (error) throw placeError(error);
}

export async function deleteSavedPlace(id: Uuid): Promise<void> {
  await requireUid();
  const { error } = await supabase.from('profile_places').delete().eq('id', id);
  if (error) throw placeError(error);
}
