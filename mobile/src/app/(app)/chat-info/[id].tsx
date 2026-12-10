import { useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';

import { NotFoundState } from '@/components/NotFoundState';
import { ChatInfoScreen } from '@/features/chat/ChatInfoScreen';

// Deep links deliver untrusted strings; chat ids are uuids.
const Params = z.object({ id: z.uuid() });

// Group Info for a group, chat info (media, disappearing messages, theme,
// profile) for a direct chat.
export default function ChatInfoRoute() {
  const { t } = useTranslation();
  const parsed = Params.safeParse(useLocalSearchParams());
  if (!parsed.success) {
    return <NotFoundState icon="people-outline" title={t('groupInfo.goneTitle')} body={t('groupInfo.goneBody')} />;
  }
  return <ChatInfoScreen key={parsed.data.id} chatId={parsed.data.id} />;
}
