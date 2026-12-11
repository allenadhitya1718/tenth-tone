import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, I18nManager, Pressable, StyleSheet, Text, TextInput, View, type TextInputProps } from 'react-native';

// Shared pieces of the dark entry screens (welcome, login). They ignore the
// theme on purpose: black with the Night Owl logo's yellow (client choice,
// Dec 2026). Yellow is the main button and the links; fields stay quiet.

export const DARK = {
  bg: '#000000',
  surface: '#0E121C',
  surfaceFocus: '#141A28',
  border: 'rgba(255,255,255,0.10)',
  text: '#FFFFFF',
  sub: '#9CA3B4',
  faint: '#6B7385',
  link: '#F5B700',
  // Focus ring and icon of the field being typed in.
  blue: '#F5B700',
  ink: '#0B1530',
};
// The owl's gold, a touch warmer at the end.
export const CTA: [string, string, string] = ['#F5B700', '#F5B700', '#F7A21B'];

/** Soft gold glow at the top of the page. */
export function TopGlow() {
  return (
    <LinearGradient
      pointerEvents="none"
      colors={['rgba(245,183,0,0.16)', 'rgba(245,183,0,0.04)', 'transparent']}
      style={{ position: 'absolute', top: 0, start: 0, end: 0, height: 380 }}
    />
  );
}

export function GradientButton({ title, onPress, loading }: { title: string; onPress?: () => void; loading?: boolean }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={loading}
      accessibilityRole="button"
      accessibilityState={{ disabled: !!loading, busy: !!loading }}
      style={({ pressed }) => [styles.ctaWrap, pressed && { opacity: 0.9, transform: [{ scale: 0.985 }] }]}
    >
      <LinearGradient colors={CTA} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={styles.cta}>
        {loading ? <ActivityIndicator color={DARK.ink} /> : null}
        <Text style={[styles.ctaText, { color: DARK.ink }]}>{title}</Text>
      </LinearGradient>
    </Pressable>
  );
}

export function GlassButton({ title, onPress }: { title: string; onPress?: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" style={({ pressed }) => [styles.glass, pressed && { opacity: 0.8 }]}>
      <Text style={[styles.ctaText, { fontWeight: '600' }]}>{title}</Text>
    </Pressable>
  );
}

export function CircleBack({ onPress }: { onPress: () => void }) {
  const { t } = useTranslation();
  return (
    <Pressable onPress={onPress} hitSlop={10} accessibilityRole="button" accessibilityLabel={t('common.back')} style={styles.circle}>
      {/* The chevron points the way "back" goes, which flips in RTL. */}
      <Ionicons name={I18nManager.isRTL ? 'chevron-forward' : 'chevron-back'} size={22} color="#fff" />
    </Pressable>
  );
}

export function GlassField({
  icon,
  secure,
  right,
  ...rest
}: TextInputProps & { icon: React.ComponentProps<typeof Ionicons>['name']; secure?: boolean; right?: ReactNode }) {
  const { t } = useTranslation();
  const [focused, setFocused] = useState(false);
  const [hidden, setHidden] = useState(true);
  return (
    <View
      style={[
        styles.field,
        { backgroundColor: focused ? DARK.surfaceFocus : DARK.surface, borderColor: focused ? DARK.blue : DARK.border },
      ]}
    >
      <Ionicons name={icon} size={20} color={focused ? DARK.blue : DARK.faint} />
      <TextInput
        placeholderTextColor={DARK.faint}
        {...rest}
        onFocus={(e) => {
          setFocused(true);
          rest.onFocus?.(e);
        }}
        onBlur={(e) => {
          setFocused(false);
          rest.onBlur?.(e);
        }}
        secureTextEntry={secure ? hidden : false}
        style={[styles.input, { textAlign: I18nManager.isRTL ? 'right' : 'left' }]}
      />
      {secure ? (
        <Pressable
          onPress={() => setHidden((h) => !h)}
          hitSlop={12}
          accessibilityRole="button"
          accessibilityLabel={hidden ? t('password.show') : t('password.hide')}
        >
          <Ionicons name={hidden ? 'eye-off-outline' : 'eye-outline'} size={20} color={DARK.sub} />
        </Pressable>
      ) : null}
      {right}
    </View>
  );
}

const styles = StyleSheet.create({
  ctaWrap: { borderRadius: 28, shadowColor: '#F5B700', shadowOpacity: 0.25, shadowRadius: 12, shadowOffset: { width: 0, height: 8 }, elevation: 8 },
  cta: { height: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 8 },
  ctaText: { color: '#fff', fontSize: 17, fontWeight: '700' },
  glass: { height: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,255,255,0.07)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.18)' },
  circle: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,255,255,0.08)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.12)' },
  field: { flexDirection: 'row', alignItems: 'center', gap: 12, height: 58, borderRadius: 16, paddingHorizontal: 16, borderWidth: 1.5 },
  input: { flex: 1, color: '#fff', fontSize: 16, height: '100%' },
});
