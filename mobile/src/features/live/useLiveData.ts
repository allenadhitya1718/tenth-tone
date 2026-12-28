import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';

import {
  fetchLiveComments,
  fetchLiveGuests,
  fetchLiveStream,
  liveHeartbeat,
  liveKeys,
  subscribeToLiveComments,
  subscribeToLiveGuests,
  subscribeToLiveStream,
  type LiveComment,
  type LiveGuest,
  type LiveStream,
} from '@/api/live';
import { fetchProfile, profileKeys } from '@/api/profiles';
import type { UserSummary, Uuid } from '@/api/types';

import { MAX_COMMENTS_SHOWN } from './config';

// Looks a person up by id through the shared profile cache, for realtime rows
// that arrive with only a user id (comments, guests, gifts).
export function useProfileLookup() {
  const qc = useQueryClient();
  return useCallback(
    async (id: Uuid): Promise<UserSummary | null> => {
      try {
        const p = await qc.fetchQuery({
          queryKey: profileKeys.profile(id),
          queryFn: () => fetchProfile(id),
          staleTime: 5 * 60_000,
        });
        return p ? { id: p.id, name: p.name, handle: p.handle, avatar_url: p.avatar_url, verified: p.verified } : null;
      } catch {
        return null;
      }
    },
    [qc],
  );
}

// The stream row, kept current by realtime: the viewer count moves and the
// room learns when the host ends the broadcast. Tracks the peak for the
// host's summary.
export function useLiveStreamRow(liveId: Uuid) {
  const qc = useQueryClient();
  const key = liveKeys.stream(liveId);
  const q = useQuery({ queryKey: key, queryFn: () => fetchLiveStream(liveId), staleTime: 10_000 });
  const [peak, setPeak] = useState(0);
  const loaded = !!q.data;
  // The most listeners seen, for the host's summary. Adjusted during render
  // (React's pattern for state derived from a changing value).
  const count = q.data?.viewer_count ?? 0;
  if (count > peak) setPeak(count);

  useEffect(() => {
    if (!loaded) return;
    return subscribeToLiveStream(liveId, (row) => {
      qc.setQueryData<LiveStream | null>(liveKeys.stream(liveId), (old) =>
        old
          ? {
              ...old,
              viewer_count: typeof row.viewer_count === 'number' ? row.viewer_count : old.viewer_count,
              status: row.status ?? old.status,
              ended_at: row.ended_at ?? old.ended_at,
            }
          : old,
      );
    });
  }, [liveId, loaded, qc]);

  const setViewerCount = useCallback(
    (n: number) =>
      qc.setQueryData<LiveStream | null>(liveKeys.stream(liveId), (old) => (old ? { ...old, viewer_count: n } : old)),
    [liveId, qc],
  );

  return { ...q, peak, setViewerCount };
}

// Every live_guests row of the stream (0103), kept current by realtime. A row
// for someone not yet in the list is fetched with its profile by refetching.
export function useLiveGuests(liveId: Uuid, enabled: boolean) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: liveKeys.guests(liveId),
    queryFn: () => fetchLiveGuests(liveId),
    enabled,
    // 'live_guests_unavailable' (0103 not applied) will not fix itself.
    retry: false,
  });
  const ok = enabled && q.isSuccess;

  useEffect(() => {
    if (!ok) return;
    return subscribeToLiveGuests(liveId, (row) => {
      const list = qc.getQueryData<LiveGuest[]>(liveKeys.guests(liveId)) ?? [];
      if (list.some((g) => g.user_id === row.user_id)) {
        qc.setQueryData<LiveGuest[]>(liveKeys.guests(liveId), (old) =>
          old?.map((g) => (g.user_id === row.user_id ? { ...g, ...row } : g)),
        );
      } else {
        void qc.invalidateQueries({ queryKey: liveKeys.guests(liveId) });
      }
    });
  }, [liveId, ok, qc]);

  return q;
}

// Live chat: the recent tail, then realtime inserts. Rows arrive without the
// author, who is looked up (and cached) before the line is shown. Lines from
// people this viewer has hidden or blocked are dropped as they arrive.
// The chat after asking the server again. Lines this phone had before asking
// (`had`) that the server no longer has were taken back while we were not
// listening; only within the stretch it answered for, as it sends the tail.
export function mergeLiveComments(list: LiveComment[], rows: LiveComment[], had: ReadonlySet<string>): LiveComment[] {
  const onServer = new Set(rows.map((c) => c.id));
  const from = rows.length ? Date.parse(rows[0].created_at) : -Infinity;
  const kept = list.filter((c) => onServer.has(c.id) || !had.has(c.id) || Date.parse(c.created_at) < from);
  const shown = new Set(kept.map((c) => c.id));
  const missed = rows.filter((c) => !shown.has(c.id));
  if (!missed.length) return kept.length === list.length ? list : kept;
  return [...kept, ...missed].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at)).slice(-MAX_COMMENTS_SHOWN);
}

export function useLiveComments(liveId: Uuid, enabled: boolean, hidden: ReadonlySet<string>) {
  const lookup = useProfileLookup();
  const [comments, setComments] = useState<LiveComment[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const hiddenRef = useRef(hidden);
  useEffect(() => {
    hiddenRef.current = hidden;
  }, [hidden]);
  // Taken back: an answer already on its way must not bring it back.
  const gone = useRef(new Set<string>());

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const seen = new Set<string>();
    const add = (c: LiveComment) => {
      if (seen.has(c.id) || gone.current.has(c.id) || (c.user && hiddenRef.current.has(c.user.id))) return;
      seen.add(c.id);
      setComments((list) => [...list, c].slice(-MAX_COMMENTS_SHOWN));
    };

    const sync = () => {
      const had = new Set(seen);
      return fetchLiveComments(liveId).then((all) => {
        if (!active) return;
        const rows = all.filter((c) => !gone.current.has(c.id) && !(c.user && hiddenRef.current.has(c.user.id)));
        rows.forEach((c) => seen.add(c.id));
        setComments((list) => mergeLiveComments(list, rows, had));
        setFailed(false);
        setLoading(false);
      });
    };
    sync().catch(() => {
      if (!active) return;
      setFailed(true);
      setLoading(false);
    });
    // Back from another app, or from no internet: catch up on what was sent
    // and, above all, on what the host took back.
    const again = () => void sync().catch(() => {});
    const app = AppState.addEventListener('change', (s) => {
      if (s === 'active') again();
    });

    const unsub = subscribeToLiveComments(liveId, (row) => {
      void lookup(row.user_id).then((user) => {
        if (!active) return;
        add({
          id: row.id,
          text: row.text,
          created_at: row.created_at,
          media_url: row.media_url,
          media_kind: row.media_kind,
          media_name: row.media_name,
          media_size: row.media_size,
          media_mime: row.media_mime,
          user: user ?? { id: row.user_id, name: null, handle: null, avatar_url: null } });
      });
    }, (id) => {
      gone.current.add(id);
      if (active) setComments((list) => (list.some((c) => c.id === id) ? list.filter((c) => c.id !== id) : list));
    }, again);
    return () => {
      active = false;
      app.remove();
      unsub();
    };
  }, [liveId, enabled, lookup]);

  const remove = useCallback((id: string) => {
    gone.current.add(id);
    setComments((list) => list.filter((c) => c.id !== id));
  }, []);
  // Someone hidden or blocked just now disappears from what is already shown.
  const visible = useMemo(
    () => (hidden.size ? comments.filter((c) => !c.user || !hidden.has(c.user.id)) : comments),
    [comments, hidden],
  );

  return { comments: visible, loading, failed, remove };
}

// The host's heartbeat (0126): every 30 s while the stream is live, at once
// when the room opens, and again whenever the app comes back to the
// foreground. Without it the server ends the live after 90 s of silence, so a
// host whose app was killed does not leave a 'live' row behind forever. If the
// server says the stream already ended (swept while the app was away), the
// room is switched to its ended state; realtime usually says so too, but the
// subscription may have dropped while backgrounded.
export const HEARTBEAT_MS = 30_000;
export function useHostHeartbeat(liveId: Uuid, enabled: boolean) {
  const qc = useQueryClient();
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const beat = () => {
      void liveHeartbeat(liveId).then((status) => {
        if (!active || !status || status === 'live') return;
        qc.setQueryData<LiveStream | null>(liveKeys.stream(liveId), (old) =>
          old && old.status === 'live'
            ? { ...old, status, ended_at: old.ended_at ?? new Date().toISOString() }
            : old,
        );
        void qc.invalidateQueries({ queryKey: liveKeys.stream(liveId) });
      });
    };
    beat();
    const timer = setInterval(beat, HEARTBEAT_MS);
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') beat();
    });
    return () => {
      active = false;
      clearInterval(timer);
      sub.remove();
    };
  }, [liveId, enabled, qc]);
}

// Seconds since the stream started, ticking once a second. Its own hook so
// only the badge that shows it re-renders every second.
export function useElapsed(startedAt: string | null | undefined, running: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [running]);
  if (!startedAt) return 0;
  return Math.max(0, Math.floor((now - new Date(startedAt).getTime()) / 1000));
}
