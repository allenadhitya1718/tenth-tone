// The background task that receives live-location fixes (liveControl.ts
// starts it). Defined at module scope and loaded by the app entry (index.js):
// iOS relaunches FLYP in the background to deliver location updates, and
// Android may restart its process for the foreground service, and in both
// cases only what index.js loads exists before the system calls the task.
//
// Each delivery: stop if the live period is over (or was ended elsewhere),
// otherwise send the newest fix through update_my_location.
import type { LocationObject } from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import { Platform } from 'react-native';

import { endLive, sendLiveFix } from './liveControl';
import { LIVE_TASK, liveEnded, loadLiveState } from './liveState';

type Payload = { locations?: LocationObject[] };

async function onFixes(data: Payload | undefined) {
  const state = await loadLiveState();
  if (!state || state.mode !== 'background' || liveEnded(state)) {
    // Time is up, or Stop was pressed while this delivery was on its way.
    await endLive({ tellServer: !!state });
    return;
  }
  const locs = data?.locations ?? [];
  // A batch arrives oldest first; only the newest position matters.
  const newest = locs[locs.length - 1];
  if (newest) await sendLiveFix(newest);
}

const native = Platform.OS === 'android' || Platform.OS === 'ios';

if (native) {
  try {
    if (!TaskManager.isTaskDefined(LIVE_TASK)) {
      TaskManager.defineTask<Payload>(LIVE_TASK, async ({ data, error }) => {
        if (error) {
          console.warn('live location task:', error.message);
          return;
        }
        try {
          await onFixes(data);
        } catch (e) {
          console.warn('live location task:', (e as Error)?.message);
        }
      });
    }
  } catch (e) {
    // A build without expo-task-manager's native side: live location then
    // runs only while the app is open (backgroundSupported() says false).
    console.warn('live location task not defined:', (e as Error)?.message);
  }
}
