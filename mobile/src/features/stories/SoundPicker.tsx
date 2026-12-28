import { Ionicons } from '@expo/vector-icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import { Image } from 'expo-image';
import { type ComponentProps, memo, useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, FlatList, I18nManager, Modal, Pressable, StyleSheet, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ApiError } from '@/api/client';
import {
  addMySound,
  type ClipSound,
  fetchClipSounds,
  fetchMySounds,
  fetchSounds,
  removeMySound,
  soundFromHighlight,
  soundKeys,
  type Sound,
} from '@/api/sounds';
import { showAlert } from '@/components/Dialog';
import { showToast } from '@/components/Toast';
import { AppText } from '@/components/ui';
import { pauseIfPlaying, voiceSessionActive } from '@/lib/audioSession';
import { reportError } from '@/lib/errorReport';
import { useTheme } from '@/providers/ThemeProvider';

import { showClipSoundError, soundTitle } from './clipSound';
import { type OwnAudio, pickAudioFile, pickVideoSound } from './pickOwnAudio';

export const formatClock = (sec: number) => {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

type Tab = 'clips' | 'sounds' | 'mine';
// One list for both kinds of row: a clip (its sound is made on first use)
// or a sound from the library.
type Row = { key: string; clip?: ClipSound; sound?: Sound; title: string; author: string; cover: string | null; seconds: number | null; audio: string };

// Client notes 22 / item 6: a sound for a story. "From clips" lists the
// sounds of people's clips (live highlights and voice clips), most played
// first, as Snapchat / TikTok let you use a sound you heard; "Sounds" is the
// library, shown only when it has any; "My audio" is audio from the person's
// own phone (client, 28 Dec 2026). Each row can be previewed first.
export function SoundPicker({
  visible,
  onClose,
  onPick,
}: {
  visible: boolean;
  onClose: () => void;
  onPick: (s: Sound) => void;
}) {
  const { t } = useTranslation();
  const { colors, isDark } = useTheme();
  const tint = isDark ? colors.primary2 : colors.primary;
  const insets = useSafeAreaInsets();
  const [q, setQ] = useState('');
  const [tab, setTab] = useState<Tab>('clips');
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [pickingId, setPickingId] = useState<string | null>(null);
  const sounds = useQuery({ queryKey: soundKeys.list(), queryFn: fetchSounds, enabled: visible });
  const clips = useQuery({ queryKey: soundKeys.clips(), queryFn: () => fetchClipSounds(), enabled: visible, staleTime: 60_000 });

  const mine = useQuery({ queryKey: soundKeys.mine(), queryFn: fetchMySounds, enabled: visible && tab === 'mine' });
  const queryClient = useQueryClient();
  // null = not adding; 0 to 100 while the file goes up.
  const [adding, setAdding] = useState<number | null>(null);

  const player = useAudioPlayer(null);
  const status = useAudioPlayerStatus(player);
  const close = useCallback(() => {
    pauseIfPlaying(player);
    setPreviewId(null);
    onClose();
  }, [player, onClose]);

  const toggle = useCallback(
    (r: Row) => {
      if (previewId === r.key) {
        pauseIfPlaying(player);
        setPreviewId(null);
        return;
      }
      if (!r.audio) return;
      // No preview during a call, live stage or walkie-talkie (lib/audioSession).
      if (voiceSessionActive()) {
        showToast(t('call.audioBusy'), 'mic-off-outline');
        return;
      }
      player.replace({ uri: r.audio });
      player.play();
      setPreviewId(r.key);
    },
    [player, previewId, t],
  );

  const songRows = useMemo<Row[]>(
    () =>
      (sounds.data ?? [])
        .filter((s) => !!s.audio_url)
        .map((s) => ({
          key: s.id,
          sound: s,
          title: soundTitle(s, t),
          author: s.author_name ?? '',
          cover: s.cover_url,
          seconds: s.duration ?? null,
          audio: s.audio_url!,
        })),
    [sounds.data, t],
  );
  const clipRows = useMemo<Row[]>(
    () =>
      (clips.data ?? []).map((c) => {
        const host = c.host?.name || c.host?.handle || '';
        return {
          key: `clip:${c.id}`,
          clip: c,
          title: c.title?.trim() || t('stories.originalSound'),
          author: host,
          cover: c.cover_url || c.host?.avatar_url || null,
          seconds: c.duration_ms ? c.duration_ms / 1000 : null,
          audio: c.audio_url,
        };
      }),
    [clips.data, t],
  );
  const mineRows = useMemo<Row[]>(
    () =>
      (mine.data ?? [])
        .filter((s) => !!s.audio_url)
        .map((s) => ({ key: s.id, sound: s, title: soundTitle(s, t), author: '', cover: s.cover_url, seconds: s.duration ?? null, audio: s.audio_url! })),
    [mine.data, t],
  );
  // The library's tab shows only when it has sounds (no tab that leads to an
  // empty page).
  const hasSongs = songRows.length > 0;
  const tabs: Tab[] = hasSongs ? ['clips', 'sounds', 'mine'] : ['clips', 'mine'];
  const shown: Tab = tabs.includes(tab) ? tab : 'clips';
  const loading = shown === 'clips' ? clips.isLoading : shown === 'mine' ? mine.isLoading : sounds.isLoading;

  const list = useMemo(() => {
    const all = shown === 'clips' ? clipRows : shown === 'mine' ? mineRows : songRows;
    const needle = q.trim().toLowerCase();
    if (!needle) return all;
    return all.filter((r) => `${r.title} ${r.author}`.toLowerCase().includes(needle));
  }, [shown, clipRows, songRows, mineRows, q]);

  const choose = useCallback(
    async (r: Row) => {
      if (pickingId) return;
      pauseIfPlaying(player);
      setPreviewId(null);
      if (r.sound) {
        onPick(r.sound);
        return;
      }
      if (!r.clip) return;
      setPickingId(r.key);
      try {
        onPick(await soundFromHighlight(r.clip.id));
      } catch (e) {
        showClipSoundError(e, t);
      } finally {
        setPickingId(null);
      }
    },
    [player, onPick, pickingId, t],
  );

  // From the phone: pick, upload, and it is the story's sound straight away
  // (it also stays in "My audio" for the next one).
  const addOwn = async (pick: (onPicked: () => void) => Promise<OwnAudio | null>) => {
    if (adding !== null) return;
    pauseIfPlaying(player);
    setPreviewId(null);
    try {
      const own = await pick(() => setAdding(0));
      if (!own) return;
      const sound = await addMySound(own.media, own.title, own.seconds, (sent, total) =>
        setAdding(total > 0 ? Math.min(99, Math.round((sent / total) * 100)) : 0),
      );
      void queryClient.invalidateQueries({ queryKey: soundKeys.mine() });
      showToast(t('myAudio.added'), 'musical-notes-outline');
      onPick(sound);
    } catch (e) {
      const code = e instanceof ApiError ? e.code : '';
      if (code === 'bad_type') showAlert(t('myAudio.badType'));
      else if (code === 'no_sound') showAlert(t('myAudio.noSound'));
      else if (code === 'too_long' || code === 'bad_duration') showAlert(t('myAudio.tooLong'));
      else if (code === 'sound_limit') showAlert(t('myAudio.limit'));
      else if (code === 'file_too_large') showAlert(t('myAudio.tooBig', { mb: Number((e as ApiError).message) || 15 }));
      else {
        reportError('handled', e, false, 'story-own-audio');
        showAlert(t('myAudio.failed'));
      }
    } finally {
      setAdding(null);
    }
  };

  const askRemove = useCallback(
    (r: Row) => {
      const id = r.sound?.id;
      if (!id) return;
      showAlert(t('myAudio.removeQ'), t('myAudio.removeBody'), [
        { text: t('liveAttach.cancel'), style: 'cancel' },
        {
          text: t('myAudio.remove'),
          style: 'destructive',
          onPress: () => {
            pauseIfPlaying(player);
            setPreviewId(null);
            removeMySound(id)
              .then(() => queryClient.invalidateQueries({ queryKey: soundKeys.mine() }))
              .catch(() => showAlert(t('myAudio.failed')));
          },
        },
      ]);
    },
    [player, queryClient, t],
  );

  const renderItem = useCallback(
    ({ item }: { item: Row }) => (
      <SoundRow
        row={item}
        playing={previewId === item.key}
        loading={previewId === item.key && !status.isLoaded}
        picking={pickingId === item.key}
        onPreview={toggle}
        onPick={(r) => void choose(r)}
        onRemove={shown === 'mine' ? askRemove : undefined}
      />
    ),
    [previewId, status.isLoaded, pickingId, toggle, choose, shown, askRemove],
  );

  const switchTab = (next: Tab) => {
    pauseIfPlaying(player);
    setPreviewId(null);
    setQ('');
    setTab(next);
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={close} presentationStyle="pageSheet">
      <View style={[styles.root, { backgroundColor: colors.bg, paddingTop: insets.top > 30 ? 12 : insets.top + 8 }]}>
        <View style={styles.head}>
          <AppText variant="label" style={{ flex: 1 }} accessibilityRole="header">
            {t('stories.chooseSong')}
          </AppText>
          <Pressable onPress={close} hitSlop={10} accessibilityRole="button" accessibilityLabel={t('stories.close')} style={styles.iconBtn}>
            <Ionicons name="close" size={24} color={colors.text} />
          </Pressable>
        </View>
        <View style={[styles.tabs, { backgroundColor: colors.bg2 }]} accessibilityRole="tablist">
            {tabs.map((k) => {
              const on = shown === k;
              return (
                <Pressable
                  key={k}
                  onPress={() => switchTab(k)}
                  style={[styles.tab, on && { backgroundColor: colors.bg }]}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: on }}
                >
                  <AppText style={{ fontWeight: '700', color: on ? tint : colors.muted }}>
                    {t(k === 'clips' ? 'stories.tabClips' : k === 'mine' ? 'myAudio.tab' : 'stories.tabSounds')}
                  </AppText>
                </Pressable>
              );
            })}
        </View>
        {shown === 'mine' ? (
          <View style={styles.own}>
            <AppText variant="small" muted>
              {t('myAudio.lead')}
            </AppText>
            {adding !== null ? (
              <View style={[styles.ownBusy, { backgroundColor: colors.bg2 }]} accessibilityLiveRegion="polite">
                <ActivityIndicator color={tint} />
                <AppText style={{ fontWeight: '700' }}>{t('myAudio.adding', { p: adding })}</AppText>
              </View>
            ) : (
              <View style={styles.ownRow}>
                <OwnButton icon="musical-notes-outline" title={t('myAudio.file')} sub={t('myAudio.fileSub')} onPress={() => void addOwn(pickAudioFile)} />
                <OwnButton icon="videocam-outline" title={t('myAudio.video')} sub={t('myAudio.videoSub')} onPress={() => void addOwn(pickVideoSound)} />
              </View>
            )}
            <AppText variant="small" muted>
              {t('myAudio.rights')}
            </AppText>
          </View>
        ) : null}
        {shown === 'mine' && mineRows.length < 8 ? null : (
        <View style={[styles.search, { backgroundColor: colors.bg2, borderColor: colors.border }]}>
          <Ionicons name="search" size={18} color={colors.muted} />
          <TextInput
            value={q}
            onChangeText={setQ}
            placeholder={t('stories.searchSongs')}
            placeholderTextColor={colors.muted}
            style={[styles.searchInput, { color: colors.text, textAlign: I18nManager.isRTL ? 'right' : 'left' }]}
            accessibilityLabel={t('stories.searchSongs')}
            returnKeyType="search"
          />
        </View>
        )}
        {shown === 'clips' && !q ? (
          <AppText variant="small" muted style={styles.lead}>
            {t('stories.clipsLead')}
          </AppText>
        ) : null}
        {loading ? (
          <ActivityIndicator style={{ marginTop: 40 }} color={colors.muted} />
        ) : !list.length ? (
          <AppText muted center style={{ marginTop: 40, paddingHorizontal: 24 }}>
            {q ? t('stories.noSongsMatch') : shown === 'clips' ? t('stories.noClipSounds') : shown === 'mine' ? t('myAudio.empty') : t('stories.noSongs')}
          </AppText>
        ) : (
          <FlatList
            data={list}
            keyExtractor={(r) => r.key}
            renderItem={renderItem}
            extraData={pickingId}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ paddingBottom: insets.bottom + 16 }}
            initialNumToRender={12}
          />
        )}
      </View>
    </Modal>
  );
}

function OwnButton({ icon, title, sub, onPress }: { icon: ComponentProps<typeof Ionicons>['name']; title: string; sub: string; onPress: () => void }) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.ownBtn, { backgroundColor: colors.bg2, borderColor: colors.border }, pressed && { opacity: 0.7 }]}
      accessibilityRole="button"
      accessibilityLabel={`${title}, ${sub}`}
    >
      <Ionicons name={icon} size={24} color={colors.text} />
      <AppText style={{ fontWeight: '700', textAlign: 'center' }}>{title}</AppText>
      <AppText variant="small" muted style={{ textAlign: 'center' }}>
        {sub}
      </AppText>
    </Pressable>
  );
}

const SoundRow = memo(function SoundRow({
  row,
  playing,
  loading,
  picking,
  onPreview,
  onPick,
  onRemove,
}: {
  row: Row;
  playing: boolean;
  loading: boolean;
  picking: boolean;
  onPreview: (r: Row) => void;
  onPick: (r: Row) => void;
  /** Only in "My audio". */
  onRemove?: (r: Row) => void;
}) {
  const { t } = useTranslation();
  const { colors, isDark } = useTheme();
  const tint = isDark ? colors.primary2 : colors.primary;
  const { title } = row;
  const meta = [row.author, row.seconds ? formatClock(row.seconds) : null].filter(Boolean).join(' · ');
  return (
    <View style={[styles.row, { borderBottomColor: colors.border }]}>
      <Pressable
        onPress={() => onPreview(row)}
        style={[styles.cover, { backgroundColor: colors.bg3 }]}
        accessibilityRole="button"
        accessibilityLabel={playing ? t('stories.stopPreview') : t('stories.previewSong', { title })}
      >
        {row.cover ? (
          <Image source={{ uri: row.cover }} style={StyleSheet.absoluteFill} contentFit="cover" />
        ) : null}
        <View style={styles.coverIcon}>
          {loading ? (
            <ActivityIndicator color="#fff" size="small" />
          ) : (
            <Ionicons name={playing ? 'pause' : 'play'} size={18} color="#fff" />
          )}
        </View>
      </Pressable>
      <Pressable
        onPress={() => onPick(row)}
        disabled={picking}
        style={styles.rowText}
        accessibilityRole="button"
        accessibilityLabel={t('stories.useSongA11y', { title: meta ? `${title}, ${meta}` : title })}
        accessibilityState={{ busy: picking }}
      >
        <View style={styles.titleLine}>
          {row.clip ? <Ionicons name="mic" size={13} color={colors.muted} /> : null}
          <AppText numberOfLines={1} style={{ fontWeight: '700', flexShrink: 1 }}>
            {title}
          </AppText>
        </View>
        {meta ? (
          <AppText variant="small" muted numberOfLines={1}>
            {meta}
          </AppText>
        ) : null}
      </Pressable>
      <Pressable
        onPress={() => onPick(row)}
        disabled={picking}
        hitSlop={8}
        style={[styles.useBtn, { borderColor: tint }]}
        accessibilityElementsHidden
        importantForAccessibility="no"
      >
        {picking ? (
          <ActivityIndicator color={tint} size="small" />
        ) : (
          <AppText style={{ color: tint, fontWeight: '700' }}>{t('stories.use')}</AppText>
        )}
      </Pressable>
      {onRemove ? (
        <Pressable onPress={() => onRemove(row)} hitSlop={10} accessibilityRole="button" accessibilityLabel={`${t('myAudio.remove')}, ${title}`}>
          <Ionicons name="trash-outline" size={20} color={colors.muted} />
        </Pressable>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  root: { flex: 1 },
  head: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16 },
  iconBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 16,
    marginVertical: 8,
    paddingHorizontal: 12,
    height: 44,
    borderRadius: 12,
    borderWidth: 1,
  },
  searchInput: { flex: 1, fontSize: 15, height: '100%' },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  cover: { width: 52, height: 52, borderRadius: 10, overflow: 'hidden' },
  coverIcon: { position: 'absolute', top: 0, bottom: 0, start: 0, end: 0, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.3)' },
  rowText: { flex: 1, minWidth: 0, minHeight: 44, justifyContent: 'center' },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  useBtn: { minWidth: 64, height: 34, paddingHorizontal: 12, borderRadius: 17, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  tabs: { flexDirection: 'row', marginHorizontal: 16, marginTop: 4, padding: 3, borderRadius: 12 },
  tab: { flex: 1, minHeight: 38, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  own: { marginHorizontal: 16, marginTop: 12, marginBottom: 4, gap: 10 },
  ownRow: { flexDirection: 'row', gap: 10 },
  ownBtn: { flex: 1, minHeight: 96, padding: 12, gap: 3, borderRadius: 14, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  ownBusy: { minHeight: 96, borderRadius: 14, flexDirection: 'row', gap: 10, alignItems: 'center', justifyContent: 'center' },
  lead: { marginHorizontal: 16, marginBottom: 4 },
});
