import { Redirect, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { z } from 'zod';

const Uuid = z.uuid();

// https://flyp-sa.com/u/<userId> (and flyp://u/<userId>) is the shared
// profile link (profileLink in api/discover.ts). Forwarded to the profile route.
// With ?h=<highlightId> it is a shared highlight / voice clip (clipLink): the
// app opens that clip in For You, the website shows the creator's profile.
// (/u/ is already a verified app link, so this needs no native change.)
export default function ShortProfileLink() {
  const { id, h } = useLocalSearchParams<{ id: string; h?: string }>();
  const [at] = useState(() => String(Date.now()));
  if (typeof h === 'string' && Uuid.safeParse(h).success) {
    return <Redirect href={{ pathname: '/', params: { h, at } }} />;
  }
  return <Redirect href={{ pathname: '/user/[id]', params: { id: String(id) } }} />;
}
