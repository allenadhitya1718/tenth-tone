import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { memo, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { type AccessibilityActionEvent, type AccessibilityActionInfo, Pressable, StyleSheet, Text, View } from 'react-native';

import type { Tick } from '@/api/chat';
import { parseGifUrl } from '@/api/gifs';
import { type FileMeta, parseContactMeta, parseFileMeta, parsePollMeta } from '@/api/polls';
import { KlipyWatermark } from '@/components/emoji/KlipyBrand';
import { useTheme } from '@/providers/ThemeProvider';
import { light } from '@/theme/colors';

import { ContactMessage, DocumentMessage } from './ChatCards';
import { LocationMessage, VideoMessage } from './ChatMedia';
import { LoadingMedia } from './LoadingMedia';
import { PollMessage } from './PollMessage';
import { themeChips, useChatTheme } from './chatThemeContext';
import { callLabel, clockTime, formatDuration, isMissedCall, parseCall, previewText, systemLabel } from './format';
import type { ThreadMessage } from './useThread';
import { SwipeToReply } from './SwipeToReply';
import { VideoShareCard } from './VideoShareCard';
import { VoiceNote } from './VoiceNote';

// Read ticks sit on MY bubble, which is brand blue (#1E56D6) in both themes,
// so a theme blue would vanish into it. A fixed light blue is used on that
// fixed surface (about 4.8:1 against it). A `tickRead` theme token would be
// the better home for it.
const TICK_READ = light.tickRead;


type Props = {
  item: ThreadMessage;
  mine: boolean;
  tick: Tick | null;
  // In a group, other people's bubbles say who wrote them.
  authorName: string | null;
  myId: string | undefined;
  onMenu: (m: ThreadMessage) => void;
  onOpenImage: (uri: string) => void;
  onQuotePress: (id: string) => void;
  // Swipe-to-reply and the "Reply" accessibility action. Absent where a
  // reply is not possible (a message request, a bubble still sending).
  onReply?: (m: ThreadMessage) => void;
  // A group chat: a poll offers "View votes" (who voted for what).
  isGroup?: boolean;
};

export const MessageBubble = memo(function MessageBubble({
  item,
  mine,
  tick,
  authorName,
  myId,
  onMenu,
  onOpenImage,
  onQuotePress,
  onReply,
  isGroup = false,
}: Props) {
  const { t, i18n } = useTranslation();
  const { colors } = useTheme();
  const time = clockTime(item.created_at, i18n.language);
  // 0149: on a chat theme, the theme's bubbles (yours a gradient).
  const chatTheme = useChatTheme();

  const tone = useMemo(() => {
    if (chatTheme) {
      return mine
        ? {
            bg: chatTheme.mine[0],
            gradient: chatTheme.mine.length > 1 ? chatTheme.mine : null,
            fg: chatTheme.mineText,
            sub: chatTheme.mineText,
            track: 'rgba(0,0,0,0.2)',
            quote: 'rgba(0,0,0,0.16)',
          }
        : {
            bg: chatTheme.theirs,
            gradient: null,
            fg: chatTheme.theirsText,
            sub: chatTheme.dark ? 'rgba(255,255,255,0.7)' : 'rgba(0,0,0,0.55)',
            track: chatTheme.dark ? 'rgba(255,255,255,0.25)' : 'rgba(0,0,0,0.15)',
            quote: chatTheme.dark ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.06)',
          };
    }
    return mine
      ? { bg: colors.primary, gradient: null, fg: colors.onPrimary, sub: colors.onPrimary, track: colors.primaryPressed, quote: colors.primaryPressed }
      : { bg: colors.bg2, gradient: null, fg: colors.text, sub: colors.muted, track: colors.border, quote: colors.bg3 };
  }, [mine, colors, chatTheme]);
  const chip = chatTheme ? themeChips(chatTheme) : null;
  const voiceTone = useMemo(() => ({ fg: tone.fg, track: tone.track }), [tone]);
  // 0178: polls, contact cards and documents. On my (brand blue) bubble the
  // accent is the bubble's own text colour so it stays readable.
  const cardTone = useMemo(
    () => ({
      fg: tone.fg,
      sub: tone.sub,
      track: tone.track,
      accent: mine ? tone.fg : chatTheme ? chatTheme.accent : colors.primary2,
    }),
    [tone, mine, chatTheme, colors.primary2],
  );

  // Swiping is not available to a screen reader, so "Reply" is also an
  // accessibility action next to the menu (long press).
  const canReply = !!onReply && !item.pending && item.type !== 'call' && item.type !== 'system';
  const a11yActions = useMemo<AccessibilityActionInfo[]>(
    () => (canReply ? [{ name: 'longpress' }, { name: 'reply', label: t('chat.reply') }] : [{ name: 'longpress' }]),
    [canReply, t],
  );
  const reply = useCallback(() => onReply?.(item), [onReply, item]);

  // Calls and system rows are centred records, not bubbles.
  if (item.type === 'call' || item.type === 'system') {
    const info = item.type === 'call' ? parseCall(item.text) : null;
    // A call record is attributed to the caller, so `mine` means I rang.
    // Red for the person who missed it (or a decline), as WhatsApp does.
    const missed = !!info && (info.status === 'declined' || (isMissedCall(info) && !mine));
    const label = info ? callLabel(info, t, mine) : systemLabel(item.text, t);
    const secs = Number(info?.seconds) || 0;
    return (
      <View style={styles.centerRow} accessible accessibilityLabel={`${label}, ${time}`}>
        <View style={[styles.record, { backgroundColor: chip?.chip ?? colors.bg2 }]}>
          {info ? (
            <Ionicons
              name={info.kind === 'video' ? 'videocam' : 'call'}
              size={15}
              color={missed ? colors.danger : colors.muted}
            />
          ) : null}
          <Text style={[styles.recordText, { color: missed ? colors.danger : chip?.chipText ?? colors.muted }]}>
            {label}
            {secs > 0 ? ` · ${formatDuration(secs)}` : ''} · {time}
          </Text>
        </View>
      </View>
    );
  }

  const isImage = item.type === 'image' && !!item.attachment_url;
  const isVideo = item.type === 'video' && !!item.attachment_url;
  const isVoice = item.type === 'voice' && !!item.attachment_url;
  // 0144: a GIF, drawn at its own aspect ratio and animated.
  const gif = item.type === 'gif' ? parseGifUrl(item.attachment_url) : null;
  // 0146: a video sent from the "Send to" sheet; text is only its link.
  const isVideoShare = item.type === 'video_share';
  // A story reply with its picture is framed like a photo (owner request).
  const isStoryReply = item.type === 'story_reply' && !!item.attachment_url;
  // 0178. A 'file' without meta (the web app's) is still drawn as a document.
  const poll = item.type === 'poll' ? parsePollMeta(item.meta) : null;
  const contact = item.type === 'contact' ? parseContactMeta(item.meta) : null;
  const doc: FileMeta | null =
    item.type === 'file'
      ? parseFileMeta(item.meta) ?? (item.attachment_url ? { name: item.text || t('chat.file'), size: 0, mime: '' } : null)
      : null;
  const isCard = !!poll || !!contact || !!doc;
  const isMedia = isImage || isVideo || !!gif || isVideoShare || isStoryReply;
  // WhatsApp look: a photo or GIF with no caption carries its time and ticks
  // on the picture itself, over a soft shade, inside a thin bubble frame.
  const timeOnMedia = !!gif || (isImage && !item.text);
  const hasInteractive = isMedia || isVoice || isCard || !!item.reply_to;
  const gifLabel = item.text ? t('gif.a11y', { description: item.text }) : t('gif.a11yPlain');

  const tickLabel =
    tick === 'read' ? t('chat.tickRead') : tick === 'delivered' ? t('chat.tickDelivered') : tick ? t('chat.tickSent') : '';
  const status = item.pending ? t('chat.sending') : tickLabel;
  const who = mine ? t('chat.you') : authorName || '';
  const a11yLabel = [who, previewText(item, t), time, status].filter(Boolean).join(', ');

  const onA11yAction = (e: AccessibilityActionEvent) => {
    if (e.nativeEvent.actionName === 'longpress') onMenu(item);
    else if (e.nativeEvent.actionName === 'reply') reply();
  };

  const reactions = groupReactions(item.reactions, myId);

  // "Replying to <name>: <text>"; with no name known, a nameless phrase
  // rather than "Replying to : <text>".
  const quoteA11y = (name?: string | null) =>
    (name ? t('chat.replyingTo', { name }) : t('fix4.quotedMessage')) + ': ' + (item.reply_to ? previewText(item.reply_to, t) : '');

  return (
    <View>
    <SwipeToReply enabled={canReply} onReply={reply}>
    <View style={[styles.wrap, mine ? styles.wrapMine : styles.wrapTheirs]}>
      <Pressable
        onLongPress={() => onMenu(item)}
        delayLongPress={300}
        accessible={!hasInteractive}
        accessibilityLabel={hasInteractive ? undefined : a11yLabel}
        accessibilityHint={hasInteractive ? undefined : t('chat.messageHint')}
        accessibilityActions={hasInteractive ? undefined : a11yActions}
        onAccessibilityAction={hasInteractive ? undefined : onA11yAction}
        style={[
          styles.bubble,
          { backgroundColor: tone.bg },
          tone.gradient && styles.clip,
          mine ? styles.bubbleMine : styles.bubbleTheirs,
          isMedia && styles.bubbleMedia,
          item.pending && styles.pending,
        ]}
      >
        {tone.gradient ? (
          <LinearGradient colors={tone.gradient as [string, string, ...string[]]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={StyleSheet.absoluteFill} />
        ) : null}
        {authorName && !mine ? (
          <Text style={[styles.author, { color: chatTheme ? chatTheme.accent : colors.primary2 }, isMedia && styles.captionPad]} numberOfLines={1}>
            {authorName}
          </Text>
        ) : null}

        {item.reply_to || item.reply_to_id ? (
          <Pressable
            onPress={() => item.reply_to && onQuotePress(item.reply_to.id)}
            onLongPress={() => onMenu(item)}
            disabled={!item.reply_to}
            style={[styles.quote, { backgroundColor: tone.quote, borderStartColor: mine ? colors.onPrimary : colors.primary2 }, isMedia && styles.quoteOnMedia]}
            accessibilityRole="button"
            accessibilityLabel={
              item.reply_to
                ? quoteA11y(item.reply_to.from_user_id === myId ? t('chat.you') : item.reply_to.from?.name)
                : t('chat.deletedMessage')
            }
          >
            {item.reply_to ? (
              <>
                <Text style={[styles.quoteName, { color: tone.fg }]} numberOfLines={1}>
                  {item.reply_to.from_user_id === myId ? t('chat.you') : item.reply_to.from?.name ?? ''}
                </Text>
                <Text style={[styles.quoteText, { color: tone.sub }]} numberOfLines={2}>
                  {previewText(item.reply_to, t)}
                </Text>
              </>
            ) : (
              <Text style={[styles.quoteText, styles.italic, { color: tone.sub }]}>{t('chat.deletedMessage')}</Text>
            )}
          </Pressable>
        ) : null}

        {isImage ? (
          <Pressable
            onPress={() => item.attachment_url && onOpenImage(item.attachment_url)}
            onLongPress={() => onMenu(item)}
            delayLongPress={300}
            accessibilityRole="imagebutton"
            accessibilityLabel={`${who}, ${t('chat.photo')}, ${time}${status ? `, ${status}` : ''}`}
            accessibilityHint={t('chat.openPhotoHint')}
            accessibilityActions={a11yActions}
            onAccessibilityAction={onA11yAction}
          >
            <View style={styles.mediaClip}>
              <LoadingMedia uri={item.attachment_url} style={styles.image} recyclingKey={item.localId ?? item.id} />
              {timeOnMedia ? <MediaMeta time={time} tick={mine ? tick : null} pending={!!item.pending} mine={mine} /> : null}
            </View>
          </Pressable>
        ) : null}

        {gif ? (
          <Pressable
            onPress={() => onOpenImage(gif.uri)}
            onLongPress={() => onMenu(item)}
            delayLongPress={300}
            accessibilityRole="imagebutton"
            accessibilityLabel={`${who}, ${gifLabel}, ${time}${status ? `, ${status}` : ''}`}
            accessibilityHint={t('gif.openHint')}
            accessibilityActions={a11yActions}
            onAccessibilityAction={onA11yAction}
          >
            <View style={styles.mediaClip}>
              <LoadingMedia
                uri={gif.uri}
                style={[styles.gif, { aspectRatio: gif.aspect }]}
                autoplay
                recyclingKey={item.localId ?? item.id}
              />
              <MediaMeta time={time} tick={mine ? tick : null} pending={!!item.pending} mine={mine} />
              {gif.klipy ? <KlipyWatermark /> : null}
            </View>
          </Pressable>
        ) : null}

        {item.type === 'story_reply' ? (
          // 0151: a reply to a story, with a small picture of the story.
          <View style={[styles.storyReply, isStoryReply && styles.storyReplyMedia]}>
            <Text style={[styles.storyReplyLabel, { color: tone.sub }, isStoryReply && styles.captionPad]}>
              {mine ? t('storyReply.youReplied') : t('storyReply.repliedToYours')}
            </Text>
            {item.attachment_url ? (
              <Pressable
                onPress={() => item.attachment_url && onOpenImage(item.attachment_url)}
                onLongPress={() => onMenu(item)}
                delayLongPress={300}
                accessibilityRole="imagebutton"
                accessibilityLabel={t('storyReply.storyPicture')}
              >
                <View style={styles.mediaClip}>
                  <LoadingMedia uri={item.attachment_url} style={styles.storyThumb} recyclingKey={item.localId ?? item.id} />
                </View>
              </Pressable>
            ) : null}
          </View>
        ) : null}

        {isVideo && item.attachment_url ? <VideoMessage uri={item.attachment_url} onLongPress={() => onMenu(item)} /> : null}

        {item.type === 'location' ? (
          <LocationMessage text={item.text} fg={tone.fg} sub={tone.sub} onLongPress={() => onMenu(item)} />
        ) : null}

        {isVideoShare ? (
          <VideoShareCard
            url={item.attachment_url}
            fg={tone.fg}
            sub={tone.sub}
            a11yPrefix={[who, time, status].filter(Boolean).join(', ')}
            actions={a11yActions}
            onAction={onA11yAction}
            onLongPress={() => onMenu(item)}
          />
        ) : null}

        {isVoice && item.attachment_url ? <VoiceNote uri={item.attachment_url} tone={voiceTone} /> : null}

        {poll ? (
          <PollMessage
            messageId={item.id}
            poll={poll}
            pending={!!item.pending}
            myId={myId}
            isGroup={isGroup}
            tone={cardTone}
            a11yPrefix={[who, time].filter(Boolean).join(', ')}
            onLongPress={() => onMenu(item)}
          />
        ) : null}

        {contact ? (
          <ContactMessage
            contact={contact}
            tone={cardTone}
            a11yPrefix={[who, time, status].filter(Boolean).join(', ')}
            onLongPress={() => onMenu(item)}
          />
        ) : null}

        {doc ? (
          <DocumentMessage
            file={doc}
            url={item.attachment_url}
            pending={!!item.pending}
            cacheKey={item.id}
            tone={cardTone}
            a11yPrefix={[who, time, status].filter(Boolean).join(', ')}
            onLongPress={() => onMenu(item)}
          />
        ) : null}

        {item.text && item.type !== 'voice' && item.type !== 'location' && item.type !== 'gif' && !isVideoShare && !isCard ? (
          <Text style={[styles.text, { color: tone.fg }, (isImage || isStoryReply) && styles.captionPad]} selectable={false}>
            {item.text}
          </Text>
        ) : null}

        <View
          style={timeOnMedia ? styles.metaHidden : [styles.meta, isMedia && styles.captionPad, isMedia && styles.metaUnderMedia]}
          accessible={hasInteractive}
          accessibilityLabel={hasInteractive ? a11yLabel : undefined}
          accessibilityActions={hasInteractive ? a11yActions : undefined}
          onAccessibilityAction={hasInteractive ? onA11yAction : undefined}
        >
          {timeOnMedia ? null : (
            <>
              <Text style={[styles.time, { color: tone.sub }]}>{time}</Text>
              {mine ? <TickIcon tick={tick} pending={!!item.pending} color={tone.sub} /> : null}
            </>
          )}
        </View>
      </Pressable>

      {reactions.length ? (
        <View
          style={[styles.reactions, { backgroundColor: colors.bg3, borderColor: colors.bg }]}
          accessible
          accessibilityLabel={t('chat.reactionsLabel', {
            list: reactions.map((r) => (r.count > 1 ? `${r.emoji} ${r.count}` : r.emoji)).join(' '),
          })}
        >
          {reactions.map((r) => (
            <Text key={r.emoji} style={[styles.reaction, { color: colors.text }, r.mine && styles.reactionMine]}>
              {r.emoji}
              {r.count > 1 ? ` ${r.count}` : ''}
            </Text>
          ))}
        </View>
      ) : null}
    </View>
    </SwipeToReply>
    </View>
  );
});

// Client note 10: one grey tick sent, two grey delivered, two blue read.
// A clock while the send is still in flight.
function TickIcon({ tick, pending, color }: { tick: Tick | null; pending: boolean; color: string }) {
  if (pending) return <Ionicons name="time-outline" size={13} color={color} style={styles.tick} />;
  if (!tick) return null;
  return (
    <Ionicons
      name={tick === 'sent' ? 'checkmark' : 'checkmark-done'}
      size={16}
      color={tick === 'read' ? TICK_READ : color}
      style={[styles.tick, tick !== 'read' && styles.tickDim]}
    />
  );
}

// Time and ticks drawn on a photo or GIF, bottom end corner, white on a
// soft dark shade so they read on any picture (WhatsApp style).
function MediaMeta({ time, tick, pending, mine }: { time: string; tick: Tick | null; pending: boolean; mine: boolean }) {
  return (
    <View style={styles.mediaMetaWrap} pointerEvents="none" importantForAccessibility="no-hide-descendants">
      <LinearGradient colors={['rgba(0,0,0,0)', 'rgba(0,0,0,0.45)']} style={StyleSheet.absoluteFill} />
      <View style={styles.mediaMeta}>
        <Text style={styles.mediaTime}>{time}</Text>
        {mine ? <TickIcon tick={tick} pending={pending} color="#FFFFFF" /> : null}
      </View>
    </View>
  );
}

function groupReactions(list: ThreadMessage['reactions'], myId: string | undefined) {
  if (!list?.length) return [];
  const by = new Map<string, { emoji: string; count: number; mine: boolean }>();
  for (const r of list) {
    const g = by.get(r.emoji) ?? { emoji: r.emoji, count: 0, mine: false };
    g.count += 1;
    if (r.user_id === myId) g.mine = true;
    by.set(r.emoji, g);
  }
  return Array.from(by.values());
}

// Day separator between messages of different days.
export const DaySeparator = memo(function DaySeparator({ label }: { label: string }) {
  const { colors } = useTheme();
  const chatTheme = useChatTheme();
  const chip = chatTheme ? themeChips(chatTheme) : null;
  return (
    <View style={styles.centerRow} accessibilityRole="header">
      <View style={[styles.day, { backgroundColor: chip?.chip ?? colors.bg2 }]}>
        <Text style={[styles.dayText, { color: chip?.chipText ?? colors.muted }]}>{label}</Text>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: 10, marginVertical: 2, maxWidth: '100%' },
  // flex-start/flex-end follow the layout direction, so "mine on the end
  // side" holds in Arabic as well.
  wrapMine: { alignItems: 'flex-end' },
  wrapTheirs: { alignItems: 'flex-start' },
  bubble: { maxWidth: '80%', borderRadius: 18, paddingHorizontal: 12, paddingTop: 7, paddingBottom: 5 },
  bubbleMine: { borderBottomEndRadius: 5 },
  clip: { overflow: 'hidden' },
  bubbleTheirs: { borderBottomStartRadius: 5 },
  // A thin frame in the bubble colour around a photo or GIF (WhatsApp).
  bubbleMedia: { paddingHorizontal: 3, paddingTop: 3, paddingBottom: 3 },
  mediaClip: { borderRadius: 15, overflow: 'hidden' },
  mediaMetaWrap: { position: 'absolute', start: 0, end: 0, bottom: 0, height: 34, justifyContent: 'flex-end' },
  mediaMeta: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-end', gap: 3, paddingHorizontal: 8, paddingBottom: 5 },
  mediaTime: { fontSize: 11, color: '#FFFFFF', textShadowColor: 'rgba(0,0,0,0.4)', textShadowRadius: 2 },
  metaHidden: { position: 'absolute', width: 1, height: 1, opacity: 0 },
  quoteOnMedia: { marginBottom: 3 },
  metaUnderMedia: { paddingBottom: 2 },
  storyReply: { gap: 6, marginBottom: 4, alignItems: 'flex-start' },
  storyReplyLabel: { fontSize: 12.5, fontWeight: '600', textAlign: 'left' },
  storyReplyMedia: { gap: 4, marginBottom: 2, paddingTop: 3 },
  storyThumb: { width: 180, height: 300 },
  pending: { opacity: 0.75 },
  author: { fontSize: 12.5, fontWeight: '700', marginBottom: 2, textAlign: 'left' },
  quote: { borderStartWidth: 3, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 5, marginBottom: 5, minWidth: 120 },
  quoteName: { fontSize: 12.5, fontWeight: '700', textAlign: 'left' },
  quoteText: { fontSize: 13, textAlign: 'left' },
  italic: { fontStyle: 'italic' },
  image: { width: 230, height: 270 },
  // Width fixed, height from the GIF's own aspect ratio (clamped in parseGifUrl).
  gif: { width: 220 },
  text: { fontSize: 16, lineHeight: 22, textAlign: 'left', writingDirection: 'auto' },
  captionPad: { paddingHorizontal: 8 },
  meta: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-end', gap: 3, marginTop: 2 },
  time: { fontSize: 11 },
  tick: { marginStart: 1 },
  tickDim: { opacity: 0.85 },
  reactions: {
    flexDirection: 'row',
    gap: 2,
    marginTop: -6,
    marginHorizontal: 8,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 12,
    borderWidth: 2,
  },
  reaction: { fontSize: 13 },
  reactionMine: { fontWeight: '800' },
  centerRow: { alignItems: 'center', marginVertical: 8, paddingHorizontal: 16 },
  record: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 14 },
  recordText: { fontSize: 13 },
  day: { paddingHorizontal: 12, paddingVertical: 4, borderRadius: 12 },
  dayText: { fontSize: 12, fontWeight: '600' },
});
