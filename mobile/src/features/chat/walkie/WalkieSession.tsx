import { Ionicons } from '@expo/vector-icons';
import { type Href, router, usePathname } from 'expo-router';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { UserSummary, Uuid } from '@/api/types';
import { useAuth } from '@/providers/AuthProvider';

import { PushToTalkButton } from './PushToTalkButton';
import { type WalkieControls, useWalkie } from './useWalkie';
import { talkingLine } from './WalkieBar';

// One walkie-talkie for the whole app (client, 14 Dec 2026: "if I go back or
// open another chat, the walkie-talkie switches off; I want it to keep
// going"). The chat screen hands its walkie to this session when it is turned
// on; the session keeps the channel open whatever screen is on show, until it
// is turned off here, in its chat, or from the notification. Turning walkie
// on in another chat moves the session there. Elsewhere in the app a small
// bar shows it (talk button, close, tap to go back to the chat), and the chat
// list marks that chat.

export type WalkieSessionInfo = {
  chatId: Uuid;
  others: UserSummary[] | undefined;
  chatName: string | null;
  myName: string | null;
};

type Ctx = {
  /** The chat whose walkie is on, if any. */
  session: WalkieSessionInfo | null;
  /** Its controls, once the session is running. */
  controls: WalkieControls | null;
  start: (s: WalkieSessionInfo) => void;
  stop: () => void;
};

const WalkieCtx = createContext<Ctx>({ session: null, controls: null, start: () => {}, stop: () => {} });

export const useWalkieSession = () => useContext(WalkieCtx);

export function WalkieSessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<WalkieSessionInfo | null>(null);
  const [controls, setControls] = useState<WalkieControls | null>(null);
  const start = useCallback((s: WalkieSessionInfo) => {
    setControls(null);
    setSession(s);
  }, []);
  const stop = useCallback(() => {
    setSession(null);
    setControls(null);
  }, []);
  const value = useMemo(() => ({ session, controls, start, stop }), [session, controls, start, stop]);
  return (
    <WalkieCtx.Provider value={value}>
      {children}
      {/* A new chat remounts the host: the old channel is left, the new one joined. */}
      {session ? <WalkieHost key={session.chatId} session={session} onControls={setControls} onOff={stop} /> : null}
    </WalkieCtx.Provider>
  );
}

function WalkieHost({
  session,
  onControls,
  onOff,
}: {
  session: WalkieSessionInfo;
  onControls: (c: WalkieControls) => void;
  onOff: () => void;
}) {
  const auth = useAuth();
  const controls = useWalkie({
    chatId: session.chatId,
    me: auth.session?.user.id,
    myName: session.myName,
    others: session.others,
    allowed: true,
    chatName: session.chatName,
    focused: true,
    startOn: true,
  });
  useEffect(() => {
    onControls(controls);
  }, [controls, onControls]);
  // Turned off from anywhere (its chat, the bar, the notification): the session ends.
  const wasOn = useRef(false);
  useEffect(() => {
    if (controls.on) wasOn.current = true;
    else if (wasOn.current) onOff();
  }, [controls.on, onOff]);
  return null;
}

// A screen's top bar (title, back and its buttons) is about this tall.
const HEADER_H = 56;

/** The bar shown over the rest of the app while a chat's walkie is on. */
export function WalkiePill() {
  const { t } = useTranslation();
  const { session, controls } = useWalkieSession();
  const pathname = usePathname();
  const insets = useSafeAreaInsets();
  if (!session || !controls) return null;
  // Not over its own chat, a call or a live room (those show their own controls).
  if (pathname === `/chat/${session.chatId}` || pathname.startsWith('/call') || pathname.startsWith('/live')) return null;

  const name = session.chatName || t('walkie.title');
  const line = controls.talking
    ? t('walkie.youAreLive')
    : controls.speakers.length
      ? talkingLine(controls.speakers, t)
      : controls.status === 'connecting' || controls.status === 'reconnecting'
        ? t('walkie.connecting')
        : t('walkie.pillOn');
  const busyName = controls.speakers.length ? (controls.speakers[0]?.name ?? '') : null;

  return (
    // Below the screen's top bar, at the side (like the call bar), so it never
    // covers a screen's own buttons.
    <View pointerEvents="box-none" style={[styles.area, { top: insets.top + HEADER_H + 6 }]}>
      <View style={styles.pill}>
        <Pressable
          onPress={() => router.push(`/chat/${session.chatId}` as Href)}
          style={styles.body}
          accessibilityRole="button"
          accessibilityLabel={t('walkie.pillA11y', { name })}
          accessibilityHint={t('walkie.pillHint')}
        >
          <Ionicons name="radio" size={18} color="#FFFFFF" />
          <View style={styles.texts}>
            <Text style={styles.title} numberOfLines={1}>
              {name}
            </Text>
            <Text style={styles.line} numberOfLines={1} accessibilityLiveRegion="polite">
              {line}
            </Text>
          </View>
        </Pressable>
        <View style={styles.ptt}>
          <PushToTalkButton
            status={controls.status}
            talking={controls.talking}
            startTalking={controls.startTalking}
            stopTalking={controls.stopTalking}
            busyName={busyName}
          />
        </View>
        <Pressable
          onPress={() => controls.setOn(false)}
          hitSlop={8}
          style={styles.close}
          accessibilityRole="button"
          accessibilityLabel={t('walkie.turnOff')}
        >
          <Ionicons name="close" size={18} color="#FFFFFF" />
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  area: { position: 'absolute', start: 0, end: 0, alignItems: 'flex-end', paddingEnd: 10, zIndex: 900 },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    maxWidth: '78%',
    backgroundColor: '#16A34A',
    borderRadius: 28,
    paddingStart: 14,
    paddingEnd: 6,
    paddingVertical: 4,
    shadowColor: '#000',
    shadowOpacity: 0.25,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 6,
  },
  body: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1, minHeight: 44 },
  texts: { flexShrink: 1, minWidth: 0 },
  title: { color: '#FFFFFF', fontWeight: '700', fontSize: 13.5, textAlign: 'left' },
  line: { color: 'rgba(255,255,255,0.9)', fontSize: 12, textAlign: 'left' },
  ptt: { transform: [{ scale: 0.82 }] },
  close: { width: 32, height: 32, borderRadius: 16, backgroundColor: 'rgba(0,0,0,0.25)', alignItems: 'center', justifyContent: 'center' },
});
