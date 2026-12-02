import { useLocalSearchParams } from 'expo-router';

import { CommentsSheet } from '@/features/comments/CommentsSheet';

// /comments/<videoId>, or /comments/<highlightId>?k=clip for a highlight or
// voice clip (0177).
export default function CommentsRoute() {
  const { id, k } = useLocalSearchParams<{ id: string; k?: string }>();
  return <CommentsSheet videoId={String(id)} kind={k === 'clip' ? 'clip' : 'video'} />;
}
