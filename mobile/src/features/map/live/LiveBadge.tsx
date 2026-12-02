import { StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui';

import { LIVE_RED } from '../AvatarMarker';

// The red "Live · 42 min left" pill on a friend's card and list row.
export function LiveBadge({ text }: { text: string }) {
  return (
    <View style={styles.pill} accessibilityRole="text" accessibilityLabel={text}>
      <View style={styles.dot} />
      <AppText variant="small" style={styles.text} numberOfLines={1}>
        {text}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  pill: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 10,
    backgroundColor: LIVE_RED,
    marginTop: 3,
    maxWidth: '100%',
  },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: '#fff' },
  text: { color: '#fff', fontWeight: '800', flexShrink: 1 },
});
