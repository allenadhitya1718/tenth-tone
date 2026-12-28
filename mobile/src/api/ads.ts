// Ads (0187; client item 6, 28 Dec 2026): people promote a business, their
// profile or a clip, an admin approves it, and it shows in For You marked
// "Ad". Nothing shows until an admin turns ads on in the admin panel. No
// payment anywhere: paid promotion inside the app needs in-app purchase
// (App Review 3.1.3(g)).
//
// ApiError codes: bad_headline, body_too_long, bad_dates, bad_link,
// image_required, image_not_uploaded, bad_clip, private_account,
// too_many_ads, ad_not_found, not_allowed, content_blocked.

import { ApiError, requireUid, supabase } from './client';
import { checkImage } from './moderation';
import type { Iso, UserSummary, Uuid } from './types';
import { type LocalMedia, uploadToStorage } from './upload';

export type AdKind = 'business' | 'profile' | 'clip';
export type AdCta = 'more' | 'shop' | 'book' | 'contact' | 'download' | 'follow' | 'listen';
export type AdState = 'pending' | 'rejected' | 'stopped' | 'ended' | 'paused' | 'scheduled' | 'running';
export type AdLang = 'ar' | 'en' | 'zh' | 'hi' | 'ur' | 'fr' | 'es' | 'tr' | 'id';

/** What a viewer gets. */
export type FeedAd = {
  id: Uuid;
  kind: AdKind;
  headline: string;
  body: string;
  image_url: string | null;
  link_url: string | null;
  cta: AdCta;
  highlight_id: Uuid | null;
  owner: UserSummary | null;
  clip: { id: Uuid; title: string | null; cover_url: string | null } | null;
};

/** What its owner gets. */
export type MyAd = FeedAd & {
  langs: AdLang[] | null;
  starts_on: string;
  ends_on: string;
  state: AdState;
  paused: boolean;
  review_note: string | null;
  views: number;
  taps: number;
  created_at: Iso;
  days: { day: string; views: number; taps: number }[];
};

export type AdDraft = {
  kind: AdKind;
  headline: string;
  body: string;
  image_url: string | null;
  link_url: string | null;
  cta: AdCta;
  highlight_id: Uuid | null;
  langs: AdLang[] | null;
  /** Days it runs, counted from the day it is approved. */
  days: number;
};

export const adKeys = {
  mine: () => ['ads', 'mine'] as const,
  feed: (lang: string) => ['ads', 'feed', lang] as const,
};

function asAdError(e: { message?: string }): Error {
  const m = e.message ?? '';
  return /^[a-z_]+$/.test(m) ? new ApiError(m, m, e) : (e as Error);
}

export async function fetchMyAds(): Promise<MyAd[]> {
  const { data, error } = await supabase.rpc('my_ads');
  if (error) throw asAdError(error);
  return (data ?? []) as MyAd[];
}

// The server's day is UTC, so the dates are counted in UTC too.
const utcDay = (plus: number) => new Date(Date.now() + plus * 86_400_000).toISOString().slice(0, 10);

/** Days an ad runs, both ends included. */
export const adLength = (a: Pick<MyAd, 'starts_on' | 'ends_on'>) =>
  Math.round((Date.parse(a.ends_on) - Date.parse(a.starts_on)) / 86_400_000) + 1;

/** Makes an ad (id null) or changes one; either way it goes to review. */
export async function saveAd(id: Uuid | null, { days, ...d }: AdDraft, picture: LocalMedia | null): Promise<MyAd> {
  const me = await requireUid();
  let image_url = d.image_url;
  if (picture) {
    const verdict = await checkImage('live_cover', picture);
    if (verdict.blocked) throw new ApiError('content_blocked', verdict.message ?? undefined);
    image_url = await uploadToStorage('ads', picture, { prefix: me });
  }
  const { data, error } = await supabase.rpc('save_ad', { p_id: id, p: { ...d, image_url, starts_on: utcDay(0), ends_on: utcDay(days - 1) } });
  if (error) throw asAdError(error);
  return data as MyAd;
}

export async function setAdPaused(id: Uuid, paused: boolean): Promise<void> {
  const { error } = await supabase.rpc('set_ad_paused', { p_id: id, p_paused: paused });
  if (error) throw asAdError(error);
}

export async function deleteAd(id: Uuid): Promise<void> {
  const { error } = await supabase.rpc('delete_ad', { p_id: id });
  if (error) throw asAdError(error);
}

/** Ads for the feed: one after every `every_n` clips; 0 = ads are off. */
export async function fetchFeedAds(lang: string): Promise<{ every_n: number; ads: FeedAd[] }> {
  const { data, error } = await supabase.rpc('fetch_feed_ads', { p_lang: lang, p_limit: 10 });
  if (error) throw error;
  return (data ?? { every_n: 0, ads: [] }) as { every_n: number; ads: FeedAd[] };
}

/** Counted once per person per day on the server; never throws. */
export function countAd(id: Uuid, kind: 'view' | 'tap') {
  void supabase.rpc('ad_event', { p_id: id, p_kind: kind }).then(
    () => {},
    () => {},
  );
}
