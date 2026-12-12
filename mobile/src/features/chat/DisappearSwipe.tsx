import { Ionicons } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Animated,
  type GestureResponderEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  StyleSheet,
  Text,
  View,
} from "react-native";

import { useTheme } from "@/providers/ThemeProvider";

// Instagram-style vanish swipe (owner, Dec 2026): at the newest message, pull
// the chat up past the end and let go to turn disappearing messages on
// ("After seen"); do it again to turn them off. The chat list is inverted, so
// the newest message is at scroll offset 0 and pulling up past it cannot
// scroll; the touches are read on a wrapper View, which works on Android
// (no bounce) and iOS (bounce keeps the offset at or below 0).
const THRESHOLD = 90; // dp of upward pull needed
const START_AT_END = 4; // offset that still counts as "at the newest message"

type Phase = "idle" | "pull" | "ready";

export function useDisappearSwipe({
  enabled,
  on,
  onToggle,
}: {
  enabled: boolean;
  on: boolean;
  onToggle: () => void;
}) {
  const [progress] = useState(() => new Animated.Value(0));
  const atEnd = useRef(true);
  const start = useRef<{ x: number; y: number } | null>(null);
  const armed = useRef(false);
  const [phase, setPhase] = useState<Phase>("idle");

  const reset = useCallback(() => {
    start.current = null;
    armed.current = false;
    progress.setValue(0);
    setPhase("idle");
  }, [progress]);

  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    atEnd.current = e.nativeEvent.contentOffset.y <= START_AT_END;
  }, []);

  const onTouchStart = useCallback(
    (e: GestureResponderEvent) => {
      start.current =
        enabled && atEnd.current
          ? { x: e.nativeEvent.pageX, y: e.nativeEvent.pageY }
          : null;
      armed.current = false;
    },
    [enabled],
  );

  const onTouchMove = useCallback(
    (e: GestureResponderEvent) => {
      const s = start.current;
      if (!s) return;
      const dy = s.y - e.nativeEvent.pageY;
      const dx = Math.abs(e.nativeEvent.pageX - s.x);
      // Scrolling back into older messages, or a sideways swipe (reply): not ours.
      if (!atEnd.current || (dx > 24 && dx > dy)) {
        reset();
        return;
      }
      const p = Math.max(0, Math.min(dy / THRESHOLD, 1));
      progress.setValue(p);
      const ready = p >= 1;
      if (ready !== armed.current) {
        armed.current = ready;
        if (ready) void Haptics.selectionAsync().catch(() => {});
      }
      const next: Phase = ready ? "ready" : dy > 14 ? "pull" : "idle";
      setPhase((prev) => (prev === next ? prev : next));
    },
    [progress, reset],
  );

  const onTouchEnd = useCallback(() => {
    const fire = !!start.current && armed.current;
    reset();
    if (fire) onToggle();
  }, [onToggle, reset]);

  const touch = { onTouchStart, onTouchMove, onTouchEnd, onTouchCancel: reset };
  const indicator =
    phase === "idle" ? null : (
      <SwipeHint phase={phase} on={on} progress={progress} />
    );
  return { onScroll, touch, indicator };
}

function SwipeHint({
  phase,
  on,
  progress,
}: {
  phase: Phase;
  on: boolean;
  progress: Animated.Value;
}) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const ready = phase === "ready";
  const label = on
    ? t(ready ? "chatDisappear.releaseOff" : "chatDisappear.swipeOff")
    : t(ready ? "chatDisappear.releaseOn" : "chatDisappear.swipeOn");
  const scale = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [0.6, 1.1],
  });
  return (
    <Animated.View
      style={[styles.wrap, { opacity: progress }]}
      pointerEvents="none"
      accessibilityLiveRegion="polite"
    >
      <Animated.View
        style={[
          styles.circle,
          {
            borderColor: ready ? colors.primary : colors.muted,
            transform: [{ scale }],
          },
          ready && { backgroundColor: colors.primary },
        ]}
      >
        <Ionicons
          name={on ? "timer-outline" : "timer"}
          size={20}
          color={ready ? colors.onPrimary : colors.muted}
        />
      </Animated.View>
      <View style={[styles.pill, { backgroundColor: colors.bg3 }]}>
        <Text style={[styles.text, { color: colors.text }]}>{label}</Text>
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: "absolute",
    start: 0,
    end: 0,
    bottom: 10,
    alignItems: "center",
    gap: 8,
  },
  circle: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 2,
    alignItems: "center",
    justifyContent: "center",
  },
  pill: { borderRadius: 16, paddingHorizontal: 14, paddingVertical: 7 },
  text: { fontSize: 13, fontWeight: "600", textAlign: "center" },
});
