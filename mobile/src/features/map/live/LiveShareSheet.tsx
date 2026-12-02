import { Ionicons } from '@expo/vector-icons';
import { useQueryClient } from '@tanstack/react-query';
import * as Location from 'expo-location';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AppState, Linking, Modal, Platform, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  LIVE_MINUTES,
  locationKeys,
  setLocationSharing,
  stopSharingLocation,
  type LiveMinutes,
  type LocationVisibility,
} from '@/api/location';
import { showAlert } from '@/components/Dialog';
import { AppText, Button } from '@/components/ui';
import { useTheme } from '@/providers/ThemeProvider';

import { LIVE_RED } from '../AvatarMarker';
import { locationErrorKey } from '../errors';
import { clock } from './format';
import {
  alwaysPermission,
  backgroundSupported,
  requestAlwaysPermission,
  startLive,
} from './liveControl';

type Props = {
  visible: boolean;
  /** Location sharing is already on. If not, live turns it on, and off again at the end. */
  sharing: boolean;
  visibility: LocationVisibility | undefined;
  onClose: () => void;
};

// What the sheet shows:
//   choose    how long, who sees it, the Share button
//   always    before the system's "Always" prompt: why, and what to tap
//   denied    no "Always": Settings, or share only while FLYP is open
//   noAccess  no location permission at all: Settings
type Step = 'choose' | 'always' | 'denied' | 'noAccess';

const DURATION_KEY: Record<LiveMinutes, string> = { 15: 'map.live.d15', 60: 'map.live.d60', 480: 'map.live.d480' };

// "Share live location": pick 15 min / 1 hour / 8 hours. The "Always"
// permission is asked for here, at the moment it is needed, after saying why.
// Saying no still leaves a working choice (only while the app is open).
export function LiveShareSheet({ visible, sharing, visibility, onClose }: Props) {
  const { t, i18n } = useTranslation();
  const { colors, isDark } = useTheme();
  const insets = useSafeAreaInsets();
  const qc = useQueryClient();
  const tint = isDark ? colors.primary2 : colors.primary;
  const [minutes, setMinutes] = useState<LiveMinutes>(60);
  const [step, setStep] = useState<Step>('choose');
  const [busy, setBusy] = useState(false);
  const who = visibility === 'public' ? 'public' : 'friends';

  // Opens on the first step next time.
  const close = () => {
    setStep('choose');
    onClose();
  };

  async function launch(background: boolean) {
    const restoreSharingOff = !sharing;
    try {
      if (!sharing) await setLocationSharing(true);
      const { mode } = await startLive({
        minutes,
        background,
        restoreSharingOff,
        title: t(`map.live.notifTitle_${who}`),
        body: (until) => t('map.live.notifBody', { time: clock(until, i18n.language) }),
      });
      void qc.invalidateQueries({ queryKey: locationKeys.settings() });
      void qc.invalidateQueries({ queryKey: locationKeys.friends() });
      close();
      // Asked for background but this phone could not do it (a build without
      // background location): say so rather than let them think it works.
      if (background && mode === 'foreground') showAlert(t('map.live.fallbackTitle'), t('map.live.fallbackBody'));
    } catch (e) {
      if (restoreSharingOff) await stopSharingLocation().catch(() => {});
      void qc.invalidateQueries({ queryKey: locationKeys.settings() });
      showAlert(t('map.errTitle'), t(locationErrorKey(e)));
    }
  }

  async function run(task: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try {
      await task();
    } finally {
      setBusy(false);
    }
  }

  const begin = () =>
    run(async () => {
      let perm = await Location.getForegroundPermissionsAsync();
      if (!perm.granted && perm.canAskAgain) perm = await Location.requestForegroundPermissionsAsync();
      if (!perm.granted) {
        setStep('noAccess');
        return;
      }
      // A build without the background config shares while open, and says so.
      if (!(await backgroundSupported())) return launch(true);
      const always = await alwaysPermission();
      if (always === 'granted') return launch(true);
      setStep(always === 'ask' ? 'always' : 'denied');
    });

  const askAlways = () =>
    run(async () => {
      if (await requestAlwaysPermission()) return launch(true);
      setStep('denied');
    });

  // Back from Settings with the permission changed: carry on with what they
  // already asked for, without a second tap on Share.
  const onReturn = useRef<() => void>(() => {});
  useEffect(() => {
    onReturn.current = () => {
      if (step === 'noAccess') void begin();
      else if (step === 'denied')
        void alwaysPermission().then((p) => {
          if (p === 'granted') void run(() => launch(true));
        });
    };
  });
  useEffect(() => {
    if (!visible) return;
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') onReturn.current();
    });
    return () => sub.remove();
  }, [visible]);

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={close} statusBarTranslucent>
      <Pressable
        style={[StyleSheet.absoluteFill, { backgroundColor: colors.overlay }]}
        onPress={close}
        accessibilityRole="button"
        accessibilityLabel={t('map.close')}
      />
      <View style={[styles.panel, { backgroundColor: colors.bg, paddingBottom: insets.bottom + 16 }]} accessibilityViewIsModal>
        <View style={styles.head}>
          <View style={[styles.icon, { backgroundColor: LIVE_RED }]}>
            <Ionicons name="radio-outline" size={20} color="#fff" />
          </View>
          <AppText variant="label" style={{ flex: 1 }} accessibilityRole="header">
            {step === 'always'
              ? t('map.live.alwaysTitle')
              : step === 'denied'
                ? t('map.live.deniedTitle')
                : t('map.live.title')}
          </AppText>
          <Pressable onPress={close} hitSlop={10} accessibilityRole="button" accessibilityLabel={t('map.close')} style={styles.iconBtn}>
            <Ionicons name="close" size={22} color={colors.text} />
          </Pressable>
        </View>

        {step === 'choose' ? (
          <>
            <AppText style={styles.lead}>{t('map.live.lead')}</AppText>
            <View style={[styles.card, { backgroundColor: colors.bg2 }]} accessibilityRole="radiogroup">
              {LIVE_MINUTES.map((m) => {
                const on = minutes === m;
                return (
                  <Pressable
                    key={m}
                    onPress={() => setMinutes(m)}
                    style={styles.row}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: on }}
                  >
                    <Ionicons name="time-outline" size={20} color={colors.text} />
                    <AppText style={{ flex: 1 }}>{t(DURATION_KEY[m])}</AppText>
                    <Ionicons name={on ? 'radio-button-on' : 'radio-button-off'} size={22} color={on ? tint : colors.muted} />
                  </Pressable>
                );
              })}
            </View>
            <View style={styles.note}>
              <Ionicons name={who === 'public' ? 'earth-outline' : 'people-outline'} size={16} color={colors.muted} />
              <AppText variant="small" muted style={{ flex: 1 }}>
                {t('map.live.seenBy', { who: t(`map.visibility_${who}`) })}
                {sharing ? '' : ` ${t('map.live.turnsOnSharing')}`}
              </AppText>
            </View>
            <Button title={t('map.live.share')} onPress={() => void begin()} loading={busy} />
          </>
        ) : null}

        {step === 'always' ? (
          <>
            <AppText style={styles.lead}>{t(Platform.OS === 'ios' ? 'map.live.alwaysBody_ios' : 'map.live.alwaysBody_android')}</AppText>
            <Button title={t('map.live.continue')} onPress={() => void askAlways()} loading={busy} />
            <Button title={t('map.live.onlyWhileOpen')} variant="ghost" onPress={() => void run(() => launch(false))} disabled={busy} />
          </>
        ) : null}

        {step === 'denied' ? (
          <>
            <AppText style={styles.lead}>{t('map.live.deniedBody')}</AppText>
            <Button title={t('map.openSettings')} onPress={() => void Linking.openSettings()} disabled={busy} />
            <Button title={t('map.live.onlyWhileOpen')} variant="secondary" onPress={() => void run(() => launch(false))} disabled={busy} />
          </>
        ) : null}

        {step === 'noAccess' ? (
          <>
            <AppText style={styles.lead}>{t('map.permissionDenied')}</AppText>
            <Button title={t('map.openSettings')} onPress={() => void Linking.openSettings()} loading={busy} />
          </>
        ) : null}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  panel: {
    position: 'absolute',
    start: 0,
    end: 0,
    bottom: 0,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    paddingHorizontal: 18,
    gap: 12,
  },
  head: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingTop: 12 },
  icon: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  iconBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  lead: { lineHeight: 22 },
  card: { borderRadius: 14, paddingHorizontal: 14 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 52 },
  note: { flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
});
