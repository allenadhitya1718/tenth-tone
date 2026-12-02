import { Ionicons } from '@expo/vector-icons';
import { type ComponentRef, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  I18nManager,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import {
  POLL_MAX_OPTIONS,
  POLL_MIN_OPTIONS,
  POLL_OPTION_MAX,
  POLL_QUESTION_MAX,
  type PollMeta,
} from '@/api/polls';
import { showAlert } from '@/components/Dialog';
import { useTheme } from '@/providers/ThemeProvider';

type Row = { key: number; text: string };

let rowSeq = 0;
const newRow = (): Row => ({ key: ++rowSeq, text: '' });
const norm = (s: string) => s.trim().replace(/\s+/g, ' ');

// WhatsApp's "Create poll": a question, 2 to 12 options (a new empty row
// appears under the last one as you type), and "Allow multiple answers".
// Empty rows are ignored; two options that read the same are flagged.
export function PollComposer({
  open,
  onClose,
  onSend,
}: {
  open: boolean;
  onClose: () => void;
  onSend: (poll: PollMeta) => void;
}) {
  // Mounted only while open, so every poll starts from an empty form.
  return open ? <PollForm onClose={onClose} onSend={onSend} /> : null;
}

function PollForm({ onClose, onSend }: { onClose: () => void; onSend: (poll: PollMeta) => void }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const [question, setQuestion] = useState('');
  const [rows, setRows] = useState<Row[]>(() => [newRow(), newRow()]);
  const [multi, setMulti] = useState(false);
  const inputs = useRef(new Map<number, ComponentRef<typeof TextInput> | null>());
  const focusKey = useRef<number | null>(null);

  useEffect(() => {
    if (focusKey.current == null) return;
    const k = focusKey.current;
    focusKey.current = null;
    setTimeout(() => inputs.current.get(k)?.focus(), 50);
  }, [rows]);

  const filled = useMemo(() => rows.map((r) => norm(r.text)).filter(Boolean), [rows]);
  const dupKeys = useMemo(() => {
    const seen = new Map<string, number>();
    const dups = new Set<number>();
    for (const r of rows) {
      const k = norm(r.text).toLowerCase();
      if (!k) continue;
      if (seen.has(k)) dups.add(r.key);
      else seen.set(k, r.key);
    }
    return dups;
  }, [rows]);

  const q = norm(question);
  const problem = !q
    ? t('attach.polls.needQuestion')
    : filled.length < POLL_MIN_OPTIONS
      ? t('attach.polls.needOptions')
      : dupKeys.size
        ? t('attach.polls.duplicate')
        : null;
  const dirty = !!q || filled.length > 0;

  const setRowText = (key: number, text: string) => {
    setRows((list) => {
      const next = list.map((r) => (r.key === key ? { ...r, text } : r));
      // Typing in the last row opens the next one, up to 12 (WhatsApp).
      const last = next[next.length - 1];
      if (last.key === key && text.trim() && next.length < POLL_MAX_OPTIONS) next.push(newRow());
      return next;
    });
  };

  const removeRow = (key: number) => {
    setRows((list) => (list.length <= POLL_MIN_OPTIONS ? list.map((r) => (r.key === key ? { ...r, text: '' } : r)) : list.filter((r) => r.key !== key)));
  };

  const addRow = () => {
    if (rows.length >= POLL_MAX_OPTIONS) return;
    const r = newRow();
    focusKey.current = r.key;
    setRows((list) => [...list, r]);
  };

  const close = () => {
    if (!dirty) {
      onClose();
      return;
    }
    showAlert(t('attach.polls.discardTitle'), undefined, [
      { text: t('attach.polls.keepEditing'), style: 'cancel' },
      { text: t('attach.polls.discard'), style: 'destructive', onPress: onClose },
    ]);
  };

  const send = () => {
    if (problem) return;
    onSend({ question: q, options: filled, multi });
    onClose();
  };

  const align = { textAlign: I18nManager.isRTL ? 'right' : 'left' } as const;
  const canAdd = rows.length < POLL_MAX_OPTIONS && rows.every((r) => norm(r.text));

  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={close}>
      <SafeAreaView style={[styles.fill, { backgroundColor: colors.bg }]} edges={['top', 'bottom']}>
        <View style={[styles.head, { borderBottomColor: colors.border }]}>
          <Pressable onPress={close} hitSlop={10} style={styles.headBtn} accessibilityRole="button" accessibilityLabel={t('common.cancel')}>
            <Ionicons name="close" size={26} color={colors.text} />
          </Pressable>
          <Text style={[styles.title, { color: colors.text }]} accessibilityRole="header">
            {t('attach.polls.create')}
          </Text>
          <Pressable
            onPress={send}
            disabled={!!problem}
            hitSlop={10}
            style={[styles.send, { backgroundColor: problem ? colors.bg3 : colors.primary }]}
            accessibilityRole="button"
            accessibilityLabel={t('attach.polls.send')}
            accessibilityState={{ disabled: !!problem }}
            accessibilityHint={problem ?? undefined}
          >
            <Ionicons
              name="send"
              size={18}
              color={problem ? colors.muted : colors.onPrimary}
              style={I18nManager.isRTL ? styles.flip : undefined}
            />
          </Pressable>
        </View>

        <KeyboardAvoidingView style={styles.fill} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
            <Text style={[styles.label, { color: colors.muted }]}>{t('attach.polls.question')}</Text>
            <View style={[styles.field, { backgroundColor: colors.bg2 }]}>
              <TextInput
                value={question}
                onChangeText={setQuestion}
                placeholder={t('attach.polls.questionPlaceholder')}
                placeholderTextColor={colors.muted}
                maxLength={POLL_QUESTION_MAX}
                multiline
                autoFocus
                style={[styles.input, styles.questionInput, align, { color: colors.text }]}
                accessibilityLabel={t('attach.polls.question')}
              />
              {question.length > POLL_QUESTION_MAX - 40 ? (
                <Text style={[styles.counter, { color: colors.muted }]}>
                  {question.length}/{POLL_QUESTION_MAX}
                </Text>
              ) : null}
            </View>

            <Text style={[styles.label, { color: colors.muted }]}>{t('attach.polls.options')}</Text>
            {rows.map((r, i) => {
              const dup = dupKeys.has(r.key);
              const removable = rows.length > POLL_MIN_OPTIONS || !!r.text;
              return (
                <View key={r.key}>
                  <View style={[styles.field, styles.optionField, { backgroundColor: colors.bg2, borderColor: dup ? colors.danger : 'transparent' }]}>
                    <TextInput
                      ref={(el) => {
                        inputs.current.set(r.key, el);
                      }}
                      value={r.text}
                      onChangeText={(v) => setRowText(r.key, v)}
                      placeholder={t('attach.polls.optionPlaceholder', { n: i + 1 })}
                      placeholderTextColor={colors.muted}
                      maxLength={POLL_OPTION_MAX}
                      returnKeyType={i < rows.length - 1 ? 'next' : 'done'}
                      onSubmitEditing={() => inputs.current.get(rows[i + 1]?.key ?? -1)?.focus()}
                      blurOnSubmit={i >= rows.length - 1}
                      style={[styles.input, styles.optionInput, align, { color: colors.text }]}
                      accessibilityLabel={t('attach.polls.optionPlaceholder', { n: i + 1 })}
                    />
                    {removable ? (
                      <Pressable
                        onPress={() => removeRow(r.key)}
                        hitSlop={8}
                        style={styles.remove}
                        accessibilityRole="button"
                        accessibilityLabel={t('attach.polls.removeOption', { n: i + 1 })}
                      >
                        <Ionicons name="close-circle" size={20} color={colors.muted} />
                      </Pressable>
                    ) : null}
                  </View>
                  {dup ? (
                    <Text style={[styles.error, { color: colors.danger }]} accessibilityRole="alert">
                      {t('attach.polls.duplicate')}
                    </Text>
                  ) : null}
                </View>
              );
            })}
            {canAdd ? (
              <Pressable onPress={addRow} style={styles.add} accessibilityRole="button">
                <Ionicons name="add-circle-outline" size={22} color={colors.primary} />
                <Text style={[styles.addText, { color: colors.primary }]}>{t('attach.polls.addOption')}</Text>
              </Pressable>
            ) : rows.length >= POLL_MAX_OPTIONS ? (
              <Text style={[styles.note, { color: colors.muted }]}>{t('attach.polls.maxOptions', { n: POLL_MAX_OPTIONS })}</Text>
            ) : null}

            <View style={[styles.switchRow, { borderTopColor: colors.border }]}>
              <View style={styles.switchText}>
                <Text style={[styles.switchTitle, { color: colors.text }]}>{t('attach.polls.allowMultiple')}</Text>
                <Text style={[styles.switchSub, { color: colors.muted }]}>
                  {multi ? t('attach.polls.multipleOn') : t('attach.polls.multipleOff')}
                </Text>
              </View>
              <Switch
                value={multi}
                onValueChange={setMulti}
                trackColor={{ true: colors.primary, false: colors.bg3 }}
                accessibilityLabel={t('attach.polls.allowMultiple')}
              />
            </View>

            {problem && dirty ? <Text style={[styles.note, { color: colors.muted }]}>{problem}</Text> : null}
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: 17, fontWeight: '700' },
  send: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  flip: { transform: [{ scaleX: -1 }] },
  body: { padding: 16, paddingBottom: 40, gap: 8 },
  label: { fontSize: 13, fontWeight: '700', marginTop: 8, textAlign: 'left' },
  field: { borderRadius: 12, paddingHorizontal: 12 },
  optionField: { flexDirection: 'row', alignItems: 'center', borderWidth: 1.5 },
  input: { fontSize: 16, writingDirection: 'auto' },
  questionInput: { minHeight: 52, paddingVertical: 12 },
  optionInput: { flex: 1, minHeight: 48, paddingVertical: 10 },
  counter: { fontSize: 12, alignSelf: 'flex-end', paddingBottom: 6 },
  remove: { width: 36, height: 44, alignItems: 'center', justifyContent: 'center' },
  error: { fontSize: 12.5, marginTop: 3, marginStart: 4, textAlign: 'left' },
  add: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, paddingHorizontal: 4 },
  addText: { fontSize: 15, fontWeight: '600' },
  note: { fontSize: 13, lineHeight: 18, textAlign: 'left', paddingHorizontal: 4 },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginTop: 12,
    paddingTop: 14,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  switchText: { flex: 1, gap: 2 },
  switchTitle: { fontSize: 16, fontWeight: '600', textAlign: 'left' },
  switchSub: { fontSize: 13, textAlign: 'left' },
});
