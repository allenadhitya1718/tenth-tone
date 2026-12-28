import * as ImageManipulator from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ApiError } from '@/api/client';
import { isCommentBlocked } from '@/api/comments';
import { sendLiveFile, sendLivePhoto } from '@/api/live';
import { showAlert } from '@/components/Dialog';
import { documentsAvailable, pickDocument, PickerError } from '@/features/chat/attachPickers';
import { reportError } from '@/lib/errorReport';

const MAX_SIDE = 1440;
// iOS cannot open a system picker while the choice dialog is still closing.
const AFTER_DIALOG_MS = 400;

// The host's paperclip in the live's comment box (client item 3, 28 Dec 2026:
// "the host can send attachments in the live, photos and files"). The host's
// microphone keeps running while a picker is open.
export function useHostAttach(liveId: string, removeLine: (id: string) => void) {
  const { t } = useTranslation();
  const [sending, setSending] = useState(false);

  const run = useCallback(
    async (job: () => Promise<unknown>) => {
      try {
        await job();
      } catch (e) {
        const code = e instanceof ApiError || e instanceof PickerError ? e.code : '';
        if (code === 'content_blocked') showAlert(t('liveAttach.blocked'));
        else if (code === 'file_type') showAlert(t('liveAttach.badType'));
        else if (code === 'file_too_large') showAlert(t('myAudio.tooBig', { mb: 25 }));
        else if (isCommentBlocked(e)) showAlert(t('comments.blocked'), t('comments.blockedBody'));
        else {
          reportError('handled', e, false, 'live-attach');
          showAlert(t('liveAttach.failed'));
        }
      } finally {
        setSending(false);
      }
    },
    [t],
  );

  const open = useCallback(() => {
    if (sending) return;
    const withdrawn = (id: string, message: string | null) => {
      removeLine(id);
      showAlert(t('live.chat.withdrawn'), message ?? undefined);
    };
    const photo = async () => {
      const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 1 });
      const a = res.canceled ? null : res.assets[0];
      if (!a) return;
      setSending(true);
      const resize = Math.max(a.width, a.height) > MAX_SIDE ? [{ resize: a.width >= a.height ? { width: MAX_SIDE } : { height: MAX_SIDE } }] : [];
      const out = await ImageManipulator.manipulateAsync(a.uri, resize, { compress: 0.85, format: ImageManipulator.SaveFormat.JPEG });
      await sendLivePhoto(liveId, { uri: out.uri, mimeType: 'image/jpeg', name: 'photo.jpg' }, t('liveAttach.photo'), withdrawn);
    };
    const file = async () => {
      const doc = await pickDocument();
      if (!doc) return;
      setSending(true);
      await sendLiveFile(liveId, doc.media, doc.meta, withdrawn);
    };
    const later = (job: () => Promise<unknown>) => () => void setTimeout(() => void run(job), AFTER_DIALOG_MS);
    showAlert(t('liveAttach.open'), t('liveAttach.sub'), [
      { text: t('liveAttach.photo'), onPress: later(photo) },
      ...(documentsAvailable() ? [{ text: t('liveAttach.file'), onPress: later(file) }] : []),
      { text: t('liveAttach.cancel'), style: 'cancel' as const },
    ]);
  }, [sending, liveId, removeLine, run, t]);

  return { open, sending };
}
