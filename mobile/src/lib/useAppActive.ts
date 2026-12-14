import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

/** True while FLYP is on screen; false when the phone is locked or another app is in front. */
export function useAppActive() {
  const [active, setActive] = useState(AppState.currentState === 'active');
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => setActive(s === 'active'));
    return () => sub.remove();
  }, []);
  return active;
}
