import type { QueryClient } from '@tanstack/react-query';

import type { LiveHighlight } from '@/api/highlights';

// A highlight sits in several caches at once: For You, profiles, Saved,
// Reposts, the Following reposts and a pinned clip. A like, save, repost or
// comment changes its counters everywhere it is drawn, without a refetch
// (that would reshuffle the feed under the viewer).
type Shape = LiveHighlight | { highlight?: LiveHighlight | null; h?: LiveHighlight } | unknown;

function isHighlight(x: unknown): x is LiveHighlight {
  return !!x && typeof x === 'object' && 'audio_url' in x && 'host_id' in x && 'id' in x;
}

function patchOne(x: Shape, id: string, fn: (h: LiveHighlight) => LiveHighlight): Shape {
  if (isHighlight(x)) return x.id === id ? fn(x) : x;
  if (x && typeof x === 'object') {
    const o = x as { highlight?: unknown; h?: unknown };
    if (isHighlight(o.highlight) && o.highlight.id === id) return { ...o, highlight: fn(o.highlight) };
    if (isHighlight(o.h) && o.h.id === id) return { ...o, h: fn(o.h) };
  }
  return x;
}

export function patchHighlightEverywhere(qc: QueryClient, id: string, fn: (h: LiveHighlight) => LiveHighlight) {
  for (const prefix of [['highlights'], ['reposts'], ['feed-pin']]) {
    qc.setQueriesData<unknown>({ queryKey: prefix }, (data: unknown) => {
      if (Array.isArray(data)) return data.map((x) => patchOne(x, id, fn));
      if (data instanceof Set || data == null) return data;
      return patchOne(data, id, fn);
    });
  }
}

/** Adds `delta` to one counter, only where the counter exists (after its
 *  migration). */
export function bumpHighlightCount(
  qc: QueryClient,
  id: string,
  field: 'likes_count' | 'comments_count' | 'saves_count' | 'reposts_count',
  delta: number,
) {
  patchHighlightEverywhere(qc, id, (h) => (typeof h[field] === 'number' ? { ...h, [field]: Math.max(0, (h[field] ?? 0) + delta) } : h));
}
