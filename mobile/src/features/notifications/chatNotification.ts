// WhatsApp-style message notifications (client round 4). Safe to import from
// the headless background task: no React, no router.
//
// Android: send-push sends a message as a DATA-ONLY push to an app that said
// it can draw one (push_tokens.caps 'chat_style', 0160). The background task
// (features/call/background.ts) hands it here, and this file draws ONE
// conversation notification per chat in Android's messaging style: the
// sender's photo, the last few messages (group chats name each sender), a
// Reply box and Mark as read. Replying sends the message without opening the
// app and adds it to the conversation, as WhatsApp does.
//
// iPhone: iOS draws the push itself; the app registers the 'chat_message'
// category with Reply (text input) and Mark as read (push.ts), and the
// answers arrive here through handleChatResponse.
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import notifee, {
  AndroidCategory,
  AndroidStyle,
  AndroidVisibility,
  type AndroidMessagingStyleMessage,
  type Notification as KitNotification,
} from 'react-native-notify-kit';

import { markChatRead, sendMessage } from '@/api/chat';
import { markNotificationsRead } from '@/api/notifications';

export const IOS_CHAT_CATEGORY = 'chat_message';
export const CHAT_ACTION_REPLY = 'chat_reply';
export const CHAT_ACTION_READ = 'chat_read';
// push.ts creates it (high importance, sound, private on the lock screen).
export const CHAT_CHANNEL = 'chats';

const HISTORY = 7;
const historyKey = (chatId: string) => `tt-chat-notif:${chatId}`;
export const chatNotificationId = (chatId: string) => `chat_${chatId}`;
// WhatsApp bundles several chats under one "N messages from M chats" line.
const GROUP_ID = 'flyp_chats';
const SUMMARY_ID = 'chat_summary';
const OPEN_KEY = 'tt-chat-notif-open';
// "{n} messages from {c} chats" and "{n} new messages" in the app's
// language: written by the running app (saveChatLabels, from i18n) and by
// send-push's data, read here where i18n is not loaded (headless task).
const SUMMARY_LABEL_KEY = 'tt-chat-summary-label';
const COUNT_LABEL_KEY = 'tt-chat-count-label';

type Line = { text: string; at: number; mine: boolean; senderId?: string; name?: string; avatar?: string; notificationId?: string };

export type ChatPush = {
  chatId: string;
  route: string;
  notificationId: string;
  senderId: string;
  senderName: string;
  senderAvatar: string;
  text: string;
  chatTitle: string;
  isGroup: boolean;
  sentAt: number;
  replyLabel: string;
  readLabel: string;
  youLabel: string;
  summaryLabel?: string;
  countLabel?: string;
  // Unread messages in this chat by the server's count (0 = not sent).
  unread: number;
};

const str = (v: unknown) => (typeof v === 'string' ? v : '');
// Titles, bodies and message lines are read as simple HTML on Android.
const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function parseChatPush(d: Record<string, unknown>): ChatPush | null {
  if (d.kind !== 'chat_message' || !str(d.chat_id)) return null;
  return {
    chatId: str(d.chat_id),
    route: str(d.route) || `/chat/${str(d.chat_id)}`,
    notificationId: str(d.notification_id),
    senderId: str(d.sender_id),
    senderName: str(d.sender_name) || 'FLYP',
    senderAvatar: str(d.sender_avatar),
    text: str(d.msg_text),
    chatTitle: str(d.chat_title),
    isGroup: d.is_group === '1',
    sentAt: Number(d.sent_at) || Date.now(),
    replyLabel: str(d.reply_label) || 'Reply',
    readLabel: str(d.read_label) || 'Mark as read',
    youLabel: str(d.you_label) || 'You',
    summaryLabel: str(d.summary_label),
    countLabel: str(d.count_label),
    unread: Number(d.unread_count) || 0,
  };
}

/** The running app stores the two bundle labels in its language (push.ts). */
export async function saveChatLabels(count: string, summary: string): Promise<void> {
  const pairs: [string, string][] = [];
  if (count.includes('{n}')) pairs.push([COUNT_LABEL_KEY, count]);
  if (summary.includes('{n}')) pairs.push([SUMMARY_LABEL_KEY, summary]);
  if (pairs.length) await AsyncStorage.multiSet(pairs).catch(() => {});
}

const label = async (key: string, fallback: string) => (await AsyncStorage.getItem(key).catch(() => null)) || fallback;
const fillIn = (template: string, n: number, c = 0) => template.replace('{n}', String(n)).replace('{c}', String(c));

async function readHistory(chatId: string): Promise<Line[]> {
  try {
    const raw = await AsyncStorage.getItem(historyKey(chatId));
    const list = raw ? (JSON.parse(raw) as Line[]) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

const writeHistory = (chatId: string, lines: Line[]) =>
  AsyncStorage.setItem(historyKey(chatId), JSON.stringify(lines.slice(-HISTORY))).catch(() => {});

// The data a conversation notification carries, kept so a reply can redraw it.
type Meta = Omit<ChatPush, 'text' | 'senderId' | 'senderName' | 'senderAvatar' | 'notificationId' | 'sentAt' | 'unread'> & {
  senderName: string;
  senderAvatar: string;
};

// `unread`: how many of this chat's messages are new; 2 or more reads
// "3 new messages" under the name, as WhatsApp shows.
async function draw(meta: Meta, lines: Line[], quiet: boolean, unread: number) {
  const last = lines[lines.length - 1];
  const countLine = unread > 1 ? fillIn(await label(COUNT_LABEL_KEY, '{n} new messages'), unread) : '';
  const messages: AndroidMessagingStyleMessage[] = lines.map((l) => ({
    text: esc(l.text),
    timestamp: l.at,
    // No person = a message from this phone's owner ("You").
    ...(l.mine ? {} : { person: { id: l.senderId || l.name || 'x', name: l.name || meta.senderName, ...(l.avatar ? { icon: l.avatar } : {}) } }),
  }));
  const title = meta.isGroup ? meta.chatTitle : meta.senderName;
  const n: KitNotification = {
    id: chatNotificationId(meta.chatId),
    title: esc(title),
    // Android shows it next to the app name: "FLYP · 3 new messages".
    ...(countLine ? { subtitle: esc(countLine) } : {}),
    body: esc(last ? (meta.isGroup && !last.mine ? `${last.name}: ${last.text}` : last.text) : ''),
    data: {
      kind: 'chat_message',
      chat_id: meta.chatId,
      route: meta.route,
      chat_title: meta.chatTitle,
      is_group: meta.isGroup ? '1' : '0',
      sender_name: meta.senderName,
      sender_avatar: meta.senderAvatar,
      reply_label: meta.replyLabel,
      read_label: meta.readLabel,
      you_label: meta.youLabel,
    },
    android: {
      channelId: CHAT_CHANNEL,
      // The white FLYP wave (expo-notifications 'icon' in app.json). Without
      // it Android drew the colour app icon as a plain white square (phone
      // test, 3 Dec 2026). Only builds that have the drawable get this code:
      // it changes the native fingerprint.
      smallIcon: 'notification_icon',
      color: '#1E56D6',
      category: AndroidCategory.MESSAGE,
      groupId: GROUP_ID,
      visibility: AndroidVisibility.PRIVATE,
      // A reply redraws without a second sound; a new message alerts again.
      onlyAlertOnce: quiet,
      autoCancel: true,
      showTimestamp: true,
      timestamp: last?.at ?? Date.now(),
      ...(!meta.isGroup && meta.senderAvatar ? { largeIcon: meta.senderAvatar, circularLargeIcon: true } : {}),
      style: {
        type: AndroidStyle.MESSAGING,
        person: { name: meta.youLabel },
        messages,
        ...(meta.isGroup ? { title: esc(meta.chatTitle), group: true } : {}),
      },
      pressAction: { id: 'default', launchActivity: 'default' },
      actions: [
        {
          title: meta.replyLabel,
          pressAction: { id: CHAT_ACTION_REPLY },
          input: { placeholder: meta.replyLabel, allowFreeFormInput: true },
        },
        { title: meta.readLabel, pressAction: { id: CHAT_ACTION_READ } },
      ],
    },
  };
  await notifee.displayNotification(n);
  await trackOpen(meta.chatId, {
    title: title || meta.senderName,
    count: unread,
    last: last ? (meta.isGroup && !last.mine && last.name ? `${last.name}: ${last.text}` : last.text) : '',
    at: last?.at ?? Date.now(),
  });
  if (meta.summaryLabel) await AsyncStorage.setItem(SUMMARY_LABEL_KEY, meta.summaryLabel).catch(() => {});
  await drawSummary();
}

// ---------- the bundle summary ----------

// One per chat with a notification in the shade: its name, unread count
// (not capped by the HISTORY lines kept), its last line and when.
type OpenChat = { chatId: string; title: string; count: number; last?: string; at?: number };

async function readOpen(): Promise<OpenChat[]> {
  try {
    const raw = await AsyncStorage.getItem(OPEN_KEY);
    const list = raw ? (JSON.parse(raw) as OpenChat[]) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

async function trackOpen(chatId: string, entry: Omit<OpenChat, 'chatId'> | null) {
  const list = (await readOpen()).filter((c) => c.chatId !== chatId);
  if (entry) list.push({ chatId, ...entry });
  await AsyncStorage.setItem(OPEN_KEY, JSON.stringify(list.slice(-20))).catch(() => {});
}

const unreadIn = async (chatId: string) => (await readOpen()).find((c) => c.chatId === chatId)?.count ?? 0;

// Two or more chats with notifications: one summary on top of them, as
// WhatsApp shows. One chat: no summary.
async function drawSummary() {
  const open = await readOpen();
  if (open.length < 2) {
    await notifee.cancelNotification(SUMMARY_ID).catch(() => {});
    return;
  }
  // Newest chat first; a chat already answered from the shade still counts once.
  const chats = [...open].sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  const messages = chats.reduce((n, c) => n + Math.max(c.count, 1), 0);
  const text = fillIn(await label(SUMMARY_LABEL_KEY, '{n} messages from {c} chats'), messages, chats.length);
  await notifee.displayNotification({
    id: SUMMARY_ID,
    title: 'FLYP',
    body: text,
    android: {
      smallIcon: 'notification_icon', // white FLYP wave, see chatNotification.ts
      channelId: CHAT_CHANNEL,
      groupId: GROUP_ID,
      groupSummary: true,
      onlyAlertOnce: true,
      autoCancel: true,
      visibility: AndroidVisibility.PRIVATE,
      showTimestamp: true,
      timestamp: chats[0]?.at ?? Date.now(),
      pressAction: { id: 'default', launchActivity: 'default' },
      // Shown where the bundle is collapsed: "Sara: see you at 8".
      style: {
        type: AndroidStyle.INBOX,
        lines: chats.slice(0, 6).map((c) => esc(c.last ? `${c.title}: ${c.last}` : c.title)),
        summary: esc(text),
      },
    },
    data: { kind: 'chat_message', route: '/inbox' },
  });
}

/** A message push arrived: add it to its chat's notification (Android). */
export async function showChatMessage(c: ChatPush): Promise<void> {
  if (Platform.OS !== 'android') return;
  const lines = await readHistory(c.chatId);
  // The same push delivered twice is drawn once.
  if (c.notificationId && lines.some((l) => l.notificationId === c.notificationId)) return;
  lines.push({
    text: c.text,
    at: c.sentAt,
    mine: false,
    senderId: c.senderId,
    name: c.senderName,
    avatar: c.senderAvatar,
    notificationId: c.notificationId,
  });
  await writeHistory(c.chatId, lines);
  // The server's count when it sent one (it knows about messages this phone
  // never got a push for), else one more than this notification already said.
  const unread = Math.max(c.unread, (await unreadIn(c.chatId)) + 1);
  if (c.countLabel) await AsyncStorage.setItem(COUNT_LABEL_KEY, c.countLabel).catch(() => {});
  await draw(c, lines.slice(-HISTORY), false, unread);
}

/**
 * The chat was opened or read (here or on another phone): take its
 * notifications away, the app-drawn one and any the system drew from a push.
 * Never throws; safe in the background task.
 */
export async function clearChatNotification(chatId: string): Promise<void> {
  try {
    if (Platform.OS === 'android') await notifee.cancelNotification(chatNotificationId(chatId));
  } catch {}
  await AsyncStorage.removeItem(historyKey(chatId)).catch(() => {});
  if (Platform.OS === 'android') {
    await trackOpen(chatId, null);
    await drawSummary().catch(() => {});
  }
  try {
    const shown = await Notifications.getPresentedNotificationsAsync();
    await Promise.all(
      shown
        .filter((n) => {
          const d = (n.request.content.data ?? {}) as Record<string, unknown>;
          const route = typeof d.route === 'string' ? d.route : '';
          return n.request.identifier === chatNotificationId(chatId) || d.chat_id === chatId || route === `/chat/${chatId}`;
        })
        .map((n) => Notifications.dismissNotificationAsync(n.request.identifier).catch(() => {})),
    );
  } catch {}
}

async function markRead(chatId: string, lines: Line[]) {
  const ids = lines.map((l) => l.notificationId).filter((x): x is string => !!x);
  await Promise.all([markChatRead(chatId), ids.length ? markNotificationsRead(ids.slice(0, 50)).catch(() => 0) : 0]);
}

/**
 * Reply or Mark as read pressed on a chat notification (Android, from the
 * notification's own data; iPhone, from the push's data). Never opens the app.
 */
const handled = new Map<string, number>();

export async function handleChatAction(action: string, data: Record<string, unknown>, input?: string): Promise<void> {
  const chatId = str(data.chat_id);
  if (!chatId) return;
  // The same press can reach both the app's listener and the background task.
  const key = `${action}:${chatId}:${input ?? ''}`;
  const last = handled.get(key);
  handled.set(key, Date.now());
  if (last && Date.now() - last < 10_000) return;
  const lines = await readHistory(chatId);

  if (action === CHAT_ACTION_READ) {
    await markRead(chatId, lines);
    await clearChatNotification(chatId);
    return;
  }
  if (action !== CHAT_ACTION_REPLY) return;
  const text = (input ?? '').trim();
  if (!text) return;
  const meta: Meta = {
    chatId,
    route: str(data.route) || `/chat/${chatId}`,
    chatTitle: str(data.chat_title),
    isGroup: data.is_group === '1',
    senderName: str(data.sender_name),
    senderAvatar: str(data.sender_avatar),
    replyLabel: str(data.reply_label) || 'Reply',
    readLabel: str(data.read_label) || 'Mark as read',
    youLabel: str(data.you_label) || 'You',
  };
  try {
    await sendMessage({ chatId, text });
  } catch (e) {
    console.warn('chat reply from notification failed:', (e as Error)?.message);
    // Leave the conversation as it was, so the message can be retried.
    if (Platform.OS === 'android') await draw(meta, lines, true, await unreadIn(chatId)).catch(() => {});
    return;
  }
  // Replying reads the chat, as on WhatsApp.
  await markRead(chatId, lines);
  if (Platform.OS !== 'android') return;
  const next = [...lines, { text, at: Date.now(), mine: true }];
  await writeHistory(chatId, next);
  // Answered = read: no "new messages" count any more.
  await draw(meta, next.slice(-HISTORY), true, 0);
}
