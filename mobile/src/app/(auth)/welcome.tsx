import { router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { I18nManager, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AppleButton } from '@/components/AppleButton';
import { BlinkingOwl } from '@/components/BlinkingOwl';
import { DARK, GlassButton, GradientButton, TopGlow } from '@/components/DarkAuth';
import { LanguageSwitch } from '@/components/LanguageSwitch';
import { LegalSheet } from '@/components/LegalSheet';
import { ErrorBox, type ErrorMsg } from '@/components/ui';
import { toErrorMsg } from '@/hooks/useAuthError';

// Dark welcome (owner, 15 Dec 2026, option A "owl hero"): the Night Owl big
// in the middle with its red eye blinking, the FLYP name and one line, then
// the two actions. No app screenshots, so it never shows an old look.

export default function Welcome() {
  const { t } = useTranslation();
  const [error, setError] = useState<ErrorMsg>(null);
  const [legal, setLegal] = useState(false);
  const [heroBox, setHeroBox] = useState(0);
  const rtl = I18nManager.isRTL;
  // Short phones get a smaller owl instead of squeezed actions.
  const owl = heroBox > 0 ? Math.max(110, Math.min(200, heroBox - 24)) : 180;

  return (
    <View style={styles.root}>
      <StatusBar style="light" />
      <TopGlow />
      <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
        <View style={[styles.top, { alignItems: rtl ? 'flex-start' : 'flex-end' }]}>
          <LanguageSwitch onDark />
        </View>

        <View style={styles.hero} onLayout={(e) => setHeroBox(e.nativeEvent.layout.height)}>
          <BlinkingOwl size={owl} background={DARK.bg} />
        </View>

        <View style={styles.copy}>
          <Text style={styles.wordmark} accessibilityRole="header">
            FLYP
          </Text>
          <Text style={styles.headline}>{t('welcome.tagline')}</Text>
        </View>

        <View style={styles.actions}>
          <GradientButton title={t('welcome.new')} onPress={() => router.replace('/register')} />
          <GlassButton title={t('welcome.existing')} onPress={() => router.replace('/login')} />
          <AppleButton onError={(e) => setError(toErrorMsg(e))} forceLight />
          <ErrorBox error={error} />
          <Text style={styles.legal}>
            {t('welcome.agreePrefix')}{' '}
            <Text style={styles.legalLink} onPress={() => setLegal(true)} accessibilityRole="link">
              {t('legal.termsAndPrivacy')}
            </Text>
          </Text>
        </View>
        <LegalSheet visible={legal} onClose={() => setLegal(false)} />
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: DARK.bg },
  safe: { flex: 1, paddingBottom: 14 },
  top: { paddingHorizontal: 20, paddingTop: 12, height: 56 },
  hero: { flex: 1, minHeight: 0, alignItems: 'center', justifyContent: 'center' },
  copy: { alignItems: 'center', paddingHorizontal: 24 },
  wordmark: { color: DARK.text, fontSize: 34, lineHeight: 40, fontWeight: '900', letterSpacing: 6 },
  headline: { color: DARK.sub, fontSize: 17, lineHeight: 24, fontWeight: '600', textAlign: 'center', marginTop: 6, marginBottom: 26, maxWidth: 330 },
  actions: { width: '100%', maxWidth: 420, alignSelf: 'center', paddingHorizontal: 24, gap: 14 },
  legal: { fontSize: 13, lineHeight: 19, color: DARK.faint, textAlign: 'center', marginTop: 4 },
  legalLink: { color: DARK.link, fontWeight: '600' },
});
