import type { TFunction } from 'i18next';

import {
  DM_FALLBACK_TITLE,
  GROUP_FALLBACK_TITLE,
  type LastMessage,
  type Message,
  type MessageType,
  type ReplyTarget,
} from '@/api/chat';

// A call row carries JSON in `text` (0045), not a sentence. Printing it raw
// showed {"kind":"video",...} in the inbox, so it is read here instead.
type CallInfo = { kind?: string; status?: string; seconds?: number; answered?: boolean };

export function parseCall(text: string | null | undefined): CallInfo {
  try {
    const v = JSON.parse(text || '{}') as unknown;
    return v && typeof v === 'object' ? (v as CallInfo) : {};
  } catch {
    return {};
  }
}

// Nobody picked up: rung out ('missed'), or the caller hung up while it
// rang. Before 0150 the second case was recorded as 'ended' with no
// duration; since 0150 the server writes 'missed' for it and an 'answered'
// flag on every record.
export function isMissedCall(info: CallInfo) {
  if (info.status === 'missed') return true;
  return info.status === 'ended' && info.answered !== true && !Number(info.seconds);
}

// As WhatsApp: the person rung sees "Missed voice call", the caller sees
// "Voice call · No answer". Without `mine` (the inbox preview) the neutral
// "Missed voice call".
export function callLabel(info: CallInfo, t: TFunction, mine?: boolean) {
  const video = info.kind === 'video';
  if (info.status === 'declined') return t('chat.callDeclined');
  if (isMissedCall(info)) {
    if (mine) return video ? t('callLog.noAnswerVideo') : t('callLog.noAnswerVoice');
    return video ? t('callLog.missedVideo') : t('callLog.missedVoice');
  }
  return video ? t('chat.callVideo') : t('chat.callVoice');
}

// A group change line (0147): `text` is JSON written by the server, e.g.
// {"group":"renamed","actor":..,"actor_name":"Allen","name":"Trip"}, so each
// app shows it in its own language. Anything that is not such JSON is shown
// as it is (older system rows were plain sentences).
type GroupEvent = {
  group?: string;
  actor?: string;
  actor_name?: string;
  target?: string;
  target_name?: string;
  name?: string;
  // 0149 theme_changed: the new theme key, or 'default'.
  theme?: string;
  // 0181 disappearing: 'off' | '24h' | '7d' | 'seen'.
  mode?: string;
  targets?: { id?: string; name?: string }[];
};

function parseGroupEvent(text: string | null | undefined): GroupEvent | null {
  if (!text || text[0] !== '{') return null;
  try {
    const v = JSON.parse(text) as unknown;
    return v && typeof v === 'object' && typeof (v as GroupEvent).group === 'string' ? (v as GroupEvent) : null;
  } catch {
    return null;
  }
}

export function systemLabel(text: string | null | undefined, t: TFunction): string {
  const ev = parseGroupEvent(text);
  if (!ev) return (text || '').replace(/\s+/g, ' ').trim();
  const someone = t('groupInfo.sys.someone');
  const actor = ev.actor_name || someone;
  const target = ev.target_name || someone;
  switch (ev.group) {
    case 'renamed':
      return t('groupInfo.sys.renamed', { actor, name: ev.name || '' });
    case 'photo_changed':
      return t('groupInfo.sys.photoChanged', { actor });
    case 'photo_removed':
      return t('groupInfo.sys.photoRemoved', { actor });
    case 'added': {
      const names = (ev.targets ?? []).map((x) => x.name || someone);
      return t('groupInfo.sys.added', { actor, names: names.join(t('groupInfo.sys.listSeparator')) || someone });
    }
    case 'removed':
      return t('groupInfo.sys.removed', { actor, target });
    case 'admin_added':
      return t('groupInfo.sys.adminAdded', { actor, target });
    case 'admin_removed':
      return t('groupInfo.sys.adminRemoved', { actor, target });
    case 'left':
      return t('groupInfo.sys.left', { actor });
    case 'owner_changed':
      return t('groupInfo.sys.ownerChanged', { actor });
    case 'theme_changed':
      return ev.theme === 'default'
        ? t('chatTheme.sys.reset', { actor })
        : t('chatTheme.sys.changed', { actor });
    case 'disappearing':
      return ev.mode === 'off' || !ev.mode
        ? t('chatDisappear.sysOff', { actor })
        : t('chatDisappear.sysOn', { actor, mode: disappearingLabel(ev.mode, t) });
    default:
      return t('groupInfo.sys.updated');
  }
}

// 0181: "24 hours", "7 days", "After seen", "Off".
export function disappearingLabel(mode: string | null | undefined, t: TFunction): string {
  switch (mode) {
    case '24h':
      return t('chatDisappear.h24');
    case '7d':
      return t('chatDisappear.d7');
    case 'seen':
      return t('chatDisappear.seen');
    default:
      return t('chatDisappear.off');
  }
}

// One line describing a message, for the inbox row, the reply quote and the
// reply bar. Media gets a label: an image's "text" is empty and a voice
// note's URL is meaningless to a person.
export function previewText(
  m: Pick<LastMessage | Message | ReplyTarget, 'type' | 'text'> | null | undefined,
  t: TFunction,
): string {
  if (!m) return t('chat.startConversation');
  const kind: MessageType = m.type || 'text';
  if (kind === 'voice') return `🎤 ${t('chat.voiceMessage')}`;
  if (kind === 'image') return `📷 ${t('chat.photo')}`;
  if (kind === 'video') return `🎥 ${t('chat.video')}`;
  if (kind === 'location') return `📍 ${t('chat.location')}`;
  // The text of a GIF is the GIF's title from KLIPY, not something anyone wrote.
  if (kind === 'gif') return t('gif.preview');
  // 0146: a shared video's text is only its link.
  if (kind === 'video_share') return `🎬 ${t('sendTo.sharedVideo')}`;
  // 0151: a story reply's text is the reply itself.
  if (kind === 'story_reply') return t('storyReply.preview', { text: (m.text || '').replace(/\s+/g, ' ').trim().slice(0, 60) });
  if (kind === 'file') return `📎 ${m.text || t('chat.file')}`;
  // 0178: a poll's text is its question, a contact card's the person's name.
  if (kind === 'poll') return `📊 ${t('attach.polls.preview', { question: (m.text || '').replace(/\s+/g, ' ').trim().slice(0, 70) })}`;
  if (kind === 'contact') return `👤 ${(m.text || '').replace(/\s+/g, ' ').trim().slice(0, 70) || t('attach.contacts.title')}`;
  if (kind === 'call') {
    const info = parseCall(m.text);
    return `${info.kind === 'video' ? '📹' : '📞'} ${callLabel(info, t)}`;
  }
  if (kind === 'system') return systemLabel(m.text, t).slice(0, 80);
  return (m.text || '').replace(/\s+/g, ' ').trim().slice(0, 80);
}

export function clockTime(iso: string, locale: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
}

export function dayKey(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

// "Today", "Yesterday", or the date. A long thread was one unbroken run of
// bubbles with only clock times before the web app added these.
export function dayLabel(iso: string, t: TFunction, locale: string) {
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return t('chat.today');
  if (d.toDateString() === yesterday.toDateString()) return t('chat.yesterday');
  const sameYear = d.getFullYear() === today.getFullYear();
  return d.toLocaleDateString(locale, { day: 'numeric', month: 'long', year: sameYear ? undefined : 'numeric' });
}

export function formatDuration(seconds: number) {
  const s = Math.max(0, Math.floor(seconds || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

// The first letter of a name, for an avatar without a photo.
export function initial(name: string | null | undefined) {
  return Array.from((name || '').trim())[0]?.toUpperCase() ?? '?';
}

// The API keeps the web app's Arabic fallback titles ("group", "chat");
// translated here so an English screen does not show Arabic words.
export function translateTitle(title: string, t: TFunction) {
  if (title === GROUP_FALLBACK_TITLE) return t('chat.groupFallback');
  if (title === DM_FALLBACK_TITLE) return t('chat.dmFallback');
  return title;
}
