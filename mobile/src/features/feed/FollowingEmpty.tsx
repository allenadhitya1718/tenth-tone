import { Ionicons } from '@expo/vector-icons';
import { useQuery } from '@tanstack/react-query';
import { Image } from 'expo-image';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { discoverKeys, fetchSuggestedProfiles } from '@/api/discover';
import { Button } from '@/components/ui';
import { FollowButton } from '@/features/discover/FollowButton';
import { go, userPath } from '@/features/discover/nav';

import './strings';

const SUGGESTED = 6;

// Home → Following with nothing to show. Says why (you follow nobody, or the
// people you follow have posted nothing yet), suggests people to follow
// right here, and offers For You so the screen is never a dead end.
export function FollowingEmpty({
  height,
  followsSomeone,
  topInset,
  onOpenForYou,
}: {
  height: number;
  followsSomeone: boolean;
  /** Room for the tabs (and the live row) drawn over the top. */
  topInset: number;
  onOpenForYou?: () => void;
}) {
  const { t } = useTranslation();
  const people = useQuery({
    queryKey: discoverKeys.suggestedProfiles(SUGGESTED),
    queryFn: () => fetchSuggestedProfiles(SUGGESTED),
    staleTime: 5 * 60_000,
  });
  const list = people.data ?? [];

  return (
    <ScrollView style={{ height, backgroundColor: '#000' }} contentContainerStyle={[styles.content, { paddingTop: topInset }]}>
      <Ionicons name={followsSomeone ? 'mic-outline' : 'people-outline'} size={46} color="#fff" />
      <Text style={styles.title}>{t(followsSomeone ? 'homeFeed.quietTitle' : 'homeFeed.noneTitle')}</Text>
      <Text style={styles.body}>{t(followsSomeone ? 'homeFeed.quietBody' : 'homeFeed.noneBody')}</Text>

      {list.length ? (
        <View style={styles.card}>
          <Text style={styles.cardTitle}>{t('homeFeed.suggested')}</Text>
          {list.map((p) => {
            const name = p.name || p.handle || t('homeFeed.someone');
            return (
              <View key={p.id} style={styles.person}>
                <Pressable onPress={() => go(userPath(p.id))} style={styles.who} accessibilityRole="link" accessibilityLabel={name}>
                  {p.avatar_url ? (
                    <Image source={{ uri: p.avatar_url }} style={styles.avatar} contentFit="cover" />
                  ) : (
                    <View style={[styles.avatar, styles.noPhoto]}>
                      <Text style={styles.initial}>{name.trim().charAt(0).toUpperCase()}</Text>
                    </View>
                  )}
                  <View style={styles.names}>
                    <Text style={styles.name} numberOfLines={1}>
                      {name}
                    </Text>
                    {p.handle ? (
                      <Text style={styles.handle} numberOfLines={1}>
                        @{p.handle}
                      </Text>
                    ) : null}
                  </View>
                </Pressable>
                <FollowButton userId={p.id} name={name} />
              </View>
            );
          })}
        </View>
      ) : null}

      <View style={styles.actions}>
        {onOpenForYou ? <Button title={t('homeFeed.toForYou')} onPress={onOpenForYou} style={styles.btn} /> : null}
        <Button title={t('homeFeed.findPeople')} variant="secondary" onPress={() => router.navigate('/discover')} style={styles.btn} />
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { alignItems: 'center', gap: 12, paddingHorizontal: 20, paddingBottom: 40 },
  title: { color: '#fff', fontSize: 20, fontWeight: '800', textAlign: 'center' },
  body: { color: 'rgba(255,255,255,0.8)', fontSize: 14.5, lineHeight: 21, textAlign: 'center', maxWidth: 340 },
  card: { alignSelf: 'stretch', marginTop: 8, padding: 14, gap: 12, borderRadius: 18, backgroundColor: 'rgba(255,255,255,0.08)' },
  cardTitle: { color: '#fff', fontSize: 15, fontWeight: '800' },
  person: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  who: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10 },
  avatar: { width: 44, height: 44, borderRadius: 22, backgroundColor: '#121c4a' },
  noPhoto: { alignItems: 'center', justifyContent: 'center', backgroundColor: '#1E56D6' },
  initial: { color: '#fff', fontSize: 18, fontWeight: '800' },
  names: { flex: 1 },
  name: { color: '#fff', fontSize: 14.5, fontWeight: '700', textAlign: 'left' },
  handle: { color: 'rgba(255,255,255,0.65)', fontSize: 12.5, textAlign: 'left' },
  actions: { alignSelf: 'stretch', gap: 10, marginTop: 8 },
  btn: { alignSelf: 'stretch' },
});
