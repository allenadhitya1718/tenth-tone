import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AccessibilityInfo, ActivityIndicator, Animated, Easing, Pressable, StyleSheet, View } from 'react-native';

import { openStoryWithClipSound } from './clipSound';

// Client item 6: the turning sound disc at the foot of a clip's action
// column, as on TikTok. A tap takes the clip's sound into a new story
// (the composer opens with it chosen; a photo or video is picked next).
// Not shown on a private account's clip (the server refuses those).
export function ClipSoundDisc({
  highlightId,
  cover,
  hostName,
}: {
  highlightId: string;
  cover: string | null;
  hostName: string;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [spin] = useState(() => new Animated.Value(0));

  useEffect(() => {
    let loop: Animated.CompositeAnimation | null = null;
    let cancelled = false;
    void AccessibilityInfo.isReduceMotionEnabled().then((reduce) => {
      if (cancelled || reduce) return;
      loop = Animated.loop(Animated.timing(spin, { toValue: 1, duration: 6000, easing: Easing.linear, useNativeDriver: true }));
      loop.start();
    });
    return () => {
      cancelled = true;
      loop?.stop();
    };
  }, [spin]);
  const rotate = spin.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });

  const onPress = () => {
    if (busy) return;
    void Haptics.selectionAsync().catch(() => {});
    setBusy(true);
    void openStoryWithClipSound(highlightId, t).finally(() => setBusy(false));
  };

  return (
    <Pressable
      onPress={onPress}
      disabled={busy}
      style={({ pressed }) => [styles.hit, pressed && styles.pressed]}
      accessibilityRole="button"
      accessibilityLabel={t('stories.useClipSoundA11y', { name: hostName })}
      accessibilityHint={t('stories.useClipSoundHint')}
      accessibilityState={{ busy }}
    >
      <Animated.View style={[styles.disc, { transform: [{ rotate }] }]}>
        {cover ? (
          <Image source={{ uri: cover }} style={styles.cover} contentFit="cover" recyclingKey={highlightId} />
        ) : (
          <View style={[styles.cover, styles.empty]}>
            <Ionicons name="musical-notes" size={14} color="#fff" />
          </View>
        )}
      </Animated.View>
      <View style={styles.badge} pointerEvents="none">
        {busy ? <ActivityIndicator color="#fff" size="small" /> : <Ionicons name="musical-note" size={11} color="#fff" />}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  hit: { width: 52, height: 52, alignItems: 'center', justifyContent: 'center', marginTop: 4 },
  pressed: { opacity: 0.6, transform: [{ scale: 0.92 }] },
  // A record: dark grooves round a small label (the clip's cover).
  disc: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: '#1b1b1f',
    borderWidth: 7,
    borderColor: '#2b2b31',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  cover: { width: 26, height: 26, borderRadius: 13 },
  empty: { backgroundColor: '#1e56d6', alignItems: 'center', justifyContent: 'center' },
  badge: {
    position: 'absolute',
    bottom: 2,
    end: 2,
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: 'rgba(0,0,0,0.6)',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.8)',
  },
});
