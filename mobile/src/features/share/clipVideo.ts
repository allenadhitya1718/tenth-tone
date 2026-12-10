import { requireOptionalNativeModule } from 'expo';
import { Asset } from 'expo-asset';
import { Directory, File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';

import type { LiveHighlight } from '@/api/highlights';
import { highlightCoverUri } from '@/features/highlights/HighlightCover';

// "Share as video" (client item 10, like TikTok): a clip (audio + cover) is
// turned into an MP4 with the FLYP logo and the creator's @handle in the
// corner, so it can be posted to apps that only take videos. The native side
// is renderClipVideo in the local module modules/flyp-video-filter (Android:
// MediaCodec + GL + MediaMuxer; iOS: AVAssetWriter + UIKit).
//
// An older build (or an OTA update running on one) has no renderClipVideo:
// then `clipVideoAvailable` is false and the option is not offered.

type RenderClipOptions = {
  audioUri: string;
  imageUri?: string | null;
  logoUri?: string | null;
  outUri: string;
  width: number;
  height: number;
  title?: string | null;
  handle?: string | null;
};

type Native = {
  renderClipVideo?(options: RenderClipOptions): Promise<{ uri: string; durationMs: number }>;
};

const native = Platform.OS === 'web' ? null : requireOptionalNativeModule<Native>('FlypVideoFilter');
// The MP4 goes to other apps through expo-sharing's sheet.
const sharing = Platform.OS === 'web' ? null : requireOptionalNativeModule('ExpoSharing');

export const clipVideoAvailable = typeof native?.renderClipVideo === 'function' && sharing != null;

/** Where it failed, for the message the sheet shows. */
export class ClipVideoError extends Error {
  constructor(
    readonly stage: 'download' | 'render',
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const dir = () => {
  const d = new Directory(Paths.cache, 'clip-video');
  try {
    d.create({ idempotent: true, intermediates: true });
  } catch {}
  return d;
};

const extOf = (url: string, fallback: string) => {
  const m = /\.([a-z0-9]{2,4})(?:\?|#|$)/i.exec(url);
  return m ? m[1]!.toLowerCase() : fallback;
};

async function download(url: string, name: string): Promise<string> {
  const target = new File(dir(), name);
  if (target.exists && (target.size ?? 0) > 0) return target.uri;
  try {
    const file = await File.downloadFileAsync(url, target, { idempotent: true });
    return file.uri;
  } catch (e) {
    // Android may leave a partly written file: never reuse it.
    try {
      if (target.exists) target.delete();
    } catch {}
    throw e;
  }
}

let logoUri: Promise<string | null> | null = null;
function logo(): Promise<string | null> {
  // White FLYP logo on transparent (the one the app draws on its navy card).
  logoUri ??= Asset.fromModule(require('../../../assets/flyp-logo-mark.png'))
    .downloadAsync()
    .then((a) => a.localUri ?? null)
    .catch(() => null);
  return logoUri;
}

/**
 * Makes (or reuses, within this app session's cache) the MP4 for a clip.
 * Returns its file:// uri. Throws ClipVideoError.
 */
export async function makeClipVideo(clip: LiveHighlight): Promise<string> {
  if (!native?.renderClipVideo) throw new ClipVideoError('render', 'ERR_UNAVAILABLE', 'renderClipVideo is not in this build');
  const out = new File(dir(), `flyp-${clip.id}.mp4`);
  if (out.exists && (out.size ?? 0) > 0) return out.uri;

  const cover = highlightCoverUri(clip.cover_url, clip.host?.avatar_url);
  let audioUri: string;
  let imageUri: string | null = null;
  try {
    const [a, c] = await Promise.all([
      download(clip.audio_url, `a-${clip.id}.${extOf(clip.audio_url, 'm4a')}`),
      // A cover that won't download is not fatal: the branded card is drawn instead.
      cover ? download(cover, `c-${clip.id}.${extOf(cover, 'jpg')}`).catch(() => null) : Promise.resolve(null),
    ]);
    audioUri = a;
    imageUri = c;
  } catch (e) {
    throw new ClipVideoError('download', 'ERR_DOWNLOAD', (e as Error)?.message ?? String(e));
  }

  try {
    const res = await native.renderClipVideo({
      audioUri,
      imageUri,
      logoUri: await logo(),
      outUri: out.uri,
      width: 720,
      height: 1280,
      title: clip.title?.trim() || null,
      handle: clip.host?.handle ?? null,
    });
    return res.uri.startsWith('file://') ? res.uri : `file://${res.uri}`;
  } catch (e) {
    const code = (e as { code?: string })?.code ?? 'ERR_CLIP_EXPORT';
    throw new ClipVideoError('render', code, (e as Error)?.message ?? String(e));
  }
}

/** Opens the system share sheet with the MP4. Resolves when the sheet closes. */
export async function shareClipVideo(uri: string, dialogTitle: string): Promise<void> {
  const Sharing = await import('expo-sharing');
  await Sharing.shareAsync(uri, { mimeType: 'video/mp4', UTI: 'public.mpeg-4', dialogTitle });
}
