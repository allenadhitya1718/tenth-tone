import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { AppState } from 'react-native';

import { fetchChatExtrasSupport, pollKeys, subscribeToPollChanges } from '@/api/polls';

// Whether the server has 0178 (polls, contact cards, documents). Until it
// does, the "+" sheet simply does not show Poll, Contact or Document. Asked
// once per session; a failed check (offline) is asked again later and
// counts as "not yet" meanwhile.
export function useChatExtrasSupport(): boolean {
  const q = useQuery({
    queryKey: pollKeys.support(),
    queryFn: fetchChatExtrasSupport,
    staleTime: Infinity,
    gcTime: Infinity,
    retry: 2,
  });
  return q.data === true;
}

// Votes made by anyone while the thread is open show up at once: each vote
// bumps the poll's chat_polls row, and that refreshes the poll's votes. Back
// from the background, every poll is checked again.
export function usePollLive(chatId: string, enabled: boolean) {
  const qc = useQueryClient();
  useEffect(() => {
    if (!chatId || !enabled) return;
    const unsub = subscribeToPollChanges(chatId, (messageId) => {
      void qc.invalidateQueries({ queryKey: pollKeys.votes(messageId) });
    });
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') void qc.invalidateQueries({ queryKey: [...pollKeys.all, 'votes'] });
    });
    return () => {
      unsub();
      sub.remove();
    };
  }, [chatId, enabled, qc]);
}
