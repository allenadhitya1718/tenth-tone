import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, Share, StyleSheet, Text, View } from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';

import { showToast } from '@/components/Toast';
import { Avatar } from '@/features/discover/parts';
import { BottomSheet } from '@/features/safety/BottomSheet';
import { atHandle } from '@/lib/handle';
import { useTheme } from '@/providers/ThemeProvider';

// The core encoder only (plain JS, no canvas or Node parts).
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { create } = require('qrcode/lib/core/qrcode') as {
  create: (text: string, opts: { errorCorrectionLevel: 'L' | 'M' | 'Q' | 'H' }) => {
    modules: { size: number; get: (row: number, col: number) => number | boolean };
  };
};

type Props = {
  visible: boolean;
  onClose: () => void;
  link: string;
  name: string | null;
  handle: string | null;
  avatar: string | null;
};

// Share profile (client, 3 Dec 2026): one share, the icon at the top of the
// profile, which opens this sheet with a QR code a friend can scan, as on
// TikTok, plus Share link and Copy link.
export function ProfileQrSheet({ visible, onClose, link, name, handle, avatar }: Props) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const shown = name || (handle ? atHandle(handle) : '');

  const share = () => {
    const who = name && handle ? t('profile.shareText', { name, handle: atHandle(handle) }) : shown;
    void Share.share({ message: who ? `${who}\n${link}` : link });
  };
  const copy = async () => {
    await Clipboard.setStringAsync(link).catch(() => {});
    showToast(t('profile.linkCopied'));
  };

  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <View style={styles.body}>
        <View style={styles.card}>
          <View style={styles.who}>
            <Avatar uri={avatar} name={shown} size={48} />
            <View style={{ flexShrink: 1 }}>
              {name ? (
                <Text style={styles.name} numberOfLines={1}>
                  {name}
                </Text>
              ) : null}
              {handle ? (
                <Text style={styles.handle} numberOfLines={1}>
                  {atHandle(handle)}
                </Text>
              ) : null}
            </View>
          </View>
          <QrCode value={link} size={220} />
          <Text style={styles.scanHint}>{t('profile.qrHint')}</Text>
        </View>

        <View style={styles.actions}>
          <SheetAction icon="arrow-redo-outline" label={t('profile.shareLink')} onPress={share} color={colors.text} bg={colors.bg2} />
          <SheetAction icon="link-outline" label={t('profile.copyLink')} onPress={() => void copy()} color={colors.text} bg={colors.bg2} />
        </View>
      </View>
    </BottomSheet>
  );
}

// Black modules on white, with the 4-module quiet zone scanners need, so it
// scans in dark mode too.
function QrCode({ value, size }: { value: string; size: number }) {
  const { path, count } = useMemo(() => {
    const m = create(value, { errorCorrectionLevel: 'M' }).modules;
    let d = '';
    for (let r = 0; r < m.size; r++) {
      for (let c = 0; c < m.size; c++) {
        if (m.get(r, c)) d += `M${c + 4} ${r + 4}h1v1h-1z`;
      }
    }
    return { path: d, count: m.size + 8 };
  }, [value]);
  return (
    <Svg width={size} height={size} viewBox={`0 0 ${count} ${count}`} accessibilityLabel="QR code">
      <Rect x={0} y={0} width={count} height={count} fill="#fff" />
      <Path d={path} fill="#000" />
    </Svg>
  );
}

function SheetAction({
  icon,
  label,
  onPress,
  color,
  bg,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  onPress: () => void;
  color: string;
  bg: string;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [styles.action, { backgroundColor: bg }, pressed && { opacity: 0.7 }]}
    >
      <Ionicons name={icon} size={22} color={color} />
      <Text style={[styles.actionText, { color }]} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // Starts below the sheet's own close button so the white card never hides it.
  body: { paddingHorizontal: 20, paddingTop: 36, paddingBottom: 8, gap: 16, alignItems: 'stretch' },
  card: { backgroundColor: '#fff', borderRadius: 20, padding: 18, alignItems: 'center', gap: 14 },
  who: { flexDirection: 'row', alignItems: 'center', gap: 12, alignSelf: 'stretch' },
  name: { color: '#111', fontSize: 17, fontWeight: '800' },
  handle: { color: '#555', fontSize: 14 },
  scanHint: { color: '#555', fontSize: 13, textAlign: 'center' },
  actions: { flexDirection: 'row', gap: 12 },
  action: { flex: 1, minHeight: 52, borderRadius: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  actionText: { fontSize: 15, fontWeight: '700' },
});
