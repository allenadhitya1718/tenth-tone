import { Ionicons } from "@expo/vector-icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as Clipboard from "expo-clipboard";
import * as Haptics from "expo-haptics";
import * as ImagePicker from "expo-image-picker";
import { type Href, router } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AccessibilityInfo,
  ActivityIndicator,
  FlatList,
  I18nManager,
  KeyboardAvoidingView,
  type ListRenderItem,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";

import {
  acceptChatRequest,
  type ChatListItem,
  chatKeys,
  declineChatRequest,
  fetchChatInfo,
  fetchChats,
  setChatMuted,
  type Tick,
  tickFor,
  isExpired,
} from "@/api/chat";
import { fetchGroup, groupKeys, isAdminRole } from "@/api/groups";
import { ApiError } from "@/api/client";
import { type Gif, gifStoredUrl } from "@/api/gifs";
import type { PollMeta } from "@/api/polls";
import type { LocalMedia } from "@/api/upload";
import { showAlert } from "@/components/Dialog";
import { showToast as showAppToast } from "@/components/Toast";
import { NotFoundState } from "@/components/NotFoundState";
import { Button } from "@/components/ui";
import { launchCameraFor, takeRecoveredCamera } from "@/lib/pendingCamera";
import { useAuth } from "@/providers/AuthProvider";
import { useTheme } from "@/providers/ThemeProvider";

import { AttachSheet, type AttachKind } from "./AttachSheet";
import {
  contactMeta,
  contactsAvailable,
  documentsAvailable,
  pickContact,
  formatBytes,
  pickDocument,
  PickerError,
} from "./attachPickers";
import { Avatar } from "./Avatar";
import { ChatBackground } from "./ChatBackground";
import { ChatThemeContext, themeChips } from "./chatThemeContext";
import { Composer } from "./Composer";
import { DisappearingSheet, useSaveDisappearing } from "./DisappearingSheet";
import { useDisappearSwipe } from "./DisappearSwipe";
import { dayKey, dayLabel, disappearingLabel, translateTitle } from "./format";
import { ImageViewer } from "./ImageViewer";
import { locationLink } from "./location";
import { themeFor } from "./themes";
import { DaySeparator, MessageBubble } from "./MessageBubble";
import { MessageInfoSheet } from "./MessageInfoSheet";
import { MessageMenu } from "./MessageMenu";
import { PollComposer } from "./PollComposer";
import { useChatExtrasSupport, usePollLive } from "./useChatExtras";
import { useGroupLive } from "./useGroupLive";
import { type ThreadMessage, useThread } from "./useThread";
import { useWalkie } from "./walkie/useWalkie";
import { WalkieBanner } from "./walkie/WalkieBanner";
import { useActiveChat } from "@/features/notifications/push";
import { CallButtons, GroupCallButtons } from "@/features/call/CallButtons";
import { PlacePicker } from "@/features/place/PlacePicker";
import { presenceLabel, usePresence } from "@/features/presence/usePresence";
import { sendRefusalKey } from "@/lib/serverError";

// Client note 26: live walkie-talkie voice (push-to-talk over an Agora
// channel per chat, nothing stored) lives in ./walkie; the thread owns the
// session so it ends with the screen.

type Row =
  | { kind: "day"; key: string; label: string }
  | {
      kind: "msg";
      key: string;
      msg: ThreadMessage;
      tick: Tick | null;
      author: string | null;
    };

const EMPTY: ThreadMessage[] = [];
const MAX_CHAT_FILE = 20 * 1024 * 1024;

export function ChatThread({ chatId }: { chatId: string }) {
  // Pushes for the chat on screen are not shown as banners.
  useActiveChat(chatId);
  const { t, i18n } = useTranslation();
  const { colors } = useTheme();
  const { session } = useAuth();
  const me = session?.user.id;
  const qc = useQueryClient();
  const listRef = useRef<FlatList<Row>>(null);

  const info = useQuery({
    queryKey: chatKeys.info(chatId),
    queryFn: () => fetchChatInfo(chatId),
  });

  // ---------- mute notifications (0161), as on WhatsApp ----------
  const mutedUntil = info.data?.mutedUntil ?? null;
  const mute = useMutation({
    mutationFn: (until: Date | "always" | null) => setChatMuted(chatId, until),
    onSuccess: (_r, until) => {
      void qc.invalidateQueries({ queryKey: chatKeys.info(chatId) });
      void qc.invalidateQueries({ queryKey: chatKeys.chats() });
      showAppToast(
        t(until ? "chat.mute.done" : "chat.mute.undone"),
        until ? "notifications-off" : "notifications",
      );
    },
    onError: () => showAlert(t("chat.mute.failed")),
  });
  const chooseMute = useCallback(() => {
    const hours = (h: number) => new Date(Date.now() + h * 3600_000);
    showAlert(t("chat.mute.title"), t("chat.mute.body"), [
      { text: t("chat.mute.h8"), onPress: () => mute.mutate(hours(8)) },
      { text: t("chat.mute.week"), onPress: () => mute.mutate(hours(24 * 7)) },
      { text: t("chat.mute.always"), onPress: () => mute.mutate("always") },
      { text: t("common.cancel"), style: "cancel" },
    ]);
  }, [mute, t]);
  // ---------- disappearing messages (0181) ----------
  // null until 0181 is applied: the option is then not offered.
  const disappearing = info.data?.disappearing ?? null;
  const inGroup = info.data?.type === "group";
  const [disappearOpen, setDisappearOpen] = useState(false);
  // In a group only admins may change it (the sheet then shows it read-only).
  const groupRole = useQuery({
    queryKey: groupKeys.detail(chatId),
    queryFn: () => fetchGroup(chatId),
    enabled: inGroup,
  });
  // Until the role is known the choice is offered; the server still refuses a non-admin.
  const canChangeDisappear =
    !inGroup || !groupRole.data || isAdminRole(groupRole.data.myRole ?? null);
  // Instagram-style: pull up past the newest message to turn "After seen" on, again to turn it off.
  const saveDisappear = useSaveDisappearing(chatId);
  const disappearOn = !!disappearing && disappearing !== "off";
  const swipe = useDisappearSwipe({
    enabled: !!disappearing && canChangeDisappear && !saveDisappear.isPending,
    on: disappearOn,
    onToggle: () => saveDisappear.mutate(disappearOn ? "off" : "seen"),
  });

  const openChatMenu = useCallback(() => {
    showAlert(t("chat.mute.menu"), undefined, [
      {
        text: inGroup ? t("groupInfo.title") : t("dmInfo.title"),
        onPress: () => router.push(`/chat-info/${chatId}` as Href),
      },
      {
        text: t("chatMedia.title"),
        onPress: () => router.push(`/chat-media/${chatId}` as Href),
      },
      ...(disappearing
        ? [
            {
              text:
                disappearing === "off"
                  ? t("chatDisappear.title")
                  : `${t("chatDisappear.title")}: ${disappearingLabel(disappearing, t)}`,
              onPress: () => setDisappearOpen(true),
            },
          ]
        : []),
      mutedUntil
        ? { text: t("chat.mute.unmute"), onPress: () => mute.mutate(null) }
        : { text: t("chat.mute.action"), onPress: chooseMute },
      {
        text: t("chatTheme.title"),
        onPress: () => router.push(`/chat-theme/${chatId}` as Href),
      },
      { text: t("common.cancel"), style: "cancel" },
    ]);
  }, [mutedUntil, mute, chooseMute, chatId, t, inGroup, disappearing]);
  // Whether this thread is an unaccepted request comes from the inbox list
  // (chat_request_flags); it is never guessed.
  const chats = useQuery({ queryKey: chatKeys.chats(), queryFn: fetchChats });
  const listed = chats.data?.find((c) => c.id === chatId);
  const isRequest = listed?.is_request === true;

  const { messages, receipts, send, react, remove } = useThread(
    chatId,
    me,
    info.data,
  );

  const myName =
    (session?.user.user_metadata as { name?: string } | undefined)?.name ??
    null;
  const walkie = useWalkie({
    chatId,
    me,
    myName,
    others: info.data?.others,
    // Not inside an unanswered request: accepting comes first.
    allowed: !!info.data && !isRequest,
    chatName: info.data?.title ?? listed?.title ?? null,
  });

  const [emojiOpen, setEmojiOpen] = useState(false);
  const [replyTo, setReplyTo] = useState<ThreadMessage | null>(null);
  const [menuFor, setMenuFor] = useState<ThreadMessage | null>(null);
  const [infoFor, setInfoFor] = useState<ThreadMessage | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    AccessibilityInfo.announceForAccessibility(msg);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 2000);
  }, []);
  useEffect(
    () => () => {
      if (toastTimer.current) clearTimeout(toastTimer.current);
    },
    [],
  );

  const isGroup = info.data?.type === "group";
  // Name, photo and member count repaint when anyone changes the group (0147).
  // Group changes and chat themes (0147, 0149) both write a system line.
  useGroupLive(chatId);
  const other = !isGroup ? info.data?.others[0] : undefined;
  const title = translateTitle(info.data?.title ?? listed?.title ?? "", t);
  const photo = info.data?.photo || listed?.avatar || null;

  // Oldest-to-newest messages become newest-first rows for the inverted
  // list, with a day label above (after, in array order) each day's first
  // message.
  // 0181: a disappearing message leaves the screen when its time is up, even
  // before the server's purge deletes it (the purge then confirms it).
  const [nowTick, setNowTick] = useState(() => Date.now());
  const anyExpiring = !!messages.data?.some((m) => m.expires_at);
  useEffect(() => {
    if (!anyExpiring) return;
    const id = setInterval(() => setNowTick(Date.now()), 30_000);
    return () => clearInterval(id);
  }, [anyExpiring]);
  const list = useMemo(
    () =>
      anyExpiring
        ? (messages.data ?? EMPTY).filter((m) => !isExpired(m, nowTick))
        : (messages.data ?? EMPTY),
    [messages.data, anyExpiring, nowTick],
  );
  const receiptList = receipts.data;
  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    let lastDay = "";
    const names = new Map(
      (info.data?.others ?? []).map((o) => [o.id, o.name || o.handle || ""]),
    );
    for (const m of list) {
      const day = dayKey(m.created_at);
      if (day && day !== lastDay) {
        lastDay = day;
        out.push({
          kind: "day",
          key: `day-${day}`,
          label: dayLabel(m.created_at, t, i18n.language),
        });
      }
      const mine = m.from_user_id === me;
      out.push({
        kind: "msg",
        key: m.localId ?? m.id,
        msg: m,
        tick: mine && !m.pending ? tickFor(m, receiptList ?? []) : null,
        author:
          isGroup && !mine
            ? m.from?.name || names.get(m.from_user_id) || null
            : null,
      });
    }
    return out.reverse();
  }, [list, receiptList, me, isGroup, info.data?.others, t, i18n.language]);

  // ---------- Sending ----------

  const failSend = useCallback(
    (e: unknown) => {
      const quota = e instanceof ApiError && e.code === "quota_exceeded";
      const why = quota ? "chat.errQuota" : sendRefusalKey(e);
      if (!why) console.warn("chat: send failed:", (e as Error)?.message ?? e);
      showAlert(t("chat.sendFailed"), why ? t(why) : undefined);
    },
    [t],
  );

  const sendText = useCallback(
    async (text: string) => {
      const reply = replyTo;
      setReplyTo(null);
      try {
        return await send({ text, replyTo: reply });
      } catch (e) {
        failSend(e);
        return false;
      }
    },
    [send, replyTo, failSend],
  );

  const sendMedia = useCallback(
    async (type: "image" | "voice" | "video", media: LocalMedia) => {
      const reply = replyTo;
      setReplyTo(null);
      try {
        await send({ text: "", type, media, replyTo: reply });
      } catch (e) {
        failSend(e);
      }
    },
    [send, replyTo, failSend],
  );

  const sendVoice = useCallback(
    (media: LocalMedia) => void sendMedia("voice", media),
    [sendMedia],
  );

  // A GIF from the emoji panel's GIF tab. Its description travels as the
  // text: the bubble's accessibility label, and what an older app shows.
  const sendGif = useCallback(
    async (gif: Gif) => {
      const reply = replyTo;
      setReplyTo(null);
      try {
        await send({
          text: gif.description,
          type: "gif",
          attachmentUrl: gifStoredUrl(gif),
          replyTo: reply,
        });
      } catch (e) {
        // Before 0144 the database does not accept type 'gif'.
        if (
          /messages_type_check|messages_gif_url_check/.test(
            String((e as Error)?.message ?? ""),
          )
        ) {
          showAlert(t("chat.sendFailed"), t("gif.unavailable"));
          return;
        }
        failSend(e);
      }
    },
    [send, replyTo, failSend, t],
  );
  const onSendGif = useCallback((gif: Gif) => void sendGif(gif), [sendGif]);

  // ---------- The "+" sheet: camera, photos, video, location ----------
  // (0178) and document, contact, poll: offered once the server has 0178,
  // and the two pickers only in a build that has their native modules.
  const [attachOpen, setAttachOpen] = useState(false);
  const [placeOpen, setPlaceOpen] = useState(false);
  const [pollOpen, setPollOpen] = useState(false);
  const extras = useChatExtrasSupport();
  usePollLive(chatId, extras);
  const hiddenAttach = useMemo(() => {
    const h = new Set<AttachKind>();
    if (!extras) {
      h.add("poll");
      h.add("contact");
      h.add("document");
    }
    if (!contactsAvailable()) h.add("contact");
    if (!documentsAvailable()) h.add("document");
    return h;
  }, [extras]);
  const openAttach = useCallback(() => {
    setEmojiOpen(false);
    setAttachOpen(true);
  }, []);

  const sendAsset = useCallback(
    async (a: ImagePicker.ImagePickerAsset) => {
      const video = a.type === "video";
      // chat-media takes files up to 20 MB (0031).
      if (video && a.fileSize && a.fileSize > MAX_CHAT_FILE) {
        showAlert(t("attach.tooBig"));
        return;
      }
      await sendMedia(video ? "video" : "image", {
        uri: a.uri,
        mimeType: a.mimeType ?? (video ? "video/mp4" : "image/jpeg"),
        size: a.fileSize ?? null,
        name: a.fileName ?? null,
      });
    },
    [sendMedia, t],
  );

  // A poll, contact card or document send. The server's own refusals of
  // their content (0178 guard_message_meta) get a sentence of their own.
  const sendExtra = useCallback(
    async (input: {
      text: string;
      type: "poll" | "contact" | "file";
      meta: Record<string, unknown>;
      media?: LocalMedia;
    }) => {
      const reply = replyTo;
      setReplyTo(null);
      try {
        await send({ ...input, replyTo: reply });
      } catch (e) {
        const msg = String((e as Error)?.message ?? "");
        if (
          /file_too_large|exceeded the maximum allowed size|Payload too large/i.test(
            msg,
          )
        ) {
          showAlert(t("attach.docs.tooBig"));
          return;
        }
        if (/file_type_not_allowed/.test(msg)) {
          showAlert(t("attach.docs.badType"));
          return;
        }
        if (/messages_type_check|poll_|contact_|file_invalid/.test(msg)) {
          showAlert(t("chat.sendFailed"), t("attach.notReady"));
          return;
        }
        failSend(e);
      }
    },
    [send, replyTo, failSend, t],
  );

  const sendPoll = useCallback(
    (poll: PollMeta) =>
      void sendExtra({ text: poll.question, type: "poll", meta: poll }),
    [sendExtra],
  );

  const pickerFailed = useCallback(
    (e: unknown) => {
      const code = e instanceof PickerError ? e.code : null;
      if (code === "contacts_denied") showAlert(t("attach.contacts.denied"));
      else if (code === "contact_empty") showAlert(t("attach.contacts.empty"));
      else if (code === "file_too_large") showAlert(t("attach.docs.tooBig"));
      else if (code === "file_type") showAlert(t("attach.docs.badType"));
      else showToast(t("chat.pickFailed"));
    },
    [showToast, t],
  );

  const onAttach = useCallback(
    async (kind: AttachKind) => {
      if (kind === "location") {
        setPlaceOpen(true);
        return;
      }
      if (kind === "poll") {
        setPollOpen(true);
        return;
      }
      if (kind === "contact" || kind === "document") {
        // Let the sheet finish closing: iOS will not present the system
        // picker over a modal that is still going away.
        await new Promise((r) =>
          setTimeout(r, Platform.OS === "ios" ? 450 : 0),
        );
        try {
          if (kind === "contact") {
            const c = await pickContact();
            if (c)
              await sendExtra({
                text: c.name,
                type: "contact",
                meta: contactMeta(c),
              });
          } else {
            const d = await pickDocument();
            // Like WhatsApp: say what is about to go and to whom, and send
            // only on a second tap, so a wrong file is never sent by mistake.
            if (d) {
              const who = title.trim();
              showAlert(
                who
                  ? t("attach.docs.confirmTo", { name: who })
                  : t("attach.docs.confirm"),
                `${d.meta.name}\n${formatBytes(d.meta.size, i18n.language)}`,
                [
                  { text: t("common.cancel"), style: "cancel" },
                  {
                    text: t("attach.docs.send"),
                    onPress: () =>
                      void sendExtra({
                        text: d.meta.name,
                        type: "file",
                        meta: d.meta,
                        media: d.media,
                      }),
                  },
                ],
              );
            }
          }
        } catch (e) {
          pickerFailed(e);
        }
        return;
      }
      try {
        let res: ImagePicker.ImagePickerResult;
        if (kind === "camera") {
          const perm = await ImagePicker.requestCameraPermissionsAsync();
          if (!perm.granted) {
            showAlert(t("attach.cameraDenied"));
            return;
          }
          res = await launchCameraFor(
            { screen: "chat", chatId },
            { mediaTypes: ["images"], quality: 0.8 },
          );
        } else {
          res = await ImagePicker.launchImageLibraryAsync(
            kind === "video"
              ? {
                  mediaTypes: ["videos"],
                  videoMaxDuration: 180,
                  videoQuality:
                    ImagePicker.UIImagePickerControllerQualityType.Medium,
                }
              : { mediaTypes: ["images"], quality: 0.8 },
          );
        }
        if (res.canceled || !res.assets?.[0]) return;
        await sendAsset(res.assets[0]);
      } catch {
        showToast(t("chat.pickFailed"));
      }
    },
    [
      sendAsset,
      showToast,
      t,
      i18n.language,
      title,
      chatId,
      sendExtra,
      pickerFailed,
    ],
  );

  // Android killed the app while the camera was open: the photo taken then
  // is sent now, as it would have been (lib/pendingCamera.ts).
  useEffect(() => {
    const timer = setTimeout(() => {
      const a = takeRecoveredCamera(
        (o) => o.screen === "chat" && o.chatId === chatId,
      );
      if (a) sendAsset(a).catch(() => showToast(t("chat.pickFailed")));
    }, 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const sendLocation = useCallback(
    async (place: { name: string; lat: number; lng: number }) => {
      const reply = replyTo;
      setReplyTo(null);
      try {
        await send({
          text: locationLink(place.lat, place.lng, place.name),
          type: "location",
          replyTo: reply,
        });
      } catch (e) {
        failSend(e);
      }
    },
    [send, replyTo, failSend],
  );

  // ---------- Message actions ----------

  const openMenu = useCallback((m: ThreadMessage) => {
    void Haptics.selectionAsync().catch(() => {});
    setEmojiOpen(false);
    setMenuFor(m);
  }, []);

  const onReact = useCallback(
    (m: ThreadMessage, emoji: string) => {
      react(m.id, emoji).catch(() => showToast(t("chat.reactFailed")));
    },
    [react, showToast, t],
  );

  const onCopy = useCallback(
    (m: ThreadMessage) => {
      // A shared video copies its link (0146), anything else its text.
      if (m.type === "video_share") {
        if (!m.attachment_url) return;
        void Clipboard.setStringAsync(m.attachment_url).then(() =>
          showToast(t("sendTo.linkCopied")),
        );
        return;
      }
      if (!m.text) return;
      void Clipboard.setStringAsync(m.text).then(() =>
        showToast(t("chat.copied")),
      );
    },
    [showToast, t],
  );

  const onDelete = useCallback(
    (m: ThreadMessage) => {
      // Messages are deleted outright (own messages only), so it is gone for
      // everyone in the chat; the dialog says exactly that.
      showAlert(t("fix4.chatDeleteTitle"), t("fix4.chatDeleteBody"), [
        { text: t("chat.cancel"), style: "cancel" },
        {
          text: t("fix4.chatDeleteConfirm"),
          style: "destructive",
          onPress: () => {
            if (replyTo?.id === m.id) setReplyTo(null);
            remove(m.id).catch(() => showToast(t("chat.deleteFailed")));
          },
        },
      ]);
    },
    [remove, replyTo, showToast, t],
  );

  const scrollToMessage = useCallback(
    (id: string) => {
      const index = rows.findIndex((r) => r.kind === "msg" && r.msg.id === id);
      if (index === -1) {
        showToast(t("chat.quoteNotLoaded"));
        return;
      }
      listRef.current?.scrollToIndex({
        index,
        animated: true,
        viewPosition: 0.5,
      });
    },
    [rows, showToast, t],
  );

  // ---------- Requests ----------

  const accept = useMutation({
    mutationFn: () => acceptChatRequest(chatId),
    onSuccess: () => {
      qc.setQueryData<ChatListItem[]>(chatKeys.chats(), (l) =>
        l?.map((c) => (c.id === chatId ? { ...c, is_request: false } : c)),
      );
      void qc.invalidateQueries({ queryKey: chatKeys.chats(), exact: true });
      showToast(t("chat.requestAccepted"));
    },
    onError: () => showAlert(t("chat.acceptFailed")),
  });

  const decline = useMutation({
    mutationFn: () => declineChatRequest(chatId),
    onSuccess: () => {
      qc.setQueryData<ChatListItem[]>(chatKeys.chats(), (l) =>
        l?.filter((c) => c.id !== chatId),
      );
      void qc.invalidateQueries({ queryKey: chatKeys.chats(), exact: true });
      goBack();
    },
    onError: () => showAlert(t("chat.declineFailed")),
  });

  const confirmDecline = () =>
    showAlert(t("chat.declineTitle"), t("chat.declineBody"), [
      { text: t("chat.cancel"), style: "cancel" },
      {
        text: t("chat.decline"),
        style: "destructive",
        onPress: () => decline.mutate(),
      },
    ]);

  // Swipe-to-reply (and the bubble's "Reply" accessibility action). The
  // composer focuses its input when replyTo changes.
  const swipeReply = useCallback((m: ThreadMessage) => {
    setEmojiOpen(false);
    // A new object each time, so swiping the same message again still
    // brings the keyboard back.
    setReplyTo({ ...m });
  }, []);

  // ---------- Rendering ----------

  const renderItem = useCallback<ListRenderItem<Row>>(
    ({ item }) =>
      item.kind === "day" ? (
        <DaySeparator label={item.label} />
      ) : (
        <MessageBubble
          item={item.msg}
          mine={item.msg.from_user_id === me}
          tick={item.tick}
          authorName={item.author}
          myId={me}
          onMenu={openMenu}
          onOpenImage={setViewing}
          onQuotePress={scrollToMessage}
          onReply={isRequest ? undefined : swipeReply}
          isGroup={isGroup}
        />
      ),
    [me, openMenu, scrollToMessage, isRequest, swipeReply, isGroup],
  );

  const replyName = replyTo
    ? replyTo.from_user_id === me
      ? t("chat.replyToYourself")
      : replyTo.from?.name || (!isGroup && title)
        ? t("chat.replyingTo", { name: replyTo.from?.name || title })
        : t("fix4.quotedMessage")
    : "";

  // 0149: the chat's theme runs behind the header and the composer too, as on
  // Instagram; the header takes the theme's contrast.
  const chatTheme = themeFor(info.data?.theme, info.data?.wallpaper);
  const chips = chatTheme ? themeChips(chatTheme) : null;
  const ink = chips?.onBg ?? colors.text;
  const inkMuted = chips?.onBgMuted ?? colors.muted;

  const presence = usePresence(!isGroup && !isRequest ? other?.id : null);
  const seen = presenceLabel(presence.data, t, i18n.language);
  const seenNow = seen === t("presence.activeNow");

  const closeEmoji = useCallback(() => setEmojiOpen(false), []);
  const cancelReply = useCallback(() => setReplyTo(null), []);

  // A link to a conversation that does not exist (or is not yours): no empty
  // thread with a live composer.
  if (info.data?.missing) {
    return (
      <NotFoundState
        icon="chatbubbles-outline"
        title={t("fix4.notFoundChatTitle")}
        body={t("fix4.notFoundChatBody")}
      />
    );
  }

  return (
    <ChatThemeContext.Provider value={chatTheme}>
      <SafeAreaView
        style={[
          styles.root,
          { backgroundColor: chatTheme ? "#000" : colors.bg },
        ]}
        edges={["top", "bottom"]}
      >
        {chatTheme ? (
          <ChatBackground
            theme={info.data?.theme}
            wallpaper={info.data?.wallpaper}
          />
        ) : null}
        {chatTheme ? (
          <StatusBar style={chatTheme.dark ? "light" : "dark"} />
        ) : null}
        <View
          style={[
            styles.header,
            chatTheme
              ? styles.headerOnTheme
              : { borderBottomColor: colors.border },
          ]}
        >
          <Pressable
            onPress={goBack}
            hitSlop={10}
            style={styles.headerBtn}
            accessibilityRole="button"
            accessibilityLabel={t("chat.back")}
          >
            <Ionicons
              name={I18nManager.isRTL ? "chevron-forward" : "chevron-back"}
              size={28}
              color={ink}
            />
          </Pressable>
          {/* A DM opens the other person's profile; a group opens Group Info
            (rename, photo, members, leave). */}
          <Pressable
            onPress={() => {
              if (other) router.push(`/user/${other.id}`);
              else if (isGroup) router.push(`/chat-info/${chatId}` as Href);
            }}
            disabled={!other && !isGroup}
            style={styles.identity}
            accessibilityRole={other || isGroup ? "button" : "header"}
            accessibilityLabel={title}
            accessibilityHint={
              other
                ? t("chat.openProfileHint")
                : isGroup
                  ? t("groupInfo.openHint")
                  : undefined
            }
          >
            <Avatar uri={photo} name={title} size={38} />
            <View style={styles.identityText}>
              <View style={styles.nameLine}>
                <Text
                  style={[styles.headerName, { color: ink }]}
                  numberOfLines={1}
                >
                  {title || " "}
                </Text>
                {/* 0181: disappearing messages are on in this chat. */}
                {disappearing && disappearing !== "off" ? (
                  <Ionicons
                    name="timer-outline"
                    size={14}
                    color={inkMuted}
                    accessible
                    accessibilityLabel={t("chatDisappear.headerA11y", {
                      mode: disappearingLabel(disappearing, t),
                    })}
                  />
                ) : null}
              </View>
              {isGroup ? (
                <Text
                  style={[styles.headerSub, { color: inkMuted }]}
                  numberOfLines={1}
                >
                  {t("chat.members", { count: info.data?.memberCount ?? 0 })}
                </Text>
              ) : seen ? (
                // 0152: "Active now" / "Last seen ..." when they share it.
                <Text
                  style={[
                    styles.headerSub,
                    {
                      color: seenNow
                        ? chatTheme
                          ? chatTheme.accent
                          : colors.success
                        : inkMuted,
                    },
                  ]}
                  numberOfLines={1}
                >
                  {seen}
                </Text>
              ) : other?.handle ? (
                <Text
                  style={[styles.headerSub, { color: inkMuted }]}
                  numberOfLines={1}
                >
                  @{other.handle}
                </Text>
              ) : null}
            </View>
          </Pressable>
          {other && !isRequest ? (
            <CallButtons peer={other} chatId={chatId} color={ink} />
          ) : null}
          {/* A group call rings every member who may be rung (0145). */}
          {isGroup && !isRequest && (info.data?.memberCount ?? 0) >= 2 ? (
            <GroupCallButtons
              chatId={chatId}
              title={title}
              photo={photo}
              color={ink}
            />
          ) : null}
          {/* WhatsApp's menu: mute notifications and the chat theme (0149). */}
          {(other || isGroup) && !isRequest ? (
            <Pressable
              onPress={openChatMenu}
              hitSlop={8}
              style={styles.headerBtn}
              accessibilityRole="button"
              accessibilityLabel={t("chat.mute.menu")}
            >
              <Ionicons name="ellipsis-vertical" size={22} color={ink} />
            </Pressable>
          ) : null}
        </View>

        <KeyboardAvoidingView style={styles.flex} behavior="padding">
          {/* Any touch on the thread closes the emoji panel (client note 29). */}
          <View
            style={styles.flex}
            onTouchStart={emojiOpen ? closeEmoji : undefined}
          >
            {chatTheme ? null : <ChatBackground />}
            {messages.isLoading ? (
              <View style={styles.center}>
                <ActivityIndicator
                  color={colors.primary}
                  accessibilityLabel={t("chat.loading")}
                />
              </View>
            ) : messages.isError && !list.length ? (
              <View style={styles.center}>
                <Text
                  style={[styles.centerText, { color: colors.text }]}
                  accessibilityRole="alert"
                >
                  {t("chat.loadMessagesFailed")}
                </Text>
                <Button
                  title={t("chat.retry")}
                  variant="secondary"
                  onPress={() => void messages.refetch()}
                  style={styles.retry}
                />
              </View>
            ) : (
              <>
                <View style={styles.listWrap} {...swipe.touch}>
                  <FlatList
                    ref={listRef}
                    data={rows}
                    inverted
                    keyExtractor={keyOf}
                    renderItem={renderItem}
                    keyboardShouldPersistTaps="handled"
                    keyboardDismissMode={
                      Platform.OS === "ios" ? "interactive" : "on-drag"
                    }
                    onScrollBeginDrag={closeEmoji}
                    onScroll={swipe.onScroll}
                    scrollEventThrottle={32}
                    contentContainerStyle={styles.listContent}
                    initialNumToRender={20}
                    maxToRenderPerBatch={20}
                    windowSize={11}
                    onScrollToIndexFailed={(e) => {
                      listRef.current?.scrollToOffset({
                        offset: e.averageItemLength * e.index,
                        animated: true,
                      });
                      setTimeout(
                        () =>
                          listRef.current?.scrollToIndex({
                            index: e.index,
                            animated: true,
                            viewPosition: 0.5,
                          }),
                        250,
                      );
                    }}
                  />
                  {swipe.indicator}
                </View>
                {!rows.length ? (
                  <View style={styles.intro} pointerEvents="none">
                    <Avatar uri={photo} name={title} size={76} />
                    <Text style={[styles.introName, { color: ink }]}>
                      {title}
                    </Text>
                    <Text style={[styles.introSub, { color: inkMuted }]}>
                      {isGroup ? t("chat.noMessagesYet") : t("chat.sayHello")}
                    </Text>
                  </View>
                ) : null}
              </>
            )}
            <WalkieBanner walkie={walkie} />
            {toast ? (
              <View
                style={[styles.toast, { backgroundColor: colors.bg3 }]}
                pointerEvents="none"
              >
                <Text style={[styles.toastText, { color: colors.text }]}>
                  {toast}
                </Text>
              </View>
            ) : null}
          </View>

          {isRequest ? (
            <View
              style={[
                styles.requestBar,
                { borderTopColor: colors.border, backgroundColor: colors.bg },
              ]}
            >
              <Text style={[styles.requestNote, { color: colors.muted }]}>
                {t("chat.requestPrompt")}
              </Text>
              <View style={styles.requestActions}>
                <Button
                  title={t("chat.decline")}
                  variant="secondary"
                  onPress={confirmDecline}
                  loading={decline.isPending}
                  disabled={accept.isPending}
                  style={styles.flex}
                />
                <Button
                  title={t("chat.accept")}
                  onPress={() => accept.mutate()}
                  loading={accept.isPending}
                  disabled={decline.isPending}
                  style={styles.flex}
                />
              </View>
            </View>
          ) : (
            <Composer
              replyTo={replyTo}
              replyName={replyName}
              onCancelReply={cancelReply}
              emojiOpen={emojiOpen}
              setEmojiOpen={setEmojiOpen}
              onSendText={sendText}
              onAttach={openAttach}
              onSendVoice={sendVoice}
              onSendGif={onSendGif}
              walkie={walkie}
            />
          )}
        </KeyboardAvoidingView>

        <MessageMenu
          message={menuFor}
          mine={!!menuFor && menuFor.from_user_id === me}
          onClose={() => setMenuFor(null)}
          onReact={onReact}
          onReply={isRequest ? undefined : setReplyTo}
          onCopy={onCopy}
          onDelete={onDelete}
          onInfo={setInfoFor}
        />
        <MessageInfoSheet
          message={infoFor}
          receipts={receiptList ?? []}
          members={info.data?.others ?? []}
          onClose={() => setInfoFor(null)}
        />
        <ImageViewer uri={viewing} onClose={() => setViewing(null)} />
        {disappearing ? (
          <DisappearingSheet
            chatId={chatId}
            visible={disappearOpen}
            current={disappearing}
            canChange={canChangeDisappear}
            onClose={() => setDisappearOpen(false)}
          />
        ) : null}
        <AttachSheet
          open={attachOpen}
          onClose={() => setAttachOpen(false)}
          onPick={(k) => void onAttach(k)}
          hidden={hiddenAttach}
        />
        <PollComposer
          open={pollOpen}
          onClose={() => setPollOpen(false)}
          onSend={sendPoll}
        />
        <PlacePicker
          precise
          open={placeOpen}
          onClose={() => setPlaceOpen(false)}
          onPick={(p) => void sendLocation(p)}
        />
      </SafeAreaView>
    </ChatThemeContext.Provider>
  );
}

const keyOf = (r: Row) => r.key;

function goBack() {
  if (router.canGoBack()) router.back();
  else router.replace("/inbox" as Href);
}

const styles = StyleSheet.create({
  listWrap: { flex: 1 },
  root: { flex: 1 },
  flex: { flex: 1 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 6,
    height: 58,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerBtn: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  headerOnTheme: { borderBottomWidth: 0, backgroundColor: "transparent" },
  identity: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 44,
  },
  identityText: { flex: 1, minWidth: 0 },
  headerName: {
    fontSize: 16,
    fontWeight: "700",
    textAlign: "left",
    flexShrink: 1,
  },
  nameLine: { flexDirection: "row", alignItems: "center", gap: 4 },
  headerSub: { fontSize: 12.5, textAlign: "left" },
  listContent: { paddingVertical: 10 },
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
    gap: 12,
  },
  centerText: { fontSize: 15, textAlign: "center" },
  retry: { paddingHorizontal: 24 },
  intro: {
    position: "absolute",
    top: 0,
    bottom: 0,
    start: 0,
    end: 0,
    alignItems: "center",
    justifyContent: "center",
    padding: 32,
    gap: 8,
  },
  introName: { fontSize: 18, fontWeight: "800", marginTop: 6 },
  introSub: { fontSize: 14, textAlign: "center" },
  toast: {
    position: "absolute",
    bottom: 14,
    alignSelf: "center",
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderRadius: 18,
  },
  toastText: { fontSize: 14, fontWeight: "600" },
  requestBar: {
    padding: 14,
    gap: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  requestNote: { fontSize: 14, textAlign: "center" },
  requestActions: { flexDirection: "row", gap: 10 },
});
