import { Ionicons } from '@expo/vector-icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as Haptics from 'expo-haptics';
import { memo, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { ApiError } from '@/api/client';
import { fetchPollVotes, type PollMeta, type PollVote, pollKeys, votePoll, votesByOption } from '@/api/polls';
import { showToast } from '@/components/Toast';
import { BottomSheet } from '@/features/safety/BottomSheet';
import { sendRefusalKey } from '@/lib/serverError';
import { useTheme } from '@/providers/ThemeProvider';

import { Avatar } from './Avatar';

type Tone = { fg: string; sub: string; track: string; accent: string };

// A poll in the thread, as on WhatsApp: the question, then one row per
// option with a round (one answer) or square (several) control. Tapping an
// option votes; tapping your choice again takes it back; in a one-answer
// poll tapping another option moves your vote. Once you have voted, each
// option shows its bar and count. "View votes" lists who chose what.
export const PollMessage = memo(function PollMessage({
  messageId,
  poll,
  pending,
  myId,
  isGroup,
  tone,
  a11yPrefix,
  onLongPress,
}: {
  messageId: string;
  poll: PollMeta;
  pending: boolean;
  myId: string | undefined;
  isGroup: boolean;
  tone: Tone;
  a11yPrefix: string;
  onLongPress: () => void;
}) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const [sheet, setSheet] = useState(false);
  // Inside a bubble that is at most 80% of the screen, minus its padding.
  const { width: screen } = useWindowDimensions();
  const width = Math.min(260, Math.round(screen * 0.8) - 26);
  const live = !pending && !messageId.startsWith('local-');
  const key = pollKeys.votes(messageId);

  const votes = useQuery({
    queryKey: key,
    queryFn: () => fetchPollVotes(messageId),
    enabled: live,
    // Realtime (subscribeToPollChanges) refreshes it when anyone votes.
    staleTime: 30_000,
  });

  const vote = useMutation({
    mutationFn: ({ option, on }: { option: number; on: boolean }) => votePoll(messageId, option, on),
    onMutate: async ({ option, on }) => {
      await qc.cancelQueries({ queryKey: key });
      const before = qc.getQueryData<PollVote[]>(key);
      if (myId) {
        qc.setQueryData<PollVote[]>(key, (list = []) => {
          let next = list.filter((v) => !(v.user_id === myId && v.option_idx === option));
          if (on) {
            if (!poll.multi) next = next.filter((v) => v.user_id !== myId);
            next = [...next, { option_idx: option, user_id: myId, created_at: new Date().toISOString(), voter: null }];
          }
          return next;
        });
      }
      return { before };
    },
    onError: (e, _v, ctx) => {
      qc.setQueryData(key, ctx?.before);
      if (e instanceof ApiError && e.code === 'poll_not_found') {
        showToast(t('attach.polls.gone'), 'alert-circle');
        return;
      }
      const why = sendRefusalKey(e);
      showToast(why ? t(why) : t('attach.polls.voteFailed'), 'alert-circle');
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: key }),
  });

  const list = useMemo(() => votes.data ?? [], [votes.data]);
  const perOption = useMemo(() => votesByOption(list, poll.options.length), [list, poll.options.length]);
  const voters = useMemo(() => new Set(list.map((v) => v.user_id)).size, [list]);
  const mine = useMemo(() => new Set(list.filter((v) => v.user_id === myId).map((v) => v.option_idx)), [list, myId]);
  const showResults = mine.size > 0;
  const top = Math.max(0, ...perOption.map((v) => v.length));
  const nf = (n: number) => n.toLocaleString(i18n.language);

  const tap = (option: number) => {
    if (!live) return;
    void Haptics.selectionAsync().catch(() => {});
    vote.mutate({ option, on: !mine.has(option) });
  };

  return (
    <View style={[styles.wrap, { width }]}>
      <Text style={[styles.question, { color: tone.fg }]} accessibilityRole="header">
        {poll.question}
      </Text>
      <View style={styles.kindRow}>
        <Ionicons name="stats-chart" size={12} color={tone.sub} />
        <Text style={[styles.kind, { color: tone.sub }]}>
          {poll.multi ? t('attach.polls.selectMany') : t('attach.polls.selectOne')}
        </Text>
      </View>

      {poll.options.map((label, i) => {
        const count = perOption[i]?.length ?? 0;
        const chosen = mine.has(i);
        const pct = voters ? Math.round((count / voters) * 100) : 0;
        const icon = poll.multi
          ? chosen
            ? 'checkbox'
            : 'square-outline'
          : chosen
            ? 'checkmark-circle'
            : 'ellipse-outline';
        return (
          <Pressable
            key={i}
            onPress={() => tap(i)}
            onLongPress={onLongPress}
            delayLongPress={300}
            disabled={!live}
            style={({ pressed }) => [styles.option, pressed && styles.pressed]}
            accessibilityRole={poll.multi ? 'checkbox' : 'radio'}
            accessibilityState={{ checked: chosen, disabled: !live }}
            accessibilityLabel={
              showResults
                ? `${label}, ${t('attach.polls.votes', { count })}, ${pct}%`
                : label
            }
            accessibilityHint={chosen ? t('attach.polls.unvoteHint') : t('attach.polls.voteHint')}
          >
            <Ionicons name={icon} size={22} color={chosen ? tone.accent : tone.sub} />
            <View style={styles.optionBody}>
              <View style={styles.optionTop}>
                <Text style={[styles.optionText, { color: tone.fg }]}>{label}</Text>
                {showResults ? (
                  <Text style={[styles.count, { color: tone.sub }]}>{nf(count)}</Text>
                ) : null}
              </View>
              {showResults ? (
                <View style={[styles.track, { backgroundColor: tone.track }]}>
                  <View
                    style={[
                      styles.bar,
                      { width: `${pct}%`, backgroundColor: count && count === top ? tone.accent : tone.sub },
                    ]}
                  />
                </View>
              ) : null}
            </View>
          </Pressable>
        );
      })}

      <View style={styles.footer}>
        <Text style={[styles.total, { color: tone.sub }]} accessibilityLiveRegion="polite">
          {!live
            ? t('chat.sending')
            : voters
              ? t('attach.polls.voters', { count: voters })
              : t('attach.polls.noVotes')}
        </Text>
        {voters > 0 && (isGroup || showResults) ? (
          <Pressable
            onPress={() => setSheet(true)}
            hitSlop={8}
            style={styles.viewVotes}
            accessibilityRole="button"
            accessibilityLabel={`${t('attach.polls.viewVotes')}, ${a11yPrefix}`}
          >
            <Text style={[styles.viewVotesText, { color: tone.accent }]}>{t('attach.polls.viewVotes')}</Text>
          </Pressable>
        ) : null}
      </View>

      <PollVotesSheet open={sheet} onClose={() => setSheet(false)} poll={poll} perOption={perOption} myId={myId} />
    </View>
  );
});

// Who voted for what, option by option, most votes first.
function PollVotesSheet({
  open,
  onClose,
  poll,
  perOption,
  myId,
}: {
  open: boolean;
  onClose: () => void;
  poll: PollMeta;
  perOption: PollVote[][];
  myId: string | undefined;
}) {
  const { t, i18n } = useTranslation();
  const { colors } = useTheme();
  const order = poll.options
    .map((label, i) => ({ label, i, votes: perOption[i] ?? [] }))
    .sort((a, b) => b.votes.length - a.votes.length || a.i - b.i);
  return (
    <BottomSheet visible={open} onClose={onClose}>
      <Text style={[sheetStyles.title, { color: colors.text }]} accessibilityRole="header" numberOfLines={3}>
        {poll.question}
      </Text>
      <ScrollView contentContainerStyle={sheetStyles.body}>
        {order.map(({ label, i, votes }) => (
          <View key={i} style={[sheetStyles.section, { borderBottomColor: colors.border }]}>
            <View style={sheetStyles.sectionHead}>
              <Text style={[sheetStyles.option, { color: colors.text }]}>{label}</Text>
              <Text style={[sheetStyles.count, { color: colors.muted }]}>
                {t('attach.polls.votes', { count: votes.length })}
              </Text>
            </View>
            {votes.length ? (
              votes.map((v) => {
                const name = v.user_id === myId ? t('chat.you') : v.voter?.name || v.voter?.handle || t('groupInfo.sys.someone');
                return (
                  <View key={v.user_id} style={sheetStyles.voter} accessible accessibilityLabel={name}>
                    <Avatar uri={v.voter?.avatar_url ?? null} name={name} size={34} />
                    <Text style={[sheetStyles.voterName, { color: colors.text }]} numberOfLines={1}>
                      {name}
                    </Text>
                    <Text style={[sheetStyles.when, { color: colors.muted }]}>
                      {new Date(v.created_at).toLocaleTimeString(i18n.language, { hour: 'numeric', minute: '2-digit' })}
                    </Text>
                  </View>
                );
              })
            ) : (
              <Text style={[sheetStyles.none, { color: colors.muted }]}>{t('attach.polls.noVotesForOption')}</Text>
            )}
          </View>
        ))}
      </ScrollView>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 4, paddingTop: 2 },
  question: { fontSize: 16, fontWeight: '700', lineHeight: 22, textAlign: 'left', writingDirection: 'auto' },
  kindRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginBottom: 4 },
  kind: { fontSize: 12.5 },
  option: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44, paddingVertical: 4 },
  pressed: { opacity: 0.6 },
  optionBody: { flex: 1, gap: 5 },
  optionTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  optionText: { flex: 1, fontSize: 15, textAlign: 'left', writingDirection: 'auto' },
  count: { fontSize: 13, fontWeight: '600' },
  track: { height: 5, borderRadius: 3, overflow: 'hidden' },
  bar: { height: 5, borderRadius: 3 },
  footer: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 4 },
  total: { fontSize: 12.5, flexShrink: 1, textAlign: 'left' },
  viewVotes: { minHeight: 32, justifyContent: 'center' },
  viewVotesText: { fontSize: 14, fontWeight: '700' },
});

const sheetStyles = StyleSheet.create({
  title: { fontSize: 16, fontWeight: '700', textAlign: 'center', paddingHorizontal: 48, paddingVertical: 10 },
  body: { paddingHorizontal: 16, paddingBottom: 16 },
  section: { paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, gap: 6 },
  sectionHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  option: { flex: 1, fontSize: 15, fontWeight: '700', textAlign: 'left', writingDirection: 'auto' },
  count: { fontSize: 13 },
  voter: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44 },
  voterName: { flex: 1, fontSize: 15, textAlign: 'left' },
  when: { fontSize: 12 },
  none: { fontSize: 13, textAlign: 'left' },
});
