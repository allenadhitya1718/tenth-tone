import { useEffect } from 'react';
import { AppState } from 'react-native';

import { dropLiveOnSignOut, resumeLive } from './liveControl';

// App root: picks live location up again when FLYP opens or comes back to
// the front (ends it if the time ran out while the app was closed, restarts
// it if the system stopped it), and stops it on this phone at sign-out.
// null: the session is not known yet, so nothing happens.
export function useLiveLocationResume(signedIn: boolean | null) {
  useEffect(() => {
    if (signedIn === null) return;
    if (!signedIn) {
      void dropLiveOnSignOut();
      return;
    }
    void resumeLive();
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') void resumeLive();
    });
    return () => sub.remove();
  }, [signedIn]);
}
