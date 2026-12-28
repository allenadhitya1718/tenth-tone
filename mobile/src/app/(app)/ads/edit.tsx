import { useLocalSearchParams } from 'expo-router';
import { z } from 'zod';

import { AdEditor } from '@/features/ads/AdEditor';

// ?id= edits one of your ads; ?clip= starts a new one for that clip.
const Params = z.object({ id: z.uuid().optional(), clip: z.uuid().optional() });

export default function Route() {
  const parsed = Params.safeParse(useLocalSearchParams());
  const p = parsed.success ? parsed.data : {};
  return <AdEditor id={p.id} clipId={p.clip} />;
}
