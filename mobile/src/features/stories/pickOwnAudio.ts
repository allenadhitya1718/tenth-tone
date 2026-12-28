import { createAudioPlayer } from 'expo-audio';
import * as ImagePicker from 'expo-image-picker';

import { ApiError } from '@/api/client';
import type { LocalMedia } from '@/api/upload';

// Audio from the person's own phone for a story (client item 5, 28 Dec 2026:
// "the user can't add audio from the studio to the story"). Two places it can
// come from: an audio file, or a video in the gallery whose sound is used.
//
// Only kinds that play on both iPhone and Android: MP3, M4A, AAC. An OGG or
// OPUS file (a WhatsApp voice note) plays on Android only, so it is refused
// here rather than silently being mute on an iPhone.
//
// Throws ApiError: bad_type, file_too_large (detail: MB), too_long.

export const AUDIO_MAX_MB = 15;
export const VIDEO_MAX_MB = 60;
export const MAX_SECONDS = 15 * 60;

const TYPE_BY_EXT: Record<string, string> = { mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac' };

export type OwnAudio = { media: LocalMedia; title: string; seconds: number };

const extOf = (name: string) => /\.([A-Za-z0-9]{1,5})$/.exec(name)?.[1].toLowerCase() ?? '';
const titleOf = (name: string) =>
  name
    .replace(/\.[A-Za-z0-9]{1,5}$/, '')
    .replace(/[_]+/g, ' ')
    .trim()
    .slice(0, 100);

// The length, read by loading the file; also proves this phone can play it.
async function secondsOf(uri: string): Promise<number> {
  const player = createAudioPlayer({ uri });
  try {
    for (let i = 0; i < 60; i++) {
      if (player.isLoaded && player.duration > 0) return player.duration;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new ApiError('bad_type');
  } finally {
    player.remove();
  }
}

export async function pickAudioFile(): Promise<OwnAudio | null> {
  const DocumentPicker = await import('expo-document-picker');
  const res = await DocumentPicker.getDocumentAsync({ type: 'audio/*', copyToCacheDirectory: true, multiple: false });
  const a = res.canceled ? null : res.assets?.[0];
  if (!a) return null;
  const type = TYPE_BY_EXT[extOf(a.name || a.uri)];
  if (!type) throw new ApiError('bad_type');
  if ((a.size ?? 0) > AUDIO_MAX_MB * 1024 * 1024) throw new ApiError('file_too_large', String(AUDIO_MAX_MB));
  const seconds = await secondsOf(a.uri);
  if (seconds > MAX_SECONDS) throw new ApiError('too_long');
  return { media: { uri: a.uri, mimeType: type, size: a.size ?? null, name: a.name }, title: titleOf(a.name || ''), seconds };
}

export async function pickVideoSound(): Promise<OwnAudio | null> {
  const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['videos'], allowsEditing: false, quality: 1 });
  const a = res.canceled ? null : res.assets[0];
  if (!a) return null;
  if ((a.fileSize ?? 0) > VIDEO_MAX_MB * 1024 * 1024) throw new ApiError('file_too_large', String(VIDEO_MAX_MB));
  const mime = (a.mimeType ?? 'video/mp4').split(';')[0];
  if (mime !== 'video/mp4' && mime !== 'video/quicktime') throw new ApiError('bad_type');
  const seconds = await secondsOf(a.uri);
  if (seconds > MAX_SECONDS) throw new ApiError('too_long');
  return {
    media: { uri: a.uri, mimeType: mime, size: a.fileSize ?? null, name: a.fileName ?? (mime === 'video/quicktime' ? 'sound.mov' : 'sound.mp4') },
    // A camera file name ("VID_2026…") says nothing: left empty, so it shows
    // as "Original sound · <name>".
    title: '',
    seconds,
  };
}
