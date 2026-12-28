import { Ionicons } from '@expo/vector-icons';
import { useQueryClient } from '@tanstack/react-query';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { router, Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { BlurView } from 'expo-blur';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type ComponentRef } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AccessibilityInfo,
  ActivityIndicator,
  BackHandler,
  FlatList,
  I18nManager,
  Dimensions,
  Keyboard,
  KeyboardAvoidingView,
  LayoutAnimation,
  Linking,
  Platform,
  Pressable,
  Share,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { isCommentBlocked } from '@/api/comments';
import { showAlert } from '@/components/Dialog';
import { showToast } from '@/components/Toast';
import { refusalKind } from '@/lib/serverError';
import { giftKeys, subscribeToLiveGifts, type Gift } from '@/api/gifts';
import {
  approveLiveGuest,
  endLive,
  inviteToLive,
  joinLiveReactions,
  joinLiveStream,
  leaveLiveStage,
  leaveLiveStream,
  liveKeys,
  deleteLiveComment,
  postLiveComment,
  removeLiveGuest,
  requestToJoinLive,
  respondLiveInvite,
  setLiveGuestMuted,
  type LiveComment,
  type LiveGuestStatus,
  type LiveReactions,
  type LiveStream,
} from '@/api/live';
import type { UserSummary } from '@/api/types';
import { Button } from '@/components/ui';
import { formatCount } from '@/features/feed/format';
import { WALLET_LAUNCHED } from '@/features/wallet/launch';
import { formatBytes, openDocument } from '@/features/chat/attachPickers';
import { ImageViewer } from '@/features/chat/ImageViewer';
import { useAuth } from '@/providers/AuthProvider';
import { useTheme } from '@/providers/ThemeProvider';

import { agoraUidFor, formatDuration, liveLink, MAX_COMMENT, MAX_GUESTS } from './config';
import { liveError, serverDetail } from './errors';
import { BIG_GIFT, GiftBanner, giftName, GiftSpotlight, GiftTray, useGiftBanner, useGiftSpotlight } from './Gifts';
import { ModerationSheet, type ModerationTarget } from './ModerationSheet';
import { useHostAttach } from './useHostAttach';
import { FloaterLayer, ReactionTray, useFloaters } from './Reactions';
import { HostChip, InvitePeopleSheet, RankingSheet, TopGifterStack, useTopGifters } from './RoomParts';
import { Avatar, OptionRow, Sheet } from './Sheet';
import { createSpeakingStore } from './speakingStore';
import { Stage, type StageSpeaker } from './Stage';
import { StageManager } from './StageManager';
import { noteMoment, recordingFor } from './liveRecording';
import { useAgoraAudio } from './useAgoraAudio';
import {
  useElapsed,
  useHostHeartbeat,
  useLiveComments,
  useLiveGuests,
  useLiveStreamRow,
  useProfileLookup,
} from './useLiveData';

// One screen for the host, the audience and guests on stage (client notes 4,
// 5, 6, 7, 17, 29). Audio only, laid out like TikTok LIVE (round 4): host
// capsule and top gifters on top, the stage, comments and gift lines at the
// bottom left, and tapping anywhere sends hearts.
//
// Who you are decides the controls:
//   host     End, the stage manager, mic; publishes from the start
//   viewer   Request to speak, gifts, report the stream; listens
//   guest    a viewer whose live_guests row is 'accepted': mic and Leave
//            stage; publishes for as long as the row stays 'accepted'
//
// Nothing here leaves the room by navigating within it: every panel is a
// Modal sheet, because for the host leaving is ending.

// Lives whose highlight notice this app already showed (once per live).
const toldAboutHighlights = new Set<string>();
const BG = '#000000';
const DIM = 'rgba(255,255,255,0.72)';

export function LiveRoom({ liveId, hostHint }: { liveId: string; hostHint: boolean }) {
  const { t, i18n } = useTranslation();
  const { height: winH } = useWindowDimensions();
  const { session } = useAuth();
  const me = session?.user.id ?? null;
  const insets = useSafeAreaInsets();
  const [iosKeyboard, setIosKeyboard] = useState(0);
  const [typing, setTyping] = useState(false);
  // Closing the keyboard (Android back, iPhone swipe) leaves the box focused,
  // which kept the buttons hidden: the keyboard going away ends typing.
  useEffect(() => {
    const sub = Keyboard.addListener('keyboardDidHide', () => {
      setTyping(false);
      input.current?.blur();
    });
    return () => sub.remove();
  }, []);
  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    const show = Keyboard.addListener('keyboardWillChangeFrame', (e) => {
      const h = Math.max(0, Dimensions.get('screen').height - e.endCoordinates.screenY);
      LayoutAnimation.configureNext(LayoutAnimation.create(e.duration || 250, 'keyboard', 'opacity'));
      setIosKeyboard(h);
    });
    const hide = Keyboard.addListener('keyboardWillHide', (e) => {
      LayoutAnimation.configureNext(LayoutAnimation.create(e.duration || 250, 'keyboard', 'opacity'));
      setIosKeyboard(0);
    });
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  const qc = useQueryClient();
  const lookup = useProfileLookup();

  const stream = useLiveStreamRow(liveId);
  const live = stream.data ?? null;
  const host = live?.host ?? null;
  const isHost = !!me && host?.id === me;
  const isLive = live?.status === 'live';
  const ended = !!live && !isLive;

  // ---------- people this viewer chose not to see ----------
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  const hide = useCallback((userId: string) => setHidden((prev) => new Set(prev).add(userId)), []);

  // ---------- counted in as a viewer (required for invites, 0103) ----------
  const { setViewerCount } = stream;
  const countMeIn = isLive && !isHost && !!me;
  useEffect(() => {
    if (!countMeIn) return;
    let active = true;
    let joined = false;
    void joinLiveStream(liveId).then((n) => {
      if (!n) return;
      joined = true;
      if (active) setViewerCount(n);
      // Left before the join answered: count out again at once.
      else void leaveLiveStream(liveId);
    });
    return () => {
      active = false;
      if (joined) void leaveLiveStream(liveId);
    };
  }, [countMeIn, liveId, setViewerCount]);

  // ---------- stage ----------
  const guestsQ = useLiveGuests(liveId, isLive);
  const guests = useMemo(() => guestsQ.data ?? [], [guestsQ.data]);
  const myGuest = me ? guests.find((g) => g.user_id === me) : undefined;
  const myStatus: LiveGuestStatus | null = myGuest?.status ?? null;
  const onStage = useMemo(
    () => guests.filter((g) => g.status === 'accepted' && g.user_id !== host?.id).slice(0, MAX_GUESTS),
    [guests, host?.id],
  );
  const amSpeaker = isHost || myStatus === 'accepted';
  const requestCount = guests.filter((g) => g.status === 'requested').length;
  const guestsError = guestsQ.error ? liveError(guestsQ.error).key : null;

  // ---------- audio ----------
  const [speaking] = useState(createSpeakingStore);
  // The ongoing notification's button while minimised: there is no screen to
  // confirm on, so the host's press ends the live and a guest's steps down.
  const queryClient = useQueryClient();
  const leaveFromNotification = useCallback(() => {
    if (isHost) {
      void endLive(liveId)
        .then(() =>
          queryClient.setQueryData<LiveStream | null>(liveKeys.stream(liveId), (old) =>
            old ? { ...old, status: 'ended', ended_at: new Date().toISOString() } : old,
          ),
        )
        .catch(() => {});
    } else {
      void leaveLiveStage(liveId).catch(() => {});
    }
  }, [isHost, liveId, queryClient]);

  const agora = useAgoraAudio({
    channel: live ? liveId : null,
    uid: me ? agoraUidFor(me) : null,
    role: amSpeaker ? 'host' : 'audience',
    enabled: isLive && !!me,
    speaking,
    onLeave: leaveFromNotification,
    // The host's phone records the live for a highlight (0167).
    recordLiveId: isHost ? liveId : null,
  });
  const { stopRecording, resumeRecording, remoteMuted } = agora;

  const speakers = useMemo<StageSpeaker[]>(() => {
    if (!host) return [];
    const list: StageSpeaker[] = [
      { user: host, isHost: true, isMe: isHost, muted: isHost ? agora.muted : remoteMuted.includes(agoraUidFor(host.id)) },
    ];
    for (const g of onStage) {
      const user: UserSummary = g.user ?? { id: g.user_id, name: null, handle: null, avatar_url: null };
      const muted = g.user_id === me ? agora.muted : remoteMuted.includes(agoraUidFor(g.user_id));
      list.push({ user, isHost: false, isMe: g.user_id === me, muted, hostMuted: !!g.host_muted });
    }
    return list;
  }, [host, isHost, onStage, me, agora.muted, remoteMuted]);

  // Tell a guest when their place on stage changes.
  const prevStatus = useRef<LiveGuestStatus | null>(null);
  useEffect(() => {
    const prev = prevStatus.current;
    prevStatus.current = myStatus;
    if (prev === myStatus || isHost) return;
    if (myStatus === 'accepted') {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      showAlert(t('live.guest.onStageTitle'), t('live.guest.onStageBody'));
    } else if (prev === 'accepted' && myStatus === 'removed') {
      showAlert(t('live.guest.removedTitle'), t('live.guest.removedBody'));
    } else if (prev === 'requested' && myStatus === 'removed') {
      showAlert(t('live.guest.declinedTitle'));
    }
  }, [myStatus, isHost, t]);

  // Listeners and guests hear once per live that the host can keep a
  // highlight (the host's phone records the live, 0167).
  useEffect(() => {
    if (!isLive || isHost || !me || toldAboutHighlights.has(liveId)) return;
    toldAboutHighlights.add(liveId);
    const timer = setTimeout(() => showToast(t('live.highlight.notice'), 'mic-outline'), 1500);
    return () => clearTimeout(timer);
  }, [isLive, isHost, me, liveId, t]);

  // The host muted me (0159): turn the mic off and keep it off until they
  // unmute. Agora cannot do this from the host's phone, so this app does it.
  const hostMutedMe = myStatus === 'accepted' && !!myGuest?.host_muted;
  const setMutedRef = useRef(agora.setMuted);
  useEffect(() => {
    setMutedRef.current = agora.setMuted;
  });
  useEffect(() => {
    if (!hostMutedMe) return;
    setMutedRef.current(true);
    AccessibilityInfo.announceForAccessibility(t('live.guest.mutedByHost'));
    // Once per mute, not whenever the audio hook hands back a new function.
  }, [hostMutedMe, t]);

  // ---------- guest actions (RPCs; errors are translated ApiError codes) ----------
  const [busyId, setBusyId] = useState<string | null>(null);
  const guestAction = useCallback(
    async (userId: string, run: () => Promise<LiveGuestStatus>): Promise<boolean> => {
      setBusyId(userId);
      try {
        await run();
        await qc.invalidateQueries({ queryKey: liveKeys.guests(liveId) });
        return true;
      } catch (e) {
        showAlert(refusalKind(e) === 'rate' ? t('errors.slowDown') : t('live.errors.title'), t(liveError(e).key));
        return false;
      } finally {
        setBusyId(null);
      }
    },
    [liveId, qc, t],
  );

  const [inviteDismissed, setInviteDismissed] = useState<string | null>(null);
  const showInvite = myStatus === 'invited' && inviteDismissed !== myGuest?.updated_at;

  function onHandPress() {
    if (!me) return;
    if (myStatus === 'requested') {
      showAlert(t('live.guest.requestedTitle'), t('live.guest.requestedBody'), [
        { text: t('live.guest.keepRequest'), style: 'cancel' },
        { text: t('live.guest.withdraw'), style: 'destructive', onPress: () => void guestAction(me, () => leaveLiveStage(liveId)) },
      ]);
    } else if (myStatus === 'invited') {
      setInviteDismissed(null);
    } else {
      void guestAction(me, () => requestToJoinLive(liveId)).then((ok) => {
        if (ok) AccessibilityInfo.announceForAccessibility(t('live.guest.requestSent'));
      });
    }
  }

  function onLeaveStage() {
    if (!me) return;
    showAlert(t('live.guest.leaveTitle'), undefined, [
      { text: t('live.cancel'), style: 'cancel' },
      { text: t('live.guest.leave'), style: 'destructive', onPress: () => void guestAction(me, () => leaveLiveStage(liveId)) },
    ]);
  }

  // ---------- chat ----------
  const chat = useLiveComments(liveId, !!live, hidden);
  // The host's busy-moments log (for picking a highlight): each comment once,
  // at its own time. noteMoment ignores it unless this phone is recording.
  const notedComments = useRef(new Set<string>());
  useEffect(() => {
    for (const c of chat.comments) {
      if (notedComments.current.has(c.id)) continue;
      notedComments.current.add(c.id);
      if (c.user?.id !== me) noteMoment(liveId, 'comment', Date.parse(c.created_at));
    }
  }, [chat.comments, liveId, me]);
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);

  async function sendComment() {
    const body = text.trim();
    if (!body || sending) return;
    setText('');
    // Client note 8: the keyboard stays up for the next line.
    input.current?.focus();
    setSending(true);
    try {
      // The realtime feed echoes it back; nothing is appended here.
      await postLiveComment(liveId, body, (id, message) => {
        chat.remove(id);
        showAlert(t('live.chat.withdrawn'), message ?? undefined);
      });
    } catch (e) {
      setText((v) => v || body);
      // Refused by the server's word filter (0135): the comments strings.
      if (isCommentBlocked(e)) showAlert(t('comments.blocked'), t('comments.blockedBody'));
      else showAlert(t(liveError(e, 'live.chat.sendFailed').key), serverDetail(e));
    } finally {
      setSending(false);
    }
  }

  // ---------- the host's photos and files (client, 28 Dec 2026) ----------
  const attach = useHostAttach(liveId, chat.remove);
  const [photo, setPhoto] = useState<string | null>(null);
  // A photo sent to the whole live by mistake can be taken back.
  const removeChatLine = chat.remove;
  const takeBack = useCallback(
    (c: LiveComment) =>
      showAlert(t('liveAttach.removeQ'), t('liveAttach.removeBody'), [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('liveAttach.remove'),
          style: 'destructive',
          onPress: () =>
            void deleteLiveComment(c.id)
              .then(() => removeChatLine(c.id))
              .catch(() => showAlert(t('liveAttach.failed'))),
        },
      ]),
    [t, removeChatLine],
  );
  const onAttachment = useCallback(
    (c: LiveComment) => {
      if (!c.media_url) return;
      if (c.media_kind === 'image') setPhoto(c.media_url);
      else {
        openDocument(c.media_url, { name: c.media_name || 'file', mime: c.media_mime || '' }, c.id).catch(() => showAlert(t('liveAttach.openFailed')));
      }
    },
    [t, setPhoto],
  );

  // ---------- reactions ----------
  const floaters = useFloaters();
  const reactions = useRef<LiveReactions | null>(null);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const { spawn } = floaters;
  useEffect(() => {
    if (!isLive) return;
    let active = true;
    void joinLiveReactions(liveId, (emoji) => {
      spawn(emoji);
      noteMoment(liveId, 'reaction');
    }).then((r) => {
      if (active) reactions.current = r;
      else r.unsubscribe();
    });
    return () => {
      active = false;
      reactions.current?.unsubscribe();
      reactions.current = null;
    };
  }, [isLive, liveId, spawn]);
  useEffect(() => {
    const set = timers.current;
    return () => set.forEach(clearTimeout);
  }, []);

  const sendReaction = useCallback(
    (emoji: string) => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      // A few staggered copies per tap, so a tap reads as a burst.
      for (let i = 0; i < 3; i++) {
        const id = setTimeout(() => {
          timers.current.delete(id);
          spawn(emoji);
        }, i * 90);
        timers.current.add(id);
      }
      void reactions.current?.send(emoji);
    },
    [spawn],
  );
  const [trayOpen, setTrayOpen] = useState(false);
  const closeTray = useCallback(() => setTrayOpen(false), [setTrayOpen]);

  // ---------- gifts ----------
  const [giftsOpen, setGiftsOpen] = useState(false);
  const banner = useGiftBanner();
  const sentByMe = useRef(new Set<string>());
  const giftRecipients = useMemo(
    () => speakers.map((s) => s.user).filter((u) => u.id !== me),
    [speakers, me],
  );
  const { push: pushBanner } = banner;
  const spotlight = useGiftSpotlight();
  const { push: pushSpot } = spotlight;
  const hostId = host?.id ?? null;
  const [giftLines, setGiftLines] = useState<GiftLine[]>([]);
  const lastRankingAt = useRef(0);
  // Gifts are "coming soon": no ranking is fetched or shown until launch.
  const ranking = useTopGifters(liveId, isLive && WALLET_LAUNCHED);
  const [rankingOpen, setRankingOpen] = useState(false);
  const { refetch: refetchRanking } = ranking;
  const addGiftLine = useCallback(
    (id: string, sender: string, gift: Pick<Gift, 'name' | 'name_en' | 'emoji' | 'asset_url'>, price: number) => {
      const label = giftName(gift, i18n.language);
      setGiftLines((prev) => [...prev, { id, at: new Date().toISOString(), sender, gift: label, emoji: gift.emoji || '🎁' }].slice(-30));
      if (price >= BIG_GIFT) pushSpot({ sender, gift });
      // At most one ranking refresh per 10 s however many gifts arrive.
      const now = Date.now();
      if (now - lastRankingAt.current > 10_000) {
        lastRankingAt.current = now;
        void refetchRanking();
      }
    },
    [i18n.language, pushSpot, refetchRanking],
  );

  useEffect(() => {
    if (!isLive) return;
    let active = true;
    const unsub = subscribeToLiveGifts(liveId, (row) => {
      if (sentByMe.current.has(row.id)) return;
      noteMoment(liveId, 'gift');
      void (async () => {
        const catalogue = qc.getQueryData<Gift[]>(giftKeys.catalogue());
        const gift = catalogue?.find((g) => g.id === row.gift_id) ?? { name: row.gift_id, name_en: row.gift_id, emoji: '🎁', asset_url: null };
        const [from, to] = await Promise.all([
          lookup(row.from_user_id),
          row.to_user_id === hostId ? Promise.resolve(null) : lookup(row.to_user_id),
        ]);
        if (!active) return;
        const sender = from?.name || from?.handle || t('live.someone');
        pushBanner({
          key: `${row.from_user_id}:${row.to_user_id}:${row.gift_id}`,
          sender,
          recipient: to ? to.name || to.handle || null : null,
          gift,
        });
        addGiftLine(row.id, sender, gift, row.amount);
      })();
    });
    return () => {
      active = false;
      unsub();
    };
  }, [isLive, liveId, hostId, lookup, pushBanner, addGiftLine, qc, t]);

  const onGiftSent = useCallback(
    (txId: string, gift: Gift, to: UserSummary) => {
      sentByMe.current.add(txId);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      pushBanner({
        key: `me:${to.id}:${gift.id}`,
        sender: t('live.you'),
        recipient: to.id === hostId ? null : to.name || to.handle || null,
        gift,
      });
      addGiftLine(txId, t('live.you'), gift, gift.price);
    },
    [hostId, pushBanner, addGiftLine, t],
  );

  // ---------- moderation ----------
  const [modTarget, setModTarget] = useState<ModerationTarget | null>(null);
  const onComment = useCallback(
    (c: LiveComment) => {
      if (c.user?.id === me && c.media_url) return takeBack(c);
      if (!c.user || c.user.id === me) return;
      setModTarget({ kind: 'comment', user: c.user, text: c.text });
    },
    [me, setModTarget, takeBack],
  );
  const onSpeaker = useCallback((s: StageSpeaker) => setModTarget({ kind: 'speaker', user: s.user }), [setModTarget]);
  const modUserId = modTarget && modTarget.kind !== 'stream' ? modTarget.user.id : null;
  const modOnStage = !!modUserId && onStage.some((g) => g.user_id === modUserId);
  const modGuest = modUserId ? onStage.find((g) => g.user_id === modUserId) : undefined;
  const modHostActions =
    isHost && modUserId
      ? modOnStage
        ? [
            modGuest?.host_muted
              ? { label: t('live.stage.unmuteGuest'), icon: 'mic-outline' as const, onPress: () => void muteGuest(modUserId, false) }
              : { label: t('live.stage.muteGuest'), icon: 'mic-off-outline' as const, onPress: () => void muteGuest(modUserId, true) },
            { label: t('live.stage.remove'), icon: 'remove-circle-outline' as const, onPress: () => void guestAction(modUserId, () => removeLiveGuest(liveId, modUserId)) },
          ]
        : [{ label: t('live.stage.inviteToSpeak'), icon: 'person-add-outline' as const, onPress: () => void guestAction(modUserId, () => inviteToLive(liveId, modUserId)) }]
      : [];

  async function muteGuest(userId: string, muted: boolean) {
    setBusyId(userId);
    try {
      await setLiveGuestMuted(liveId, userId, muted);
      await qc.invalidateQueries({ queryKey: liveKeys.guests(liveId) });
    } catch (e) {
      showAlert(t('live.errors.title'), t(liveError(e).key));
    } finally {
      setBusyId(null);
    }
  }

  // ---------- invite a specific person (host) ----------
  const [inviteOpen, setInviteOpen] = useState(false);
  // An "Only me" live can't take guests (invite_to_live refuses), so the
  // host gets no invite controls there.
  const canInvite = isHost && live?.privacy !== 'private';

  // ---------- host ----------
  const [managerOpen, setManagerOpen] = useState(false);
  const [ending, setEnding] = useState(false);

  const confirmEnd = useCallback(() => {
    showAlert(t('live.end.title'), t('live.end.body'), [
      { text: t('live.cancel'), style: 'cancel' },
      {
        text: t('live.end.confirm'),
        style: 'destructive',
        onPress: async () => {
          setEnding(true);
          // The highlight recording ends at the tap: on a slow connection the
          // server's answer took ~3 min on the Redmi, and the recording ran on.
          stopRecording();
          try {
            await endLive(liveId);
            qc.setQueryData<LiveStream | null>(liveKeys.stream(liveId), (old) =>
              old ? { ...old, status: 'ended', ended_at: new Date().toISOString() } : old,
            );
          } catch {
            resumeRecording();
            showAlert(t('live.end.failed'));
          } finally {
            setEnding(false);
          }
        },
      },
    ]);
  }, [liveId, qc, t, stopRecording, resumeRecording]);

  // The host leaves only by ending: back is turned into the End prompt, and
  // the iOS swipe-back is switched off below while the stream runs.
  const hostLive = isHost && isLive;
  // Keeps the stream open server-side; a killed app stops beating and the
  // server ends the live within ~90 s (0126).
  useHostHeartbeat(liveId, hostLive);
  useEffect(() => {
    if (!hostLive) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      confirmEnd();
      return true;
    });
    return () => sub.remove();
  }, [hostLive, confirmEnd]);

  const leave = useCallback(() => (router.canGoBack() ? router.back() : router.replace('/')), []);

  const share = useCallback(async () => {
    const url = liveLink(liveId);
    const name = host?.name || host?.handle || '';
    try {
      await Share.share(
        Platform.OS === 'ios'
          ? { url, message: t('live.shareMessage', { name }) }
          : { message: `${t('live.shareMessage', { name })}\n${url}` },
        { dialogTitle: t('live.share') },
      );
    } catch {
      // Cancelled.
    }
  }, [host?.handle, host?.name, liveId, t]);

  // ---------- render ----------
  const bgUri = live?.thumbnail || host?.avatar_url || null;
  // Blurred or sharp background: each person's own choice, kept on the phone.
  // Sharp by default (owner, 3 Dec 2026).
  const [blurBg, setBlurBg] = useState(false);
  useEffect(() => {
    AsyncStorage.getItem(BG_BLUR_KEY)
      .then((v) => setBlurBg(v === '1'))
      .catch(() => {});
  }, []);
  const toggleBlur = () => {
    setBlurBg((b) => {
      AsyncStorage.setItem(BG_BLUR_KEY, b ? '0' : '1').catch(() => {});
      return !b;
    });
  };
  const elapsed = useElapsed(live?.started_at, isLive);

  if (stream.isLoading) {
    return (
      <View style={[styles.root, styles.center]}>
        <StatusBar style="light" />
        <ActivityIndicator color="#fff" size="large" />
        <Text style={styles.centerText}>{hostHint ? t('live.starting') : t('live.loading')}</Text>
      </View>
    );
  }
  if (stream.isError || !live) {
    return (
      <View style={[styles.root, styles.center, { paddingHorizontal: 32 }]}>
        <StatusBar style="light" />
        <Ionicons name={stream.isError ? 'cloud-offline-outline' : 'radio-outline'} size={48} color={DIM} />
        <Text style={styles.centerTitle}>{stream.isError ? t('live.loadFailed') : t('live.notFound')}</Text>
        {!stream.isError ? <Text style={styles.centerText}>{t('live.notFoundSub')}</Text> : null}
        {stream.isError ? <Button title={t('live.retry')} onPress={() => void stream.refetch()} style={styles.wide} /> : null}
        <Button title={t('live.back')} variant="ghost" onPress={leave} style={styles.wide} />
      </View>
    );
  }

  // An ended live (e.g. opened from an old "Your live has started" alert)
  // shows only its summary, never the room with its End button and comment box.
  if (ended) {
    return (
      <View style={styles.root}>
        <StatusBar style="light" />
        <EndedCard live={live} isHost={isHost} peak={stream.peak} onDone={() => router.replace('/')} />
      </View>
    );
  }

  const hostName = host?.name || host?.handle || t('live.someone');
  // iPhone: lift the comment bar by the keyboard's own height. The
  // KeyboardAvoidingView alone left the bar under the keyboard on iPhone
  // (client report, 3 Dec 2026: "the bar goes down and I can't see or send").
  const composerBottom = iosKeyboard > 0 ? iosKeyboard + 8 : Math.max(insets.bottom, 10);

  return (
    <View style={styles.root}>
      <Stack.Screen options={{ gestureEnabled: !hostLive, animation: 'fade' }} />
      <StatusBar style="light" />

      {/* Background: the cover, or the host's photo, sharp or blurred (the
          toggle at the top), under a dark layer so the names, comments and
          buttons stay readable. */}
      {bgUri ? (
        <Image
          source={{ uri: bgUri }}
          style={StyleSheet.absoluteFill}
          contentFit="cover"
          blurRadius={blurBg && Platform.OS === 'android' ? 25 : 0}
          accessible={false}
        />
      ) : null}
      {blurBg ? <BlurView intensity={60} tint="dark" style={StyleSheet.absoluteFill} /> : null}
      <View style={[StyleSheet.absoluteFill, styles.dim]} />

      <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding" enabled={Platform.OS === 'android'}>
        {/* Top: host capsule on the left; top gifters, listeners and close on the right. */}
        <View style={[styles.header, { paddingTop: insets.top + 6 }]}>
          <HostChip
            host={host}
            elapsed={elapsed}
            canFollow={!isHost && !!me}
            onProfile={() => host && router.push(`/user/${host.id}`)}
          />
          <View style={styles.headerRight}>
            {WALLET_LAUNCHED ? <TopGifterStack gifters={ranking.data ?? []} onPress={() => setRankingOpen(true)} /> : null}
            <View style={styles.pill} accessible accessibilityLabel={t('live.viewersA11y', { count: live.viewer_count })}>
              <Ionicons name="person" size={11} color="#fff" />
              <Text style={styles.pillText}>{formatCount(live.viewer_count)}</Text>
            </View>
            {isHost ? (
              <Pressable
                onPress={confirmEnd}
                disabled={ending || !isLive}
                style={styles.endBtn}
                accessibilityRole="button"
                accessibilityLabel={t('live.end.action')}
                accessibilityState={{ busy: ending }}
              >
                {ending ? <ActivityIndicator color="#fff" size="small" /> : <Ionicons name="power" size={18} color="#fff" />}
              </Pressable>
            ) : (
              <Pressable onPress={leave} hitSlop={8} style={styles.close} accessibilityRole="button" accessibilityLabel={t('live.leave')}>
                <Ionicons name="close" size={24} color="#fff" />
              </Pressable>
            )}
          </View>
        </View>

        {/* Second row: ranking chip and the title, like TikTok's "Weekly ranking" line. */}
        <View style={styles.subRow}>
          {WALLET_LAUNCHED ? (
            <Pressable onPress={() => setRankingOpen(true)} style={styles.rankChip} accessibilityRole="button" accessibilityLabel={t('live.ranking.open')}>
              <Ionicons name="trophy" size={12} color="#FFC93C" />
              <Text style={styles.rankChipText}>{t('live.ranking.chip')}</Text>
              <Ionicons name={I18nManager.isRTL ? 'chevron-back' : 'chevron-forward'} size={12} color="#fff" />
            </Pressable>
          ) : null}
          {live.title ? (
            <Text style={styles.title} numberOfLines={1}>
              {live.title}
            </Text>
          ) : null}
            {bgUri ? (
              <Pressable
                onPress={toggleBlur}
                hitSlop={10}
                style={[styles.pill, styles.blurToggle]}
                accessibilityRole="switch"
                accessibilityLabel={t('live.bgBlurOn')}
                accessibilityState={{ checked: blurBg }}
              >
                <Ionicons name={blurBg ? 'water' : 'water-outline'} size={13} color="#fff" />
                <Text style={styles.pillText}>{blurBg ? t('live.bgBlurOff') : t('live.bgBlurOn')}</Text>
              </Pressable>
            ) : null}
        </View>

        <AudioStatus
          status={agora.status}
          error={agora.error?.key ?? null}
          onDismiss={agora.clearError}
          onSettings={agora.error?.key === 'live.errors.mic_denied' ? () => void Linking.openSettings() : undefined}
        />

        <View style={styles.stage}>
          <Stage
            speakers={speakers}
            speaking={speaking}
            onLongPress={onSpeaker}
            maxHeight={Math.round(winH * 0.26)}
            emptySeatLabel={isHost ? t('live.stage.invite') : t('live.guest.join')}
            onEmptySeat={
              !isLive
                ? undefined
                : isHost
                  ? canInvite
                    ? () => setManagerOpen(true)
                    : undefined
                  : !myStatus || myStatus === 'left' || myStatus === 'removed'
                    ? onHandPress
                    : undefined
            }
          />
        </View>

        {/* The open middle: tapping it sends a heart, as on TikTok. */}
        <Pressable
          style={{ flex: 1 }}
          onPress={() => {
            Keyboard.dismiss();
            if (isLive) sendReaction('❤️');
          }}
          accessibilityRole="button"
          accessibilityLabel={t('live.reactions.heart')}
          accessibilityHint={t('live.reactions.tapHint')}
        />

        {/* Comments and gift lines bottom left, gift banner above them. */}
        <View style={styles.bottom}>
          <LinearGradient colors={['transparent', 'rgba(0,4,33,0.7)']} style={StyleSheet.absoluteFill} pointerEvents="none" />
          <View style={styles.bannerSlot}>
            <GiftBanner event={banner.current} onDone={banner.shift} />
          </View>
          <CommentList me={me} comments={chat.comments} gifts={giftLines} loading={chat.loading} failed={chat.failed} onComment={onComment} onAttachment={onAttachment} />

          <View style={[styles.bar, { paddingBottom: composerBottom }]}>
            <View style={styles.inputWrap}>
              <TextInput
                ref={input}
                value={text}
                onChangeText={(v) => setText(v.slice(0, MAX_COMMENT))}
                placeholder={t('live.chat.placeholder')}
                placeholderTextColor="rgba(255,255,255,0.6)"
                style={[styles.input, { textAlign: I18nManager.isRTL ? 'right' : 'left' }]}
                returnKeyType="send"
                submitBehavior="submit"
                onSubmitEditing={() => void sendComment()}
                editable={isLive}
                accessibilityLabel={t('live.chat.placeholder')}
                onFocus={() => {
                  closeTray();
                  setTyping(true);
                }}
                onBlur={() => setTyping(false)}
              />
              {text.trim() ? (
                <Pressable onPress={() => void sendComment()} hitSlop={8} accessibilityRole="button" accessibilityLabel={t('live.chat.send')} style={styles.sendBtn}>
                  <Ionicons name="send" size={18} color="#fff" style={I18nManager.isRTL ? { transform: [{ scaleX: -1 }] } : undefined} />
                </Pressable>
              ) : isHost && isLive ? (
                <Pressable
                  onPress={attach.open}
                  disabled={attach.sending}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel={attach.sending ? t('liveAttach.sending') : t('liveAttach.open')}
                  accessibilityState={{ busy: attach.sending }}
                  style={styles.attachBtn}
                >
                  {attach.sending ? <ActivityIndicator color="#fff" size="small" /> : <Ionicons name="attach" size={22} color="#fff" />}
                </Pressable>
              ) : null}
            </View>

            {/* While typing only the comment box shows, full width, like TikTok.
                Otherwise: your stage controls, then options, share, hearts,
                and the gift button last (client, 3 Dec 2026). */}
            {!typing ? (
              <>
              {isLive && amSpeaker ? (
                <RoundIcon
                  icon={agora.muted ? 'mic-off' : 'mic'}
                  label={hostMutedMe ? t('live.guest.mutedByHost') : agora.muted ? t('live.mic.unmute') : t('live.mic.mute')}
                  onPress={() => (hostMutedMe ? showAlert(t('live.guest.mutedByHost'), t('live.guest.mutedByHostBody')) : agora.setMuted(!agora.muted))}
                  active={!agora.muted}
                />
              ) : null}
              {isLive && !isHost && myStatus === 'accepted' ? (
                <RoundIcon icon="exit-outline" label={t('live.guest.leave')} onPress={onLeaveStage} />
              ) : null}
              {isLive && !isHost && myStatus !== 'accepted' ? (
                <RoundIcon
                  icon={myStatus === 'requested' || myStatus === 'invited' ? 'hand-left' : 'hand-left-outline'}
                  label={
                    myStatus === 'requested'
                      ? t('live.guest.requested')
                      : myStatus === 'invited'
                        ? t('live.guest.invitedShort')
                        : t('live.guest.request')
                  }
                  onPress={onHandPress}
                  active={myStatus === 'requested' || myStatus === 'invited'}
                  disabled={busyId === me}
                />
              ) : null}
              {isLive && canInvite ? (
                <RoundIcon icon="person-add" label={t('live.invite.open')} onPress={() => setInviteOpen(true)} />
              ) : null}
              {isLive && isHost ? (
                <RoundIcon icon="people" label={t('live.stage.manageA11y', { count: requestCount })} onPress={() => setManagerOpen(true)} badge={requestCount} />
              ) : null}
              {!isHost ? (
                <RoundIcon icon="ellipsis-horizontal" label={t('live.options')} onPress={() => setModTarget({ kind: 'stream', liveId, host })} />
              ) : null}
              <RoundIcon icon="arrow-redo" label={t('live.share')} onPress={() => void share()} />
              {isLive ? (
                <RoundIcon
                  icon="heart"
                  label={t('live.reactions.more')}
                  onPress={() => {
                    sendReaction('❤️');
                    setTrayOpen(true);
                  }}
                  tint="#ff2d55"
                />
              ) : null}
              {/* No gift button while coins are off (App Review 2.1: no "coming soon" screens). */}
              {WALLET_LAUNCHED && isLive && giftRecipients.length ? (
                <Pressable onPress={() => setGiftsOpen(true)} accessibilityRole="button" accessibilityLabel={t('live.gifts.open')} style={styles.giftBtn} hitSlop={4}>
                  <Ionicons name="gift" size={22} color="#fff" />
                </Pressable>
              ) : null}
              </>
            ) : null}
          </View>
        </View>
      </KeyboardAvoidingView>

      <FloaterLayer items={floaters.items} onDone={floaters.done} />
      <ImageViewer uri={photo} onClose={() => setPhoto(null)} />
      <GiftSpotlight event={spotlight.current} onDone={spotlight.shift} />
      <ReactionTray open={trayOpen} onPick={sendReaction} onClose={closeTray} bottom={composerBottom + 56} />

      {ended ? <EndedCard live={live} isHost={isHost} peak={stream.peak} onDone={() => router.replace('/')} /> : null}

      {/* Sheets */}
      <GiftTray visible={giftsOpen} onClose={() => setGiftsOpen(false)} liveId={liveId} recipients={giftRecipients} onSent={onGiftSent} />
      {isHost ? (
        <StageManager
          visible={managerOpen}
          onClose={() => setManagerOpen(false)}
          liveId={liveId}
          guests={guests}
          guestsError={guestsError}
          myId={me}
          busyId={busyId}
          onApprove={(id) => void guestAction(id, () => approveLiveGuest(liveId, id))}
          onRemove={(id) => void guestAction(id, () => removeLiveGuest(liveId, id))}
          onInvite={(id) => void guestAction(id, () => inviteToLive(liveId, id))}
          onPerson={(user) => {
            setManagerOpen(false);
            setModTarget({ kind: 'viewer', user });
          }}
          onInviteSomeone={() => {
            setManagerOpen(false);
            setInviteOpen(true);
          }}
        />
      ) : null}
      <ModerationSheet target={modTarget} onClose={() => setModTarget(null)} onHide={hide} onBlocked={hide} hostActions={modHostActions} />
      <RankingSheet
        visible={rankingOpen}
        onClose={() => setRankingOpen(false)}
        query={ranking}
        onPerson={(user) => {
          setRankingOpen(false);
          if (user.id !== me) setModTarget({ kind: 'viewer', user });
        }}
      />
      {isHost ? (
        <InvitePeopleSheet
          visible={inviteOpen}
          onClose={() => setInviteOpen(false)}
          myId={me}
          guests={guests}
          busyId={busyId}
          onInvite={(id) =>
            void guestAction(id, () => inviteToLive(liveId, id)).then((ok) => {
              if (ok) AccessibilityInfo.announceForAccessibility(t('live.invite.sent'));
            })
          }
        />
      ) : null}
      <Sheet visible={showInvite && isLive} onClose={() => setInviteDismissed(myGuest?.updated_at ?? null)} title={t('live.guest.invitedTitle')}>
        <InviteBody avatar={host?.avatar_url} name={hostName} />
        <OptionRow
          icon="mic"
          label={t('live.guest.accept')}
          disabled={busyId === me}
          onPress={() => {
            if (!me) return;
            setInviteDismissed(myGuest?.updated_at ?? null);
            void guestAction(me, () => respondLiveInvite(liveId, true));
          }}
        />
        <OptionRow
          icon="close-circle-outline"
          danger
          label={t('live.guest.decline')}
          disabled={busyId === me}
          onPress={() => {
            if (!me) return;
            setInviteDismissed(myGuest?.updated_at ?? null);
            void guestAction(me, () => respondLiveInvite(liveId, false));
          }}
        />
      </Sheet>
    </View>
  );
}

function InviteBody({ avatar, name }: { avatar?: string | null; name: string }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  return (
    <View style={styles.invite}>
      <Avatar uri={avatar} name={name} size={64} />
      <Text style={[styles.inviteText, { color: colors.text }]}>{t('live.guest.invitedBody', { name })}</Text>
    </View>
  );
}

function RoundIcon({
  icon,
  label,
  onPress,
  active,
  disabled,
  badge,
  tint = '#fff',
}: {
  icon: ComponentProps<typeof Ionicons>['name'];
  label: string;
  onPress: () => void;
  active?: boolean;
  disabled?: boolean;
  badge?: number;
  tint?: string;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      hitSlop={4}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled, selected: !!active }}
      style={[styles.round, active && styles.roundActive, disabled && { opacity: 0.5 }]}
    >
      <Ionicons name={icon} size={21} color={tint} />
      {badge ? (
        <View style={styles.badge}>
          <Text style={styles.badgeText}>{badge > 9 ? '9+' : badge}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

function AudioStatus({
  status,
  error,
  onDismiss,
  onSettings,
}: {
  status: string;
  error: string | null;
  onDismiss: () => void;
  onSettings?: () => void;
}) {
  const { t } = useTranslation();
  if (error) {
    return (
      <View style={styles.audioError} accessibilityLiveRegion="polite" accessibilityRole="alert">
        <Ionicons name="warning" size={16} color="#FFD27A" />
        <Text style={styles.audioErrorText}>{t(error)}</Text>
        {onSettings ? (
          <Pressable onPress={onSettings} accessibilityRole="button" hitSlop={8}>
            <Text style={styles.audioLink}>{t('live.openSettings')}</Text>
          </Pressable>
        ) : null}
        <Pressable onPress={onDismiss} accessibilityRole="button" accessibilityLabel={t('live.close')} hitSlop={10}>
          <Ionicons name="close" size={16} color="#fff" />
        </Pressable>
      </View>
    );
  }
  if (status === 'connecting' || status === 'reconnecting') {
    return (
      <View style={styles.audioPill} accessibilityLiveRegion="polite">
        <ActivityIndicator size="small" color="#fff" />
        <Text style={styles.audioPillText}>{status === 'connecting' ? t('live.audio.connecting') : t('live.audio.reconnecting')}</Text>
      </View>
    );
  }
  return null;
}

// A gift shown as a line among the comments, as TikTok does.
type GiftLine = { id: string; at: string; sender: string; gift: string; emoji: string };
type FeedItem = { kind: 'comment'; c: LiveComment } | { kind: 'gift'; g: GiftLine };

const CommentList = memo(function CommentList({
  comments,
  gifts,
  loading,
  failed,
  me,
  onComment,
  onAttachment,
}: {
  comments: LiveComment[];
  me: string | null;
  gifts: GiftLine[];
  loading: boolean;
  failed: boolean;
  onComment: (c: LiveComment) => void;
  onAttachment: (c: LiveComment) => void;
}) {
  const { t } = useTranslation();
  // Comments and gift lines by time, inverted so the newest sits at the bottom.
  const data = useMemo<FeedItem[]>(
    () =>
      [
        ...comments.map((c) => ({ kind: 'comment' as const, c, at: c.created_at })),
        ...gifts.map((g) => ({ kind: 'gift' as const, g, at: g.at })),
      ]
        .sort((x, y) => (x.at < y.at ? 1 : x.at > y.at ? -1 : 0))
        .map(({ at: _at, ...item }) => item as FeedItem),
    [comments, gifts],
  );
  return (
    <FlatList
      data={data}
      inverted
      keyExtractor={(x) => (x.kind === 'comment' ? x.c.id : `g-${x.g.id}`)}
      style={styles.comments}
      contentContainerStyle={{ paddingHorizontal: 12, paddingVertical: 4 }}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
      ListEmptyComponent={
        // VirtualizedList already counter-flips the empty component of an
        // inverted list; flipping it again here drew it upside down.
        <View>
          {loading ? (
            <ActivityIndicator color="#fff" />
          ) : (
            <>
              <Text style={styles.chatEmpty}>{failed ? t('live.chat.loadFailed') : t('live.chat.empty')}</Text>
              {/* Everyone in the room is told the host can keep a highlight. */}
              {failed ? null : <Text style={styles.chatNotice}>{t('live.highlight.notice')}</Text>}
            </>
          )}
        </View>
      }
      renderItem={({ item }) =>
        item.kind === 'comment' ? (
          <CommentRow comment={item.c} me={me} onPress={onComment} onAttachment={onAttachment} />
        ) : (
          <View style={[styles.comment, styles.giftLine]} accessible accessibilityLabel={t('live.gifts.banner', { sender: item.g.sender, gift: item.g.gift })}>
            <Text style={styles.commentText}>
              <Text style={styles.commentName}>{item.g.sender} </Text>
              {t('live.gifts.lineSent', { gift: item.g.gift })} {item.g.emoji}
            </Text>
          </View>
        )
      }
    />
  );
});

const CommentRow = memo(function CommentRow({
  comment,
  me,
  onPress,
  onAttachment,
}: {
  comment: LiveComment;
  me: string | null;
  onPress: (c: LiveComment) => void;
  onAttachment: (c: LiveComment) => void;
}) {
  const { t, i18n } = useTranslation();
  const name = comment.user?.name || comment.user?.handle || t('live.someone');
  if (comment.media_url) {
    const image = comment.media_kind === 'image';
    return (
      <View style={[styles.comment, styles.attachRow]}>
        <Avatar uri={comment.user?.avatar_url} name={name} size={26} />
        <View style={{ flexShrink: 1, gap: 5 }}>
          <View style={styles.attachHead}>
            <Text style={[styles.commentText, styles.commentName, { flexShrink: 1 }]} numberOfLines={1}>
              {name}
            </Text>
            {/* In sight, not only on a long press: a photo sent by mistake is urgent. */}
            {comment.user?.id === me ? (
              <Pressable onPress={() => onPress(comment)} hitSlop={12} accessibilityRole="button">
                <Text style={styles.attachRemove}>{t('liveAttach.remove')}</Text>
              </Pressable>
            ) : null}
          </View>
          <Pressable
            onPress={() => onAttachment(comment)}
            onLongPress={() => onPress(comment)}
            delayLongPress={350}
            accessibilityRole="button"
            accessibilityLabel={`${name}: ${image ? t('liveAttach.viewPhoto') : t('liveAttach.openFile', { name: comment.media_name ?? '' })}`}
            style={image ? styles.attachPhoto : styles.attachFile}
          >
            {image ? (
              <Image source={{ uri: comment.media_url }} style={StyleSheet.absoluteFill} contentFit="cover" />
            ) : (
              <>
                <Ionicons name="document-text" size={24} color="#fff" />
                <View style={{ flexShrink: 1 }}>
                  <Text style={styles.attachName} numberOfLines={2}>
                    {comment.media_name}
                  </Text>
                  {comment.media_size ? <Text style={styles.attachSize}>{formatBytes(comment.media_size, i18n.language)}</Text> : null}
                </View>
              </>
            )}
          </Pressable>
        </View>
      </View>
    );
  }
  return (
    <Pressable
      onLongPress={() => onPress(comment)}
      delayLongPress={350}
      accessibilityRole="button"
      accessibilityLabel={`${name}: ${comment.text}`}
      accessibilityHint={t('live.chat.longPressHint')}
      accessibilityActions={[{ name: 'longpress', label: t('live.options') }]}
      onAccessibilityAction={() => onPress(comment)}
      style={styles.comment}
    >
      <Avatar uri={comment.user?.avatar_url} name={name} size={26} />
      <Text style={styles.commentText}>
        <Text style={styles.commentName}>{name} </Text>
        {comment.text}
      </Text>
    </Pressable>
  );
});

function EndedCard({ live, isHost, peak, onDone }: { live: LiveStream; isHost: boolean; peak: number; onDone: () => void }) {
  const { t } = useTranslation();
  // The host's recording on this phone, for a highlight (0167).
  const [canHighlight] = useState(() => isHost && !!recordingFor(live.id));
  const insets = useSafeAreaInsets();
  const seconds = live.ended_at
    ? (new Date(live.ended_at).getTime() - new Date(live.started_at).getTime()) / 1000
    : 0;
  // A plain way out, not only "Other lives" (client, 3 Dec 2026).
  const close = () => (router.canGoBack() ? router.back() : router.replace('/'));
  return (
    <View style={[StyleSheet.absoluteFill, styles.endedWrap]} accessibilityViewIsModal>
      <Pressable
        onPress={close}
        hitSlop={10}
        style={[styles.close, styles.endedClose, { top: insets.top + 8 }]}
        accessibilityRole="button"
        accessibilityLabel={t('live.close')}
      >
        <Ionicons name="close" size={26} color="#fff" />
      </Pressable>
      <View style={styles.ended}>
        <Ionicons name="radio-outline" size={40} color="#fff" />
        <Text style={styles.endedTitle} accessibilityRole="header">
          {isHost ? t('live.ended.hostTitle') : t('live.ended.title')}
        </Text>
        <Text style={styles.endedSub}>
          {isHost
            ? t('live.ended.summary', { time: formatDuration(seconds), count: Math.max(peak, live.viewer_count) })
            : t('live.ended.thanks')}
        </Text>
        {canHighlight ? (
          <Button title={t('live.highlight.make')} onPress={() => router.replace(`/live/highlight/${live.id}`)} style={styles.wide} />
        ) : null}
        <Button
          title={isHost ? t('live.ended.done') : t('live.ended.more')}
          onPress={onDone}
          variant={canHighlight ? 'secondary' : 'primary'}
          style={styles.wide}
        />
      </View>
    </View>
  );
}

const BG_BLUR_KEY = 'flyp.live.bgBlur';

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: BG },
  dim: { backgroundColor: 'rgba(0,4,33,0.45)' },
  center: { alignItems: 'center', justifyContent: 'center', gap: 12 },
  centerTitle: { color: '#fff', fontSize: 18, fontWeight: '800', textAlign: 'center' },
  centerText: { color: DIM, fontSize: 14, textAlign: 'center' },
  wide: { alignSelf: 'stretch', paddingHorizontal: 24 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 10 },
  endedClose: { position: 'absolute', end: 12 },
  close: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  subRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 10, marginTop: 8 },
  rankChip: { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: 'rgba(0,0,0,0.35)', borderRadius: 12, paddingHorizontal: 9, minHeight: 26 },
  rankChipText: { color: '#fff', fontSize: 11.5, fontWeight: '700' },
  giftBtn: { width: 40, height: 40, borderRadius: 20, backgroundColor: '#E8478A', alignItems: 'center', justifyContent: 'center' },
  giftLine: { backgroundColor: 'rgba(232,71,138,0.35)' },
  hostInfo: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1, minHeight: 44 },
  hostName: { color: '#fff', fontSize: 14, fontWeight: '800' },
  hostHandle: { color: DIM, fontSize: 12 },
  headerRight: { flexDirection: 'row', alignItems: 'center', gap: 4, marginStart: 'auto' },
  liveBadge: { flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: '#ff2d55', borderRadius: 6, paddingHorizontal: 7, paddingVertical: 3 },
  liveBadgeText: { color: '#fff', fontSize: 11, fontWeight: '900' },
  liveBadgeTime: { color: '#fff', fontSize: 11, fontWeight: '700', fontVariant: ['tabular-nums'] },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: 'rgba(0,0,0,0.4)', borderRadius: 6, paddingHorizontal: 7, paddingVertical: 3 },
  blurToggle: { marginStart: 'auto', paddingVertical: 5 },
  pillText: { color: '#fff', fontSize: 11, fontWeight: '700' },
  endBtn: { backgroundColor: '#ff2d55', borderRadius: 18, width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  endText: { color: '#fff', fontWeight: '800', fontSize: 13 },
  title: { color: '#fff', fontSize: 13, fontWeight: '700', flexShrink: 1, textShadowColor: 'rgba(0,0,0,0.6)', textShadowRadius: 3 },
  stage: { marginTop: 18 },
  bottom: { maxHeight: '48%' },
  bannerSlot: { minHeight: 44, justifyContent: 'center' },
  comments: { flexGrow: 0, maxHeight: 230, width: '78%' },
  comment: { flexDirection: 'row', alignItems: 'flex-start', alignSelf: 'flex-start', gap: 6, paddingVertical: 4, paddingHorizontal: 8, marginVertical: 2, borderRadius: 14, backgroundColor: 'rgba(0,0,0,0.28)', maxWidth: '100%' },
  commentText: { color: '#fff', fontSize: 14, lineHeight: 19, flexShrink: 1, textShadowColor: 'rgba(0,0,0,0.6)', textShadowRadius: 3 },
  attachRow: { alignItems: 'flex-start' },
  attachHead: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  attachRemove: { color: '#fff', fontSize: 13, fontWeight: '700', textDecorationLine: 'underline' },
  attachPhoto: { width: 168, height: 126, borderRadius: 12, overflow: 'hidden', backgroundColor: 'rgba(255,255,255,0.15)' },
  attachFile: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 48, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 12, backgroundColor: 'rgba(255,255,255,0.18)' },
  attachName: { color: '#fff', fontSize: 13.5, fontWeight: '700' },
  attachSize: { color: 'rgba(255,255,255,0.75)', fontSize: 12 },
  attachBtn: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  commentName: { color: 'rgba(255,255,255,0.75)', fontWeight: '800' },
  chatEmpty: { color: DIM, fontSize: 13, textAlign: 'center', paddingVertical: 8 },
  chatNotice: { color: 'rgba(255,255,255,0.6)', fontSize: 12, marginTop: 6, textAlign: 'center' },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 6, paddingTop: 8 },
  inputWrap: { flex: 1, minWidth: 96, flexDirection: 'row', alignItems: 'center', backgroundColor: 'rgba(255,255,255,0.14)', borderRadius: 22, paddingStart: 12, paddingEnd: 4, minHeight: 44 },
  input: { flex: 1, color: '#fff', fontSize: 15, paddingVertical: 10 },
  sendBtn: { width: 36, height: 36, borderRadius: 18, backgroundColor: '#1E56D6', alignItems: 'center', justifyContent: 'center' },
  round: { width: 36, height: 36, borderRadius: 18, backgroundColor: 'rgba(255,255,255,0.14)', alignItems: 'center', justifyContent: 'center' },
  roundActive: { backgroundColor: 'rgba(30,86,214,0.85)' },
  badge: { position: 'absolute', top: -2, end: -2, minWidth: 18, height: 18, borderRadius: 9, backgroundColor: '#ff2d55', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4 },
  badgeText: { color: '#fff', fontSize: 10, fontWeight: '800' },
  audioError: { flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 16, marginTop: 10, padding: 10, borderRadius: 12, backgroundColor: 'rgba(120,20,40,0.75)' },
  audioErrorText: { color: '#fff', fontSize: 13, flex: 1 },
  audioLink: { color: '#9CC2FF', fontSize: 13, fontWeight: '800' },
  audioPill: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'center', marginTop: 10, paddingHorizontal: 12, paddingVertical: 5, borderRadius: 14, backgroundColor: 'rgba(0,0,0,0.4)' },
  audioPillText: { color: '#fff', fontSize: 12, fontWeight: '600' },
  invite: { alignItems: 'center', gap: 12, paddingVertical: 18, paddingHorizontal: 24 },
  inviteText: { fontSize: 15, textAlign: 'center' },
  endedWrap: { backgroundColor: 'rgba(0,4,33,0.82)', alignItems: 'center', justifyContent: 'center', padding: 28 },
  ended: { alignItems: 'center', gap: 10, alignSelf: 'stretch' },
  endedTitle: { color: '#fff', fontSize: 22, fontWeight: '800', textAlign: 'center' },
  endedSub: { color: DIM, fontSize: 15, textAlign: 'center', marginBottom: 8 },
});
