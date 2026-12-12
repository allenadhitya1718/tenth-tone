import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, I18nManager, Pressable, StyleSheet, Text, TextInput, View, type TextInputProps } from 'react-native';

// Shared pieces of the dark entry screens (welcome, login). They ignore the
// theme on purpose: plain black like Instagram's sign-in, with one solid
// FLYP-blue button and blue links.

export const DARK = {
  bg: '#000000',
  surface: '#121212',
  surfaceFocus: '#1C1C1E',
  border: 'rgba(255,255,255,0.10)',
  text: '#FFFFFF',
  sub: '#9CA3B4',
  faint: '#6B7385',
  link: '#60A5FA',
  blue: '#3B82F6',
};
// Solid FLYP blue (kept as a 3-stop list for the LinearGradient callers).
export const CTA: [string, string, string] = ['#1E56D6', '#1E56D6', '#1E56D6'];

/** No glow any more: the sign-in pages are plain black (Instagram style). */
export function TopGlow() {
  return null;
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
        {loading ? <ActivityIndicator color="#fff" /> : null}
        <Text style={styles.ctaText}>{title}</Text>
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
  ctaWrap: { borderRadius: 28, shadowOpacity: 0 },
  cta: { height: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 8 },
  ctaText: { color: '#fff', fontSize: 17, fontWeight: '700' },
  glass: { height: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,255,255,0.07)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.18)' },
  circle: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,255,255,0.08)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.12)' },
  field: { flexDirection: 'row', alignItems: 'center', gap: 12, height: 58, borderRadius: 16, paddingHorizontal: 16, borderWidth: 1.5 },
  input: { flex: 1, color: '#fff', fontSize: 16, height: '100%' },
});
