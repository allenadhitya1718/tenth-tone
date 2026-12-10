import { Ionicons } from '@expo/vector-icons';
import type { TFunction } from 'i18next';
import { memo, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Linking, Pressable, StyleSheet, Switch, Text, View } from 'react-native';

import { useTheme } from '@/providers/ThemeProvider';

import type { WalkieControls } from './useWalkie';
import type { WalkieBackground } from './useWalkieBackground';

// How long the full explanation stays up after walkie is turned on.
const EXPLAIN_MS = 5000;

// The strip above the composer while walkie is on: what state the channel is
// in, who else is listening or talking, the way out, and (0179) the switch
// that keeps this chat's walkie-talkie heard when FLYP is closed. The long
// explanation shows when walkie comes on, then folds away by itself into one
// short line (client request); tapping the strip opens it again.
export const WalkieBar = memo(function WalkieBar({ walkie }: { walkie: WalkieControls }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const { status, error, talking, speakers, listeners } = walkie;
  const [expanded, setExpanded] = useState(true);

  useEffect(() => {
    if (!expanded) return;
    const id = setTimeout(() => setExpanded(false), EXPLAIN_MS);
    return () => clearTimeout(id);
  }, [expanded]);

  let line: string;
  if (error) line = t(`walkie.errors.${error}`);
  else if (status === 'connecting') line = t('walkie.connecting');
  else if (status === 'reconnecting') line = t('walkie.reconnecting');
  else if (talking) line = t('walkie.youAreLive');
  else if (speakers.length) line = speakers.length === 1 ? t('walkie.waitTurn', { name: speakers[0]?.name || t('walkie.someone') }) : talkingLine(speakers, t);
  else if (!expanded) line = t('walkie.onTapForOptions');
  else line = listeners ? t('walkie.listening', { count: listeners }) : t('walkie.nobodyListening');

  const busy = !error && (status === 'connecting' || status === 'reconnecting');
  const dot = error ? colors.danger : talking ? colors.danger : status === 'connected' ? colors.success : colors.warn;

  return (
    <View style={[styles.wrap, { borderTopColor: colors.border, backgroundColor: colors.bg2 }]}>
      <View style={styles.bar}>
        {busy ? (
          <ActivityIndicator size="small" color={colors.muted} />
        ) : (
          <View style={[styles.dot, { backgroundColor: dot }]} />
        )}
        <Pressable
          style={styles.body}
          onPress={() => setExpanded((v) => !v)}
          accessibilityRole="button"
          accessibilityState={{ expanded }}
        >
          <Text style={[styles.title, { color: colors.text }]} numberOfLines={1}>
            {t('walkie.title')}
          </Text>
          <Text
            style={[styles.line, { color: error ? colors.danger : colors.muted }]}
            numberOfLines={expanded ? 2 : 1}
            accessibilityLiveRegion="polite"
            accessibilityRole={error ? 'alert' : 'text'}
          >
            {line}
          </Text>
        </Pressable>
        {error === 'mic_denied' ? (
          <Pressable
            onPress={() => void Linking.openSettings()}
            hitSlop={6}
            style={styles.action}
            accessibilityRole="button"
            accessibilityLabel={t('walkie.openSettings')}
          >
            <Text style={[styles.actionText, { color: colors.primary2 }]}>{t('walkie.openSettings')}</Text>
          </Pressable>
        ) : error && error !== 'forbidden' && error !== 'not_installed' ? (
          <Pressable
            onPress={walkie.retry}
            hitSlop={6}
            style={styles.action}
            accessibilityRole="button"
            accessibilityLabel={t('walkie.retry')}
          >
            <Text style={[styles.actionText, { color: colors.primary2 }]}>{t('walkie.retry')}</Text>
          </Pressable>
        ) : null}
        <Pressable
          onPress={() => walkie.setOn(false)}
          hitSlop={8}
          style={styles.close}
          accessibilityRole="button"
          accessibilityLabel={t('walkie.turnOff')}
        >
          <Ionicons name="close" size={22} color={colors.muted} />
        </Pressable>
      </View>
      {walkie.background.available && (expanded || walkie.background.failed || walkie.background.hint === 'notifications') ? (
        <BackgroundRow bg={walkie.background} />
      ) : null}
    </View>
  );
});

// "Listen in the background": the switch, what it does in one line, and on
// Android what could stop it from working.
const BackgroundRow = memo(function BackgroundRow({ bg }: { bg: WalkieBackground }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const note = bg.failed
    ? t('walkie.background.failed')
    : bg.hint === 'notifications'
      ? t('walkie.background.notifications')
      : bg.hint === 'battery'
        ? t('walkie.background.battery')
        : null;
  const warn = bg.failed || bg.hint === 'notifications';
  return (
    <View style={styles.bgRow}>
      <View style={styles.body}>
        <Text style={[styles.bgTitle, { color: colors.text }]} numberOfLines={1}>
          {t('walkie.background.title')}
        </Text>
        <Text style={[styles.line, { color: colors.muted }]} numberOfLines={2}>
          {t('walkie.background.explain')}
        </Text>
        {note ? (
          <Text style={[styles.line, { color: warn ? colors.danger : colors.muted }]} accessibilityLiveRegion="polite">
            {note}
          </Text>
        ) : null}
        {note && bg.hint && !bg.failed ? (
          <Pressable
            onPress={bg.openSettings}
            hitSlop={8}
            style={styles.linkHit}
            accessibilityRole="button"
            accessibilityLabel={t('walkie.openSettings')}
          >
            <Text style={[styles.link, { color: colors.primary2 }]}>{t('walkie.openSettings')}</Text>
          </Pressable>
        ) : null}
      </View>
      <Switch
        value={bg.on}
        onValueChange={bg.setOn}
        disabled={bg.busy}
        trackColor={{ true: colors.success, false: colors.border }}
        accessibilityLabel={t('walkie.background.title')}
        accessibilityHint={t('walkie.background.explain')}
      />
    </View>
  );
});

export function talkingLine(speakers: { name: string | null }[], t: TFunction) {
  const first = speakers[0]?.name || t('walkie.someone');
  return speakers.length > 1
    ? t('walkie.manyTalking', { name: first, count: speakers.length - 1 })
    : t('walkie.isTalking', { name: first });
}

const styles = StyleSheet.create({
  wrap: { borderTopWidth: StyleSheet.hairlineWidth },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingStart: 14,
    paddingEnd: 4,
    paddingVertical: 6,
  },
  // Lines up under the title, past the status dot.
  bgRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingStart: 34,
    paddingEnd: 14,
    paddingBottom: 8,
  },
  bgTitle: { fontSize: 13, fontWeight: '600', textAlign: 'left' },
  linkHit: { alignSelf: 'flex-start', paddingVertical: 4 },
  link: { fontSize: 13, fontWeight: '700', textAlign: 'left' },
  dot: { width: 10, height: 10, borderRadius: 5 },
  body: { flex: 1, minWidth: 0 },
  title: { fontSize: 13, fontWeight: '700', textAlign: 'left' },
  line: { fontSize: 13, textAlign: 'left' },
  action: { minHeight: 44, paddingHorizontal: 8, justifyContent: 'center' },
  actionText: { fontSize: 14, fontWeight: '700' },
  close: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
});
