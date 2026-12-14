import { QueryClientProvider } from '@tanstack/react-query';
import { LocaleProvider, Stack, usePathname } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { ShareIntentProvider } from 'expo-share-intent';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { fetchRecentHighlights, highlightKeys } from '@/api/highlights';
import { bootQueryCache, queryClient } from '@/api/queryClient';
import { usePttListener } from '@/features/chat/walkie/usePttListener';
import { useLiveLocationResume } from '@/features/map/live/useLiveLocationResume';
import { useFollowRequestSync } from '@/features/notifications/useFollowRequestSync';
import { usePushRegistration } from '@/features/notifications/push';
import { usePresenceHeartbeat } from '@/features/presence/usePresence';
import { useRecordSession } from '@/features/settings/useRecordSession';
import { initI18n, languageIsRtl } from '@/i18n';
import { AuthProvider, useAuth } from '@/providers/AuthProvider';
import { ThemeProvider, useTheme } from '@/providers/ThemeProvider';
import { AnimatedSplash } from '@/components/AnimatedSplash';
import { DialogHost } from '@/components/Dialog';
import { ToastHost } from '@/components/Toast';
import { CallPill, useIncomingCalls } from '@/features/call';
import { WalkiePill, WalkieSessionProvider } from '@/features/chat/walkie/WalkieSession';
import { announceRecovery, installCrashGuard } from '@/lib/crashGuard';
import { flushErrorReports, setErrorScreen } from '@/lib/errorReport';

SplashScreen.preventAutoHideAsync().catch(() => {});
installCrashGuard();

// A screen that throws while rendering shows a recovery screen instead of
// closing the app (components/AppErrorBoundary.tsx).
export { AppErrorBoundary as ErrorBoundary } from '@/components/AppErrorBoundary';


export default function RootLayout() {
  const [langReady, setLangReady] = useState(false);

  useEffect(() => {
    // When the stored language needs the other layout direction, initI18n
    // reloads the app; rendering in between would flash the wrong layout.
    // The saved cache (chats, inbox) is read back alongside the language,
    // so the first screen already shows it.
    Promise.all([initI18n(), bootQueryCache()])
      .then(([{ reloading }]) => {
        if (reloading) return;
        setLangReady(true);
        // Restarted by the crash guard: say so once (lib/crashGuard.ts).
        void announceRecovery();
      })
      .catch(() => setLangReady(true));
  }, []);

  if (!langReady) return null;

  return (
    // A photo or video shared into FLYP from another app (the gallery's
    // Share menu) arrives here; features/share/ShareIncoming.tsx uses it.
    <ShareIntentProvider>
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <QueryClientProvider client={queryClient}>
          <ThemeProvider>
            <AuthProvider>
              <WalkieSessionProvider>
                <RootNavigator />
                <ToastHost />
                <DialogHost />
              </WalkieSessionProvider>
            </AuthProvider>
          </ThemeProvider>
        </QueryClientProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
    </ShareIntentProvider>
  );
}

// How much longer the opening may wait for the first For You clips.
const FEED_WAIT_MS = 1200;

function RootNavigator() {
  const { session, ready, recovering } = useAuth();
  // Error reports: which screen was on show, and send any left from before
  // (a crash reloads the app before its report can go out).
  const pathname = usePathname();
  useEffect(() => setErrorScreen(pathname), [pathname]);
  useEffect(() => {
    if (ready) void flushErrorReports();
  }, [ready]);
  const { colors, isDark } = useTheme();
  const { i18n } = useTranslation();
  usePushRegistration();
  useIncomingCalls();
  useFollowRequestSync(session?.user.id);
  useRecordSession();
  usePresenceHeartbeat(!!session && ready && !recovering);
  // Live location keeps running (or ends on time) whatever screen is open.
  useLiveLocationResume(ready && !recovering ? !!session : null);
  // iPhone Push to Talk: plays a friend's walkie when FLYP was closed. Does
  // nothing on Android or on builds without the native module.
  usePttListener(ready && !recovering ? (session?.user.id ?? null) : undefined);

  const signedIn = !!session && !recovering;

  // The opening animation reveals For You, so it waits for the first clips
  // (at most FEED_WAIT_MS more) instead of opening onto a loading spinner.
  const [feedReady, setFeedReady] = useState(false);
  useEffect(() => {
    if (!ready || !signedIn) return;
    let live = true;
    const finish = () => {
      if (live) setFeedReady(true);
    };
    const t = setTimeout(finish, FEED_WAIT_MS);
    void queryClient
      .prefetchQuery({ queryKey: highlightKeys.recent(), queryFn: () => fetchRecentHighlights(50) })
      .finally(finish);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [ready, signedIn]);

  const [splashDone, setSplashDone] = useState(false);
  const splash = splashDone ? null : (
    // The native splash stays up until this overlay has drawn its first frame,
    // so the two look like one continuous screen.
    <AnimatedSplash
      ready={ready && (!signedIn || feedReady)}
      onShown={() => SplashScreen.hideAsync().catch(() => {})}
      onFinish={() => setSplashDone(true)}
    />
  );

  // The splash keeps one place in the tree whether or not the app is ready:
  // moving it (it used to be returned alone, then nested below) remounted
  // it the moment sign-in finished, restarting its animation mid-play.
  return (
    <>
      {ready ? <AppTree signedIn={signedIn} isDark={isDark} bg={colors.bg} rtl={languageIsRtl(i18n.language)} /> : null}
      {splash}
    </>
  );
}

function AppTree({ signedIn, isDark, bg, rtl }: { signedIn: boolean; isDark: boolean; bg: string; rtl: boolean }) {
  return (
    <LocaleProvider direction={rtl ? 'rtl' : 'ltr'}>
      <StatusBar style={isDark ? 'light' : 'dark'} />
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: bg } }}>
        <Stack.Protected guard={signedIn}>
          <Stack.Screen name="(app)" />
        </Stack.Protected>
        <Stack.Protected guard={!signedIn}>
          <Stack.Screen name="(auth)" />
        </Stack.Protected>
      </Stack>
      {signedIn ? <CallPill /> : null}
      {signedIn ? <WalkiePill /> : null}
    </LocaleProvider>
  );
}
