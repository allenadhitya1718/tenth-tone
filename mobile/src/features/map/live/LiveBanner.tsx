import { Ionicons } from '@expo/vector-icons';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { showAlert } from '@/components/Dialog';
import { AppText } from '@/components/ui';

import { LIVE_RED } from '../AvatarMarker';
import { locationErrorKey } from '../errors';
import { liveLeft } from './format';
import type { MyLive } from './useLiveLocation';

type Props = {
  live: MyLive;
  now: number;
  onStop: () => Promise<void>;
  style?: StyleProp<ViewStyle>;
};

// "● Live · 42 min left   Stop" on the map while I share live location.
// Stop is one tap with no question: it only ever makes me less visible.
export function LiveBanner({ live, now, onStop, style }: Props) {
  const { t, i18n } = useTranslation();
  const [stopping, setStopping] = useState(false);
  const left = liveLeft(live.until, now, t, i18n.language);

  const stop = async () => {
    if (stopping) return;
    setStopping(true);
    try {
      await onStop();
    } catch (e) {
      showAlert(t('map.errTitle'), t(locationErrorKey(e)));
    } finally {
      setStopping(false);
    }
  };

  return (
    <View style={[styles.bar, style]} accessibilityLiveRegion="polite">
      <View style={styles.dot} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <AppText variant="small" style={styles.text} numberOfLines={1} accessibilityLabel={t('map.live.bannerA11y', { left })}>
          {t('map.live.banner', { left })}
        </AppText>
        {live.mode === 'foreground' ? (
          <AppText variant="small" style={styles.sub} numberOfLines={2}>
            {t('map.live.whileOpenNote')}
          </AppText>
        ) : null}
      </View>
      <Pressable
        onPress={() => void stop()}
        disabled={stopping}
        hitSlop={6}
        style={({ pressed }) => [styles.stop, pressed && { opacity: 0.8 }]}
        accessibilityRole="button"
        accessibilityLabel={t('map.live.stopA11y')}
        accessibilityState={{ busy: stopping }}
      >
        {stopping ? <ActivityIndicator size="small" color={LIVE_RED} /> : <Ionicons name="stop" size={14} color={LIVE_RED} />}
        <AppText variant="small" style={styles.stopText}>
          {t('map.live.stop')}
        </AppText>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    position: 'absolute',
    start: 14,
    end: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minHeight: 48,
    paddingVertical: 6,
    paddingStart: 14,
    paddingEnd: 6,
    borderRadius: 24,
    backgroundColor: LIVE_RED,
    elevation: 6,
    shadowColor: '#000',
    shadowOpacity: 0.18,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
  },
  dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: '#fff' },
  text: { color: '#fff', fontWeight: '800' },
  sub: { color: '#fff', opacity: 0.9 },
  stop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    minHeight: 36,
    paddingHorizontal: 14,
    borderRadius: 18,
    backgroundColor: '#fff',
  },
  stopText: { color: LIVE_RED, fontWeight: '800' },
});
