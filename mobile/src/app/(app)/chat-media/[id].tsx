import { useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';

import { NotFoundState } from '@/components/NotFoundState';
import { MediaLinksDocs } from '@/features/chat/MediaLinksDocs';

// Deep links deliver untrusted strings; chat ids are uuids.
const Params = z.object({ id: z.uuid(), tab: z.enum(['media', 'links', 'docs']).optional() });

export default function ChatMediaRoute() {
  const { t } = useTranslation();
  const parsed = Params.safeParse(useLocalSearchParams());
  if (!parsed.success) {
    return <NotFoundState icon="images-outline" title={t('fix4.notFoundChatTitle')} body={t('fix4.notFoundChatBody')} />;
  }
  return <MediaLinksDocs key={parsed.data.id} chatId={parsed.data.id} initialTab={parsed.data.tab} />;
}
