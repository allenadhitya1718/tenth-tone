import { Ionicons } from '@expo/vector-icons';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Image } from 'expo-image';
import * as VideoThumbnails from 'expo-video-thumbnails';
import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ActivityIndicator,
  FlatList,
  Linking,
  type ListRenderItem,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';

import {
  chatKeys,
  type ChatMediaItem,
  type ChatMediaKind,
  fetchChatMedia,
  findLinks,
  isExpired,
} from '@/api/chat';
import { parseGifUrl } from '@/api/gifs';
import { parseFileMeta } from '@/api/polls';
import { showAlert } from '@/components/Dialog';
import { showToast } from '@/components/Toast';
import { Button, Screen, TopBar } from '@/components/ui';
import { useTheme } from '@/providers/ThemeProvider';

import { fileExtension, formatBytes, openDocument } from './attachPickers';
import { ImageViewer } from './ImageViewer';
import { VideoViewer } from './VideoViewer';

const TABS: ChatMediaKind[] = ['media', 'links', 'docs'];
const TAB_LABEL: Record<ChatMediaKind, string> = { media: 'chatMedia.tabMedia', links: 'chatMedia.tabLinks', docs: 'chatMedia.tabDocs' };
const EMPTY: Record<ChatMediaKind, { icon: keyof typeof Ionicons.glyphMap; title: string; body: string }> = {
  media: { icon: 'images-outline', title: 'chatMedia.emptyMedia', body: 'chatMedia.emptyMediaBody' },
  links: { icon: 'link-outline', title: 'chatMedia.emptyLinks', body: 'chatMedia.emptyLinksBody' },
  docs: { icon: 'document-text-outline', title: 'chatMedia.emptyDocs', body: 'chatMedia.emptyDocsBody' },
};

// WhatsApp's "Media, links and docs" for one chat (group or direct): three
// tabs, newest first, loaded a page at a time as you scroll. A photo or GIF
// opens the photo viewer, a video plays full screen, a link opens in the
// browser (a choice when the message has several), a document opens the
// way the chat's document bubble does.
export function MediaLinksDocs({ chatId, initialTab = 'media' }: { chatId: string; initialTab?: ChatMediaKind }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const [tab, setTab] = useState<ChatMediaKind>(initialTab);

  return (
    <Screen scroll={false} contentStyle={styles.screen} header={<TopBar title={t('chatMedia.title')} />}>
      <View style={[styles.tabs, { borderBottomColor: colors.border }]} accessibilityRole="tablist">
        {TABS.map((k) => {
          const on = k === tab;
          return (
            <Pressable
              key={k}
              onPress={() => setTab(k)}
              style={[styles.tab, on && { borderBottomColor: colors.primary }]}
              accessibilityRole="tab"
              accessibilityState={{ selected: on }}
              accessibilityLabel={t(TAB_LABEL[k])}
            >
              <Text style={[styles.tabText, { color: on ? colors.primary : colors.muted }]}>{t(TAB_LABEL[k])}</Text>
            </Pressable>
          );
        })}
      </View>
      {/* One list per tab, kept mounted so switching back keeps its place. */}
      {TABS.map((k) => (
        <View key={k} style={[styles.flex, k !== tab && styles.hidden]}>
          <TabList chatId={chatId} kind={k} active={k === tab} />
        </View>
      ))}
    </Screen>
  );
}

function TabList({ chatId, kind, active }: { chatId: string; kind: ChatMediaKind; active: boolean }) {
  const { t, i18n } = useTranslation();
  const { colors } = useTheme();
  const { width } = useWindowDimensions();
  const [photo, setPhoto] = useState<string | null>(null);
  const [video, setVideo] = useState<string | null>(null);

  const q = useInfiniteQuery({
    queryKey: chatKeys.media(chatId, kind),
    queryFn: ({ pageParam }) => fetchChatMedia(chatId, kind, pageParam),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => (last.more ? pages.length : undefined),
    enabled: active,
  });
  const items = useMemo(() => (q.data?.pages.flatMap((p) => p.items) ?? []).filter((m) => !isExpired(m)), [q.data]);

  const dateOf = useCallback(
    (iso: string) => {
      const d = new Date(iso);
      return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(i18n.language, { day: 'numeric', month: 'short', year: 'numeric' });
    },
    [i18n.language],
  );

  const tile = Math.floor(width / 3);
  const renderMedia = useCallback<ListRenderItem<ChatMediaItem>>(
    ({ item }) => (
      <MediaTile
        item={item}
        size={tile}
        label={t(item.type === 'video' ? 'chatMedia.videoA11y' : item.type === 'gif' ? 'chatMedia.gifA11y' : 'chatMedia.photoA11y', {
          date: dateOf(item.created_at),
        })}
        onOpen={(m) => {
          if (!m.attachment_url) return;
          if (m.type === 'video') setVideo(m.attachment_url);
          else setPhoto(m.type === 'gif' ? parseGifUrl(m.attachment_url)?.uri ?? m.attachment_url : m.attachment_url);
        }}
      />
    ),
    [tile, t, dateOf],
  );
  const renderLink = useCallback<ListRenderItem<ChatMediaItem>>(({ item }) => <LinkRow item={item} date={dateOf(item.created_at)} />, [dateOf]);
  const renderDoc = useCallback<ListRenderItem<ChatMediaItem>>(({ item }) => <DocRow item={item} date={dateOf(item.created_at)} />, [dateOf]);

  if (q.isLoading) {
    return <ActivityIndicator style={styles.loading} color={colors.primary} accessibilityLabel={t('chat.loading')} />;
  }
  if (q.isError && !items.length) {
    return (
      <View style={styles.center}>
        <Text style={[styles.centerText, { color: colors.text }]} accessibilityRole="alert">
          {t('chatMedia.loadFailed')}
        </Text>
        <Button title={t('chatMedia.retry')} variant="secondary" onPress={() => void q.refetch()} style={styles.retry} />
      </View>
    );
  }
  if (!items.length) {
    const e = EMPTY[kind];
    return (
      <View style={styles.center}>
        <View style={[styles.emptyIcon, { backgroundColor: colors.bg2 }]}>
          <Ionicons name={e.icon} size={34} color={colors.muted} />
        </View>
        <Text style={[styles.emptyTitle, { color: colors.text }]}>{t(e.title)}</Text>
        <Text style={[styles.centerText, { color: colors.muted }]}>{t(e.body)}</Text>
      </View>
    );
  }

  const footer = q.isFetchingNextPage ? <ActivityIndicator style={styles.more} color={colors.primary} /> : undefined;
  const common = {
    data: items,
    keyExtractor: keyOf,
    onEndReached: () => {
      if (q.hasNextPage && !q.isFetchingNextPage) void q.fetchNextPage();
    },
    onEndReachedThreshold: 0.6,
    ListFooterComponent: footer,
    refreshing: q.isRefetching && !q.isFetchingNextPage,
    onRefresh: () => void q.refetch(),
  };

  return (
    <>
      {kind === 'media' ? (
        <FlatList key="grid" {...common} numColumns={3} renderItem={renderMedia} />
      ) : (
        <FlatList key={kind} {...common} renderItem={kind === 'links' ? renderLink : renderDoc} contentContainerStyle={styles.listPad} />
      )}
      <ImageViewer uri={photo} onClose={() => setPhoto(null)} />
      <VideoViewer uri={video} onClose={() => setVideo(null)} />
    </>
  );
}

const keyOf = (m: ChatMediaItem) => m.id;

// ---------- Media ----------

// A video's still frame, made once per file and kept for the session.
const thumbCache = new Map<string, string | null>();
const thumbKey = (url: string) => url.split('?')[0];

export function useVideoThumb(url: string | null | undefined): string | null {
  const key = url ? thumbKey(url) : '';
  const [uri, setUri] = useState<string | null>(key ? thumbCache.get(key) ?? null : null);
  useEffect(() => {
    if (!url || thumbCache.has(key)) return;
    let alive = true;
    VideoThumbnails.getThumbnailAsync(url, { time: 500, quality: 0.5 })
      .then((r) => {
        thumbCache.set(key, r.uri);
        if (alive) setUri(r.uri);
      })
      .catch(() => thumbCache.set(key, null));
    return () => {
      alive = false;
    };
  }, [url, key]);
  return uri;
}

export const MediaThumb = memo(function MediaThumb({ item, size, radius = 0 }: { item: ChatMediaItem; size: number; radius?: number }) {
  const { colors } = useTheme();
  const isVideo = item.type === 'video';
  const still = useVideoThumb(isVideo ? item.attachment_url : null);
  const src = isVideo ? still : item.type === 'gif' ? parseGifUrl(item.attachment_url)?.uri ?? item.attachment_url : item.attachment_url;
  return (
    <View style={{ width: size, height: size, borderRadius: radius, overflow: 'hidden', backgroundColor: isVideo ? '#1b1b1f' : colors.bg3 }}>
      {src ? <Image source={{ uri: src }} style={StyleSheet.absoluteFill} contentFit="cover" recyclingKey={item.id} transition={100} /> : null}
      {isVideo ? (
        <View style={styles.play} pointerEvents="none">
          <Ionicons name="play" size={Math.max(14, size / 5)} color="#fff" />
        </View>
      ) : item.type === 'gif' ? (
        <View style={styles.gifBadge} pointerEvents="none">
          <Text style={styles.gifText}>GIF</Text>
        </View>
      ) : null}
    </View>
  );
});

const MediaTile = memo(function MediaTile({
  item,
  size,
  label,
  onOpen,
}: {
  item: ChatMediaItem;
  size: number;
  label: string;
  onOpen: (m: ChatMediaItem) => void;
}) {
  return (
    <Pressable onPress={() => onOpen(item)} style={styles.tile} accessibilityRole="imagebutton" accessibilityLabel={label}>
      <MediaThumb item={item} size={size - 2} />
    </Pressable>
  );
});

// ---------- Links ----------

function hostOf(url: string): string {
  const m = url.match(/^https?:\/\/([^/?#]+)/i);
  return (m?.[1] ?? url).replace(/^www\./i, '');
}

async function openLink(url: string, fail: string) {
  try {
    await Linking.openURL(url);
  } catch {
    showToast(fail, 'alert-circle');
  }
}

const LinkRow = memo(function LinkRow({ item, date }: { item: ChatMediaItem; date: string }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const links = findLinks(item.text);
  const first = links[0];
  if (!first) return null;
  const open = () => {
    if (links.length === 1) {
      void openLink(first, t('chatMedia.openLinkFailed'));
      return;
    }
    // Several links in one message: say which.
    showAlert(t('chatMedia.tabLinks'), undefined, [
      ...links.slice(0, 6).map((u) => ({ text: hostOf(u) + u.replace(/^https?:\/\/[^/?#]+/i, '').slice(0, 30), onPress: () => void openLink(u, t('chatMedia.openLinkFailed')) })),
      { text: t('common.cancel'), style: 'cancel' as const },
    ]);
  };
  return (
    <Pressable
      onPress={open}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.bg2 }]}
      accessibilityRole="link"
      accessibilityLabel={[hostOf(first), item.text ?? '', date].filter(Boolean).join(', ')}
      accessibilityHint={t('chatMedia.linkHint')}
    >
      <View style={[styles.rowIcon, { backgroundColor: colors.primarySoft }]}>
        <Ionicons name="link" size={22} color={colors.primary} />
      </View>
      <View style={styles.rowBody}>
        <Text style={[styles.rowTitle, { color: colors.text }]} numberOfLines={1}>
          {hostOf(first)}
        </Text>
        <Text style={[styles.rowText, { color: colors.primary }]} numberOfLines={1}>
          {first}
        </Text>
        {(item.text ?? '').trim() !== first && (item.text ?? '').trim() !== first.replace(/^https:\/\//, '') ? (
          <Text style={[styles.rowSub, { color: colors.muted }]} numberOfLines={2}>
            {item.text}
          </Text>
        ) : null}
      </View>
      <Text style={[styles.rowDate, { color: colors.muted }]}>{date}</Text>
    </Pressable>
  );
});

// ---------- Docs ----------

const DOC_COLOR: Record<string, string> = {
  pdf: '#DC2626',
  doc: '#2563EB',
  docx: '#2563EB',
  xls: '#16A34A',
  xlsx: '#16A34A',
  ppt: '#EA580C',
  pptx: '#EA580C',
  zip: '#7C3AED',
  txt: '#6B7280',
};

const DocRow = memo(function DocRow({ item, date }: { item: ChatMediaItem; date: string }) {
  const { t, i18n } = useTranslation();
  const { colors } = useTheme();
  const [opening, setOpening] = useState(false);
  // A web-app 'file' without meta still opens, by the name in its text.
  const file = parseFileMeta(item.meta) ?? { name: item.text || t('chat.file'), size: 0, mime: '' };
  const ext = fileExtension(file.name);
  const detail = [ext.toUpperCase(), file.size > 1 ? formatBytes(file.size, i18n.language) : '', date].filter(Boolean).join(' · ');
  const open = async () => {
    if (!item.attachment_url || opening) return;
    setOpening(true);
    try {
      await openDocument(item.attachment_url, file, item.id);
    } catch {
      showToast(t('attach.docs.openFailed'), 'alert-circle');
    } finally {
      setOpening(false);
    }
  };
  return (
    <Pressable
      onPress={() => void open()}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.bg2 }]}
      accessibilityRole="button"
      accessibilityLabel={[file.name, detail].join(', ')}
      accessibilityHint={t('chatMedia.docHint')}
      accessibilityState={{ busy: opening }}
    >
      <View style={[styles.rowIcon, { backgroundColor: DOC_COLOR[ext] ?? '#6B7280' }]}>
        <Ionicons name="document" size={22} color="#fff" />
      </View>
      <View style={styles.rowBody}>
        <Text style={[styles.rowTitle, { color: colors.text }]} numberOfLines={2}>
          {file.name}
        </Text>
        <Text style={[styles.rowSub, { color: colors.muted }]} numberOfLines={1}>
          {detail}
        </Text>
      </View>
      {opening ? <ActivityIndicator color={colors.primary} /> : <Ionicons name="download-outline" size={20} color={colors.muted} />}
    </Pressable>
  );
});

const styles = StyleSheet.create({
  flex: { flex: 1 },
  hidden: { display: 'none' },
  screen: { paddingHorizontal: 0, paddingVertical: 0 },
  tabs: { flexDirection: 'row', borderBottomWidth: StyleSheet.hairlineWidth },
  tab: { flex: 1, alignItems: 'center', justifyContent: 'center', minHeight: 46, borderBottomWidth: 2, borderBottomColor: 'transparent' },
  tabText: { fontSize: 15, fontWeight: '700' },
  loading: { marginTop: 60 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 10 },
  centerText: { fontSize: 14.5, textAlign: 'center', lineHeight: 20 },
  emptyIcon: { width: 72, height: 72, borderRadius: 36, alignItems: 'center', justifyContent: 'center', marginBottom: 4 },
  emptyTitle: { fontSize: 17, fontWeight: '700', textAlign: 'center' },
  retry: { paddingHorizontal: 24 },
  more: { marginVertical: 16 },
  listPad: { paddingVertical: 6 },
  tile: { padding: 1 },
  play: { position: 'absolute', top: 0, bottom: 0, start: 0, end: 0, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.18)' },
  gifBadge: { position: 'absolute', bottom: 4, start: 4, paddingHorizontal: 5, paddingVertical: 1, borderRadius: 4, backgroundColor: 'rgba(0,0,0,0.55)' },
  gifText: { color: '#fff', fontSize: 10, fontWeight: '800' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 10, minHeight: 64 },
  rowIcon: { width: 44, height: 44, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  rowBody: { flex: 1, minWidth: 0, gap: 2 },
  rowTitle: { fontSize: 15, fontWeight: '600', textAlign: 'left', writingDirection: 'auto' },
  rowText: { fontSize: 13, textAlign: 'left' },
  rowSub: { fontSize: 13, textAlign: 'left', writingDirection: 'auto' },
  rowDate: { fontSize: 12, alignSelf: 'flex-start', marginTop: 2 },
});
