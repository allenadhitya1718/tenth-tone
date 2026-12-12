import { Ionicons } from '@expo/vector-icons';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, AccessibilityInfo, Pressable, StyleSheet, Text, View } from 'react-native';

import { type ChatInfo, chatKeys, DISAPPEARING_MODES, type DisappearingMode, setChatDisappearing } from '@/api/chat';
import { showAlert } from '@/components/Dialog';
import { showToast } from '@/components/Toast';
import { BottomSheet } from '@/features/safety/BottomSheet';
import { useTheme } from '@/providers/ThemeProvider';

import { disappearingLabel } from './format';

// 0181: WhatsApp's "Disappearing messages" choice, as a sheet. One tap on a
// row saves it (the server writes the "X turned on ..." line everyone sees),
// the sheet closes and a toast says what is now set. A group member who is
// not an admin sees the current setting and why they cannot change it.
export function DisappearingSheet({
  chatId,
  visible,
  current,
  canChange,
  onClose,
}: {
  chatId: string;
  visible: boolean;
  current: DisappearingMode;
  canChange: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const save = useSaveDisappearing(chatId, onClose);

  const pick = (mode: DisappearingMode) => {
    if (!canChange || save.isPending) return;
    if (mode === current) {
      onClose();
      return;
    }
    save.mutate(mode);
  };

  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <View style={styles.head}>
        <View style={[styles.icon, { backgroundColor: colors.primarySoft }]}>
          <Ionicons name="timer-outline" size={26} color={colors.primary} />
        </View>
        <Text style={[styles.title, { color: colors.text }]} accessibilityRole="header">
          {t('chatDisappear.title')}
        </Text>
        <Text style={[styles.body, { color: colors.muted }]}>{t('chatDisappear.body')}</Text>
      </View>
      {DISAPPEARING_MODES.map((mode) => {
        const on = mode === current;
        const busy = save.isPending && save.variables === mode;
        return (
          <Pressable
            key={mode}
            onPress={() => pick(mode)}
            disabled={!canChange || save.isPending}
            style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.bg2 }, !canChange && !on && styles.dim]}
            accessibilityRole="radio"
            accessibilityLabel={disappearingLabel(mode, t)}
            accessibilityState={{ checked: on, disabled: !canChange, busy }}
          >
            <Text style={[styles.label, { color: colors.text }]}>{disappearingLabel(mode, t)}</Text>
            {busy ? (
              <ActivityIndicator color={colors.primary} />
            ) : (
              <Ionicons
                name={on ? 'radio-button-on' : 'radio-button-off'}
                size={22}
                color={on ? colors.primary : colors.muted}
                accessibilityElementsHidden
                importantForAccessibility="no"
              />
            )}
          </Pressable>
        );
      })}
      <Text style={[styles.note, { color: colors.muted }]}>
        {canChange ? `${t('chatDisappear.seenNote')}\n${t('chatDisappear.swipeTip')}` : t('chatDisappear.adminsOnly')}
      </Text>
    </BottomSheet>
  );
}

// Saves the chat's mode (the sheet and the swipe in the chat both use it):
// the server writes the "X turned on ..." line, and a toast says what is set.
export function useSaveDisappearing(chatId: string, onDone?: () => void) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (mode: DisappearingMode) => setChatDisappearing(chatId, mode),
    onSuccess: (mode) => {
      qc.setQueryData<ChatInfo>(chatKeys.info(chatId), (d) => (d ? { ...d, disappearing: mode } : d));
      void qc.invalidateQueries({ queryKey: chatKeys.info(chatId) });
      onDone?.();
      const msg = mode === 'off' ? t('chatDisappear.savedOff') : t('chatDisappear.savedOn', { mode: disappearingLabel(mode, t) });
      showToast(msg, mode === 'off' ? 'timer-outline' : 'timer');
      AccessibilityInfo.announceForAccessibility(msg);
    },
    onError: (e) => showAlert(t(disappearingErrorKey(e))),
  });
}

export function disappearingErrorKey(e: unknown): string {
  const msg = String((e as { message?: string } | null)?.message ?? '');
  if (/not_admin/.test(msg)) return 'chatDisappear.notAdmin';
  if (/not_accepted/.test(msg)) return 'chatDisappear.notAccepted';
  if (/blocked|not_member/.test(msg)) return 'chatDisappear.blocked';
  if (/set_chat_disappearing|PGRST202|42883/.test(msg) || (e as { code?: string } | null)?.code === 'PGRST202') {
    return 'chatDisappear.unavailable';
  }
  return 'chatDisappear.failed';
}

const styles = StyleSheet.create({
  head: { alignItems: 'center', paddingHorizontal: 24, paddingTop: 6, paddingBottom: 10, gap: 6 },
  icon: { width: 52, height: 52, borderRadius: 26, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: 18, fontWeight: '800', textAlign: 'center' },
  body: { fontSize: 14, textAlign: 'center', lineHeight: 19 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 22, minHeight: 54 },
  label: { flex: 1, fontSize: 16, fontWeight: '500', textAlign: 'left' },
  dim: { opacity: 0.45 },
  note: { fontSize: 12.5, textAlign: 'center', paddingHorizontal: 24, paddingTop: 8, paddingBottom: 4, lineHeight: 17 },
});
