import type { TFunction } from 'i18next';
import { router } from 'expo-router';

import { ApiError } from '@/api/client';
import { soundFromHighlight, type Sound } from '@/api/sounds';
import { showAlert } from '@/components/Dialog';

import { setPendingStorySound } from './pendingStorySound';

// Client item 6 (Dec 2026): take the sound of a clip and use it on your own
// story, as on Snapchat / TikTok. A clip's sound row (0184) usually has no
// title of its own; it is then "Original sound · <host>".

/** The name to show for a sound: its title, else "Original sound". */
export function soundTitle(s: { title?: string | null }, t: TFunction): string {
  return s.title?.trim() || t('stories.originalSound');
}

/** One line: "<title> · <author>". */
export function soundLine(s: { title?: string | null; author_name?: string | null }, t: TFunction): string {
  return [soundTitle(s, t), s.author_name?.trim()].filter(Boolean).join(' · ');
}

/** Says why a clip's sound could not be used. */
export function showClipSoundError(e: unknown, t: TFunction) {
  const code = e instanceof ApiError ? e.code : '';
  const key =
    code === 'needs_update'
      ? 'stories.clipSoundNeedsUpdate'
      : code === 'clip_private'
        ? 'stories.clipSoundPrivate'
        : code === 'clip_not_found'
          ? 'stories.clipSoundGone'
          : 'stories.clipSoundFailed';
  if (key === 'stories.clipSoundFailed') console.warn('clip sound:', (e as Error)?.message ?? e);
  showAlert(t(key));
}

/** Opens a new story with this sound already chosen. */
export function openStoryWithSound(sound: Sound) {
  setPendingStorySound(sound);
  router.push('/stories/new');
}

/** Turns a clip into a sound (made once, on the server) and opens a new
 *  story with it. Resolves false when it failed (the person was told). */
export async function openStoryWithClipSound(highlightId: string, t: TFunction): Promise<boolean> {
  try {
    const sound = await soundFromHighlight(highlightId);
    openStoryWithSound(sound);
    return true;
  } catch (e) {
    showClipSoundError(e, t);
    return false;
  }
}
