import { useEffect, useState } from 'react';
import { Image, StyleSheet, View } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  runOnJS,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';

// Boot screen shown over the app while it signs in. It opens exactly as the
// native splash in app.json ends: the Night Owl logo on black, same size and
// place, so the hand-over cannot be seen. The owl stays still while FLYP gets
// ready, then fades out with a barely-there grow as the black dissolves into
// the app (owner, Dec 2026: "simple and elegant"). While it waits, the owl's
// red eye - the "on air" light - blinks now and then. No glow, no spinner,
// no vibration.
//
// LOGO_W must equal expo-splash-screen's imageWidth in app.json. At 150 the
// owl's ear tips stay inside the circle Android 12+ clips the native splash
// icon to (192 dp across).
//
// With Reduce Motion on there is no grow and no blink: the screen just fades.
export const SPLASH_BG = '#000000';
const LOGO_W = 150;
const LOGO_H = LOGO_W; // owl-splash.png is square

// Timeline (ms).
const MIN_MS = 600; // the logo is always seen for a moment
const LOGO_OUT_MS = 320; // the owl fades...
const BG_DELAY = 80; // ...and just after, the black dissolves into the app
const BG_OUT_MS = 380;
const GROW = 1.05;

const SOFT = Easing.out(Easing.cubic);

// The red eye in owl-splash.png, in the logo's own points (measured from the
// image): a black disc faded over it turns the light off for a blink.
const EYE = { cx: 94.2, cy: 66.7, r: 8.7 };
const BLINK_FIRST_MS = 350; // first blink soon after the owl appears
const BLINK_EVERY_MS = 1400;

export function AnimatedSplash({ ready, onShown, onFinish }: { ready: boolean; onShown?: () => void; onFinish: () => void }) {
  const calm = useReducedMotion();
  const [minPassed, setMinPassed] = useState(false);

  const scale = useSharedValue(1);
  const logoFade = useSharedValue(1);
  const bgFade = useSharedValue(1);
  const eyeOff = useSharedValue(0);

  useEffect(() => {
    const t = setTimeout(() => setMinPassed(true), MIN_MS);
    return () => clearTimeout(t);
  }, []);

  // The live light blinks: off quickly, a short beat, back on softly.
  useEffect(() => {
    if (calm) return;
    const blink = withSequence(
      withTiming(1, { duration: 110, easing: Easing.out(Easing.quad) }),
      withDelay(70, withTiming(0, { duration: 190, easing: Easing.in(Easing.quad) })),
      withTiming(0, { duration: BLINK_EVERY_MS - 370 }),
    );
    eyeOff.value = withDelay(BLINK_FIRST_MS, withRepeat(blink, -1));
    return () => cancelAnimation(eyeOff);
  }, [calm, eyeOff]);

  useEffect(() => {
    if (!ready || !minPassed) return;
    const done = (fin?: boolean) => {
      'worklet';
      if (fin) runOnJS(onFinish)();
    };
    if (!calm) scale.value = withTiming(GROW, { duration: LOGO_OUT_MS + BG_DELAY, easing: SOFT });
    logoFade.value = withTiming(0, { duration: LOGO_OUT_MS, easing: SOFT });
    bgFade.value = withDelay(BG_DELAY, withTiming(0, { duration: BG_OUT_MS, easing: Easing.inOut(Easing.quad) }, done));
  }, [ready, minPassed, calm, scale, logoFade, bgFade, onFinish]);

  // Safety net: the app must never stay behind the splash.
  useEffect(() => {
    if (!ready || !minPassed) return;
    const t = setTimeout(onFinish, BG_DELAY + BG_OUT_MS + 800);
    return () => clearTimeout(t);
  }, [ready, minPassed, onFinish]);

  const bg = useAnimatedStyle(() => ({ opacity: bgFade.value }));
  const logo = useAnimatedStyle(() => ({ opacity: logoFade.value, transform: [{ scale: scale.value }] }));
  const eye = useAnimatedStyle(() => ({ opacity: eyeOff.value }));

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
        <Animated.View style={[styles.eye, eye]} />
      </Animated.View>
      <View accessible accessibilityLabel="FLYP" style={StyleSheet.absoluteFill} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { alignItems: 'center', justifyContent: 'center', zIndex: 1000, overflow: 'hidden' },
  bg: { backgroundColor: SPLASH_BG },
  center: { position: 'absolute' },
  eye: {
    position: 'absolute',
    left: EYE.cx - EYE.r,
    top: EYE.cy - EYE.r,
    width: EYE.r * 2,
    height: EYE.r * 2,
    borderRadius: EYE.r,
    backgroundColor: SPLASH_BG,
  },
});
