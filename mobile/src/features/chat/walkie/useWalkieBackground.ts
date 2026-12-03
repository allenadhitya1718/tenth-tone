import * as Notifications from 'expo-notifications';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Linking, Platform } from 'react-native';

import type { Uuid } from '@/api/types';
import { getWalkieBackground, setWalkieBackground } from '@/api/walkie';

import { disableBackgroundWalkie, enableBackgroundWalkie, pttSupported } from './ptt';

// "Listen in the background" for one chat (0179): the switch in the walkie
// bar. Hidden (available false) when this build cannot be woken (iPhone
// without the Push to Talk module and entitlement, ./ptt.ts) or the server
// does not have 0179 yet.
//   Android  the walkie_listeners row is all it takes (walkie-ping sends the
//            data push, ./backgroundListen.ts listens).
//   iPhone   the chat's Push to Talk channel is joined and the row and PTT
//            token are stored together (enableBackgroundWalkie). iOS allows
//            ONE channel per phone: switching on here switches it off in the
//            chat that had it.
//
// Android hints, shown under the switch while it is on:
//   notifications  FLYP's notifications are off: no push token is saved, so
//                  nothing can wake the phone;
//   battery        right after switching on: phones that restrict FLYP's
//                  battery use may not let it start when closed. A
//                  suggestion with a Settings link, never opened by itself.

export type WalkieBackgroundHint = 'notifications' | 'battery' | null;

export type WalkieBackground = {
  available: boolean;
  on: boolean;
  busy: boolean;
  failed: boolean;
  hint: WalkieBackgroundHint;
  setOn: (on: boolean) => void;
  openSettings: () => void;
};

async function apply(chatId: Uuid, on: boolean, chatName: string | null): Promise<void> {
  if (Platform.OS === 'ios') {
    if (!on) return disableBackgroundWalkie(chatId);
    const r = await enableBackgroundWalkie(chatId, chatName || 'FLYP');
    if (!r.ok) throw new Error(`ptt ${r.reason}${r.message ? `: ${r.message}` : ''}`);
    return;
  }
  return setWalkieBackground(chatId, on);
}

function supportedHere(): boolean {
  if (Platform.OS === 'android') return true;
  return Platform.OS === 'ios' && pttSupported();
}

export function useWalkieBackground(chatId: Uuid, enabled: boolean, chatName: string | null = null): WalkieBackground {
  const [supported] = useState(supportedHere);
  const [state, setState] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [justOn, setJustOn] = useState(false);
  const [notifOff, setNotifOff] = useState(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  useEffect(() => {
    if (!enabled || !supported) return;
    let cancelled = false;
    getWalkieBackground(chatId)
      .then((v) => {
        if (!cancelled) setState(v);
      })
      .catch(() => {
        if (!cancelled) setState(null);
      });
    return () => {
      cancelled = true;
    };
  }, [chatId, enabled, supported]);

  const on = state === true;
  useEffect(() => {
    if (!on || Platform.OS !== 'android') return;
    let cancelled = false;
    Notifications.getPermissionsAsync()
      .then((p) => {
        if (!cancelled) setNotifOff(!p.granted);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [on]);

  const setOn = useCallback(
    (next: boolean) => {
      if (busy) return;
      setBusy(true);
      setFailed(false);
      setState(next);
      setJustOn(next);
      apply(chatId, next, chatName)
        .catch((e) => {
          console.warn('walkie background:', (e as Error)?.message);
          if (!live.current) return;
          setState(!next);
          setJustOn(false);
          setFailed(true);
        })
        .finally(() => {
          if (live.current) setBusy(false);
        });
    },
    [busy, chatId, chatName],
  );

  const openSettings = useCallback(() => {
    void Linking.openSettings().catch(() => {});
  }, []);

  const hint: WalkieBackgroundHint =
    Platform.OS !== 'android' || !on ? null : notifOff ? 'notifications' : justOn ? 'battery' : null;

  return useMemo(
    () => ({ available: supported && enabled && state !== null, on, busy, failed, hint, setOn, openSettings }),
    [supported, enabled, state, on, busy, failed, hint, setOn, openSettings],
  );
}
