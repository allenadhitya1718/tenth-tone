import { useEffect, useState } from 'react';
import { Image, StyleSheet, View } from 'react-native';
import Animated, {
  Easing,
  cancelAnimation,
  runOnJS,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withSequence,
  withDelay,
  withTiming,
} from 'react-native-reanimated';

// Boot screen shown over the app while it signs in. It opens exactly as the
// native splash in app.json ends: the Night Owl logo on black, same size and
// place, so the hand-over cannot be seen. While FLYP gets ready the owl
// breathes softly; then it dips a little and grows through the screen as the
// black fades, revealing the app behind it (owner, Dec 2026: a nicer opening).
// No glow, no spinner, no vibration.
//
// LOGO_W must equal expo-splash-screen's imageWidth in app.json. At 150 the
// owl's ear tips stay inside the circle Android 12+ clips the native splash
// icon to (192 dp across).
//
// Never holds the app back for longer than MIN_MS. With Reduce Motion on,
// there is no breathing and no zoom: the screen just fades.
export const SPLASH_BG = '#000000';
const LOGO_W = 150;
const LOGO_H = LOGO_W; // owl-splash.png is square

// Timeline (ms).
const MIN_MS = 700; // the logo is always seen for a moment
const DIP_MS = 160; // the owl gathers itself...
const GROW_MS = 460; // ...and flies through the screen
const BG_DELAY = 180; // the black starts to clear while the owl grows
const BG_MS = 380;

const BREATHE = Easing.inOut(Easing.sin);

export function AnimatedSplash({ ready, onShown, onFinish }: { ready: boolean; onShown?: () => void; onFinish: () => void }) {
  const calm = useReducedMotion();
  const [minPassed, setMinPassed] = useState(false);

  const breath = useSharedValue(1); // the soft breathing while waiting
  const zoom = useSharedValue(1); // the exit: dip, then fly through
  const logoFade = useSharedValue(1);
  const bgFade = useSharedValue(1);

  useEffect(() => {
    if (!calm) {
      // A slow, shallow breath while sign-in finishes.
      breath.value = withDelay(
        250,
        withRepeat(
          withSequence(withTiming(1.035, { duration: 1100, easing: BREATHE }), withTiming(1, { duration: 1100, easing: BREATHE })),
          -1,
        ),
      );
    }
    const t = setTimeout(() => setMinPassed(true), calm ? 400 : MIN_MS);
    return () => {
      clearTimeout(t);
      cancelAnimation(breath);
    };
  }, [calm, breath]);

  useEffect(() => {
    if (!ready || !minPassed) return;
    const done = (fin?: boolean) => {
      'worklet';
      if (fin) runOnJS(onFinish)();
    };
    if (calm) {
      bgFade.value = withTiming(0, { duration: 300 }, done);
      logoFade.value = withTiming(0, { duration: 300 });
      return;
    }
    zoom.value = withSequence(
      withTiming(0.9, { duration: DIP_MS, easing: Easing.out(Easing.quad) }),
      withTiming(6, { duration: GROW_MS, easing: Easing.in(Easing.cubic) }),
    );
    logoFade.value = withDelay(DIP_MS + GROW_MS * 0.45, withTiming(0, { duration: GROW_MS * 0.55, easing: Easing.in(Easing.quad) }));
    bgFade.value = withDelay(DIP_MS + BG_DELAY, withTiming(0, { duration: BG_MS, easing: Easing.inOut(Easing.cubic) }, done));
  }, [ready, minPassed, calm, zoom, logoFade, bgFade, onFinish]);

  // Safety net: the app must never stay behind the splash.
  useEffect(() => {
    if (!ready || !minPassed) return;
    const t = setTimeout(onFinish, DIP_MS + GROW_MS + 800);
    return () => clearTimeout(t);
  }, [ready, minPassed, onFinish]);

  const bg = useAnimatedStyle(() => ({ opacity: bgFade.value }));
  const logo = useAnimatedStyle(() => ({ opacity: logoFade.value, transform: [{ scale: breath.value * zoom.value }] }));

  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.root]} onLayout={onShown}>
      <Animated.View style={[StyleSheet.absoluteFill, styles.bg, bg]} />
      <Animated.View style={[styles.center, logo]}>
        <Image
          source={require('../../assets/owl-splash.png')}
          style={{ width: LOGO_W, height: LOGO_H }}
          resizeMode="contain"
          accessibilityIgnoresInvertColors
        />
      </Animated.View>
      <View accessible accessibilityLabel="FLYP" style={StyleSheet.absoluteFill} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { alignItems: 'center', justifyContent: 'center', zIndex: 1000, overflow: 'hidden' },
  bg: { backgroundColor: SPLASH_BG },
  center: { position: 'absolute' },
});
