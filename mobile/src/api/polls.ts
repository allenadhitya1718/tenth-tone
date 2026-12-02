// Polls, contact cards and documents in chats (0178).
//
// All three are ordinary messages (api/chat.ts sendMessage) with a `meta`
// object; this file reads that object back and holds the poll votes.
//
//   poll     type 'poll',    meta { question, options[], multi }
//   contact  type 'contact', meta { name, phones[{label, number}], emails[{label, address}] }
//   document type 'file',    meta { name, size, mime }, attachment_url = signed chat-media URL
//
// Votes live in chat_poll_votes and are written only by the vote_chat_poll
// RPC (atomic; single-choice polls keep one option). Each vote bumps the
// poll's chat_polls row, and that UPDATE is the realtime signal an open
// thread listens to (subscribeToPollChanges).
//
// ApiError codes thrown here:
//   not_signed_in   (from requireUid)
//   poll_not_found  the poll message was deleted (or you left the chat)
import type { MessageMeta } from './chat';
import { ApiError, listenerTopic, requireUid, supabase } from './client';
import type { Unsubscribe, Uuid } from './types';

export const pollKeys = {
  all: ['chatPolls'] as const,
  votes: (messageId: Uuid) => ['chatPolls', 'votes', messageId] as const,
  support: () => ['chatPolls', 'support'] as const,
};

// ---------- Limits (the server checks the same ones, 0178) ----------

export const POLL_QUESTION_MAX = 200;
export const POLL_OPTION_MAX = 100;
export const POLL_MIN_OPTIONS = 2;
export const POLL_MAX_OPTIONS = 12;
export const DOCUMENT_MAX_BYTES = 25 * 1024 * 1024;

// ---------- Meta ----------

export type PollMeta = { question: string; options: string[]; multi: boolean };
export type ContactPhone = { label?: string; number: string };
export type ContactEmail = { label?: string; address: string };
export type ContactMeta = { name: string; phones: ContactPhone[]; emails: ContactEmail[] };
export type FileMeta = { name: string; size: number; mime: string };

const str = (v: unknown) => (typeof v === 'string' ? v : '');

export function parsePollMeta(meta: MessageMeta | null | undefined): PollMeta | null {
  if (!meta || typeof meta !== 'object') return null;
  const options = Array.isArray(meta.options) ? meta.options.filter((o): o is string => typeof o === 'string') : [];
  const question = str(meta.question);
  if (!question || options.length < POLL_MIN_OPTIONS) return null;
  return { question, options, multi: meta.multi === true };
}

export function parseContactMeta(meta: MessageMeta | null | undefined): ContactMeta | null {
  if (!meta || typeof meta !== 'object') return null;
  const name = str(meta.name);
  if (!name) return null;
  const list = (v: unknown) => (Array.isArray(v) ? (v as Record<string, unknown>[]).filter((x) => x && typeof x === 'object') : []);
  return {
    name,
    phones: list(meta.phones)
      .map((p) => ({ label: str(p.label) || undefined, number: str(p.number) }))
      .filter((p) => p.number),
    emails: list(meta.emails)
      .map((e) => ({ label: str(e.label) || undefined, address: str(e.address) }))
      .filter((e) => e.address),
  };
}

export function parseFileMeta(meta: MessageMeta | null | undefined): FileMeta | null {
  if (!meta || typeof meta !== 'object') return null;
  const name = str(meta.name);
  if (!name) return null;
  return { name, size: typeof meta.size === 'number' ? meta.size : 0, mime: str(meta.mime) };
}

// ---------- Is 0178 applied? ----------

// true once chat_polls exists. Poll, Contact and Document stay hidden in
// the "+" sheet until then (they need messages.meta and the new types).
// A network failure is thrown (so the query retries later), only a missing
// table answers false.
export async function fetchChatExtrasSupport(): Promise<boolean> {
  const { error } = await supabase.from('chat_polls').select('message_id', { head: true }).limit(1);
  if (!error) return true;
  const code = String(error.code ?? '');
  if (code === '42P01' || code === 'PGRST205' || code === 'PGRST202' || /does not exist|schema cache/i.test(error.message ?? '')) {
    return false;
  }
  throw error;
}

// ---------- Votes ----------

export type PollVote = {
  option_idx: number;
  user_id: Uuid;
  created_at: string;
  voter: { id: Uuid; name: string | null; handle?: string | null; avatar_url: string | null } | null;
};

export async function fetchPollVotes(messageId: Uuid): Promise<PollVote[]> {
  const { data, error } = await supabase
    .from('chat_poll_votes')
    .select('option_idx, user_id, created_at, voter:profiles!chat_poll_votes_user_id_fkey ( id, name, handle, avatar_url )')
    .eq('message_id', messageId)
    .order('created_at', { ascending: true });
  if (error) throw error;
  return (data ?? []) as unknown as PollVote[];
}

// Chooses (on) or takes back (off) one option. In a single-choice poll,
// choosing replaces your earlier choice. Returns your options afterwards.
export async function votePoll(messageId: Uuid, option: number, on: boolean): Promise<number[]> {
  await requireUid();
  const { data, error } = await supabase.rpc('vote_chat_poll', {
    p_message_id: messageId,
    p_option: option,
    p_on: on,
  });
  if (error) {
    if (error.code === 'P0002' || /poll_not_found/.test(error.message ?? '')) throw new ApiError('poll_not_found');
    throw error;
  }
  return Array.isArray(data) ? (data as number[]) : [];
}

// Votes changed on some poll of this chat (anyone's, yours included). The
// callback gets the poll's message id. RLS limits the stream to members.
export function subscribeToPollChanges(chatId: Uuid, cb: (messageId: Uuid) => void): Unsubscribe {
  const channel = supabase
    .channel(listenerTopic(`chat-polls:${chatId}`))
    .on(
      'postgres_changes',
      { event: 'UPDATE', schema: 'public', table: 'chat_polls', filter: `chat_id=eq.${chatId}` },
      (payload) => {
        const id = (payload.new as { message_id?: Uuid } | null)?.message_id;
        if (id) cb(id);
      },
    )
    .subscribe();
  return () => {
    void supabase.removeChannel(channel);
  };
}

// The votes grouped per option, in option order (index = option).
export function votesByOption(votes: PollVote[], optionCount: number): PollVote[][] {
  const out: PollVote[][] = Array.from({ length: optionCount }, () => []);
  for (const v of votes) if (v.option_idx >= 0 && v.option_idx < optionCount) out[v.option_idx].push(v);
  return out;
}
