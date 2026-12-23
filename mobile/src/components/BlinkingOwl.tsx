import { useEffect } from 'react';
import { Image, View } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';

// The Night Owl on black with its red eye (the "on air" light) blinking now
// and then, like the opening screen. Used big on the welcome screen (owner,
// 15 Dec 2026: option A, "owl hero", instead of old app screenshots).
// With Reduce Motion on, the eye stays lit.

// The red eye in owl-splash.png, measured at 150 points wide.
const BASE = 150;
const EYE = { cx: 94.2, cy: 66.7, r: 8.7 };

export function BlinkingOwl({ size, background = '#000000', every = 2600 }: { size: number; background?: string; every?: number }) {
  const calm = useReducedMotion();
  const eyeOff = useSharedValue(0);

  useEffect(() => {
    if (calm) return;
    const blink = withSequence(
      withTiming(1, { duration: 110, easing: Easing.out(Easing.quad) }),
      withDelay(70, withTiming(0, { duration: 190, easing: Easing.in(Easing.quad) })),
      withTiming(0, { duration: every - 370 }),
    );
    eyeOff.value = withDelay(600, withRepeat(blink, -1));
    return () => cancelAnimation(eyeOff);
  }, [calm, eyeOff, every]);

  const eye = useAnimatedStyle(() => ({ opacity: eyeOff.value }));
  const k = size / BASE;
  const r = EYE.r * k;

  return (
    <View style={{ width: size, height: size }} accessible accessibilityRole="image" accessibilityLabel="FLYP">
      <Image
        source={require('../../assets/owl-splash.png')}
        // An explicit size, not absoluteFill: on the web an Image without a
        // width and height takes the picture's own 512 px size.
        style={{ width: size, height: size }}
        resizeMode="contain"
        accessibilityIgnoresInvertColors
      />
      <Animated.View
        style={[
          { position: 'absolute', left: EYE.cx * k - r, top: EYE.cy * k - r, width: r * 2, height: r * 2, borderRadius: r, backgroundColor: background },
          eye,
        ]}
      />
    </View>
  );
}
