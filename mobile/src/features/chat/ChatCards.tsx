import { Ionicons } from '@expo/vector-icons';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Linking, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import type { ContactMeta, FileMeta } from '@/api/polls';
import { type DialogButton, showAlert } from '@/components/Dialog';
import { showToast } from '@/components/Toast';

import { addToContacts, contactsAvailable, fileExtension, formatBytes, openDocument } from './attachPickers';
import { initial } from './format';

type Tone = { fg: string; sub: string; track: string; accent: string };

// A shared contact (0178), as on WhatsApp: the name and number on a card;
// tapping it offers to call each number, write an email, or add the person
// to your contacts (the system's own form, prefilled).
export const ContactMessage = memo(function ContactMessage({
  contact,
  tone,
  a11yPrefix,
  onLongPress,
}: {
  contact: ContactMeta;
  tone: Tone;
  a11yPrefix: string;
  onLongPress: () => void;
}) {
  const { t } = useTranslation();
  const first = contact.phones[0]?.number ?? contact.emails[0]?.address ?? '';
  const more = contact.phones.length + contact.emails.length - 1;
  const canAdd = contactsAvailable();
  const width = useCardWidth(240);

  const add = () => {
    addToContacts(contact).catch(() => showToast(t('attach.contacts.addFailed'), 'alert-circle'));
  };

  const open = () => {
    const buttons: DialogButton[] = [
      ...contact.phones.slice(0, 4).map((p) => ({
        text: t('attach.contacts.call', { number: p.number }),
        onPress: () => void Linking.openURL(`tel:${p.number.replace(/[^0-9+*#,;]/g, '')}`).catch(() => {}),
      })),
      ...contact.emails.slice(0, 2).map((e) => ({
        text: t('attach.contacts.email', { address: e.address }),
        onPress: () => void Linking.openURL(`mailto:${e.address}`).catch(() => {}),
      })),
      ...(canAdd ? [{ text: t('attach.contacts.add'), onPress: add }] : []),
      { text: t('common.cancel'), style: 'cancel' as const },
    ];
    showAlert(contact.name, undefined, buttons);
  };

  return (
    <Pressable
      onPress={open}
      onLongPress={onLongPress}
      delayLongPress={300}
      style={[styles.card, { width }]}
      accessibilityRole="button"
      accessibilityLabel={[a11yPrefix, t('attach.contacts.a11y', { name: contact.name }), first].filter(Boolean).join(', ')}
      accessibilityHint={t('attach.contacts.hint')}
    >
      <View style={styles.row}>
        <View style={[styles.avatar, { backgroundColor: tone.track }]}>
          <Text style={[styles.initial, { color: tone.fg }]}>{initial(contact.name)}</Text>
        </View>
        <View style={styles.body}>
          <Text style={[styles.name, { color: tone.fg }]} numberOfLines={2}>
            {contact.name}
          </Text>
          {first ? (
            <Text style={[styles.sub, { color: tone.sub }]} numberOfLines={1}>
              {first}
              {more > 0 ? `  ${t('attach.contacts.more', { count: more })}` : ''}
            </Text>
          ) : null}
        </View>
      </View>
      <View style={[styles.action, { borderTopColor: tone.track }]}>
        <Text style={[styles.actionText, { color: tone.accent }]}>
          {canAdd ? t('attach.contacts.add') : contact.phones.length ? t('attach.contacts.callShort') : t('attach.contacts.view')}
        </Text>
      </View>
    </Pressable>
  );
});

const FILE_LOOK: Record<string, { icon: keyof typeof Ionicons.glyphMap; color: string }> = {
  pdf: { icon: 'document-text', color: '#E5484D' },
  doc: { icon: 'document-text', color: '#2F6FEB' },
  docx: { icon: 'document-text', color: '#2F6FEB' },
  xls: { icon: 'grid', color: '#1F9D55' },
  xlsx: { icon: 'grid', color: '#1F9D55' },
  ppt: { icon: 'easel', color: '#F07C1B' },
  pptx: { icon: 'easel', color: '#F07C1B' },
  txt: { icon: 'reader', color: '#6B7280' },
  zip: { icon: 'file-tray-full', color: '#8B5CF6' },
};
const AUDIO_LOOK = { icon: 'musical-notes' as const, color: '#DB2777' };
const OTHER_LOOK = { icon: 'document' as const, color: '#6B7280' };

// A document (0178): an icon for its kind, the file name, its type and size.
// Tapping opens it (downloaded once into the cache, then the system viewer).
export const DocumentMessage = memo(function DocumentMessage({
  file,
  url,
  pending,
  cacheKey,
  tone,
  a11yPrefix,
  onLongPress,
}: {
  file: FileMeta;
  url: string | null;
  pending: boolean;
  cacheKey: string;
  tone: Tone;
  a11yPrefix: string;
  onLongPress: () => void;
}) {
  const { t, i18n } = useTranslation();
  const [opening, setOpening] = useState(false);
  const width = useCardWidth(250);
  const ext = fileExtension(file.name);
  const audio = file.mime.startsWith('audio/') || ['mp3', 'm4a', 'aac', 'wav', 'ogg', 'oga', 'opus', 'flac', 'amr'].includes(ext);
  const look = FILE_LOOK[ext] ?? (audio ? AUDIO_LOOK : OTHER_LOOK);
  const size = file.size > 1 ? formatBytes(file.size, i18n.language) : '';
  const detail = [ext.toUpperCase(), size].filter(Boolean).join(' · ');

  const open = async () => {
    if (!url || pending || opening) return;
    setOpening(true);
    try {
      await openDocument(url, file, cacheKey);
    } catch {
      showToast(t('attach.docs.openFailed'), 'alert-circle');
    } finally {
      setOpening(false);
    }
  };

  return (
    <Pressable
      onPress={() => void open()}
      onLongPress={onLongPress}
      delayLongPress={300}
      disabled={pending}
      style={[styles.doc, { width, backgroundColor: tone.track }]}
      accessibilityRole="button"
      accessibilityLabel={[a11yPrefix, t('attach.docs.a11y', { name: file.name }), detail].filter(Boolean).join(', ')}
      accessibilityHint={pending ? undefined : t('attach.docs.hint')}
      accessibilityState={{ busy: opening || pending }}
    >
      <View style={[styles.fileIcon, { backgroundColor: look.color }]}>
        <Ionicons name={look.icon} size={22} color="#FFFFFF" />
      </View>
      <View style={styles.body}>
        <Text style={[styles.fileName, { color: tone.fg }]} numberOfLines={2}>
          {file.name}
        </Text>
        <Text style={[styles.sub, { color: tone.sub }]} numberOfLines={1}>
          {pending ? t('attach.docs.uploading') : detail}
        </Text>
      </View>
      {opening || pending ? (
        <ActivityIndicator size="small" color={tone.fg} />
      ) : (
        <Ionicons name="download-outline" size={20} color={tone.sub} />
      )}
    </Pressable>
  );
});

// A card fits inside a bubble that is at most 80% of the screen.
function useCardWidth(max: number) {
  const { width } = useWindowDimensions();
  return Math.min(max, Math.round(width * 0.8) - 26);
}

const styles = StyleSheet.create({
  card: { paddingTop: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingBottom: 8 },
  avatar: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  initial: { fontSize: 18, fontWeight: '800' },
  body: { flex: 1, gap: 2 },
  name: { fontSize: 15.5, fontWeight: '700', textAlign: 'left', writingDirection: 'auto' },
  sub: { fontSize: 12.5, textAlign: 'left' },
  action: { borderTopWidth: StyleSheet.hairlineWidth, paddingVertical: 8, alignItems: 'center' },
  actionText: { fontSize: 14, fontWeight: '700' },
  doc: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 10, borderRadius: 12, marginTop: 2 },
  fileIcon: { width: 42, height: 42, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  fileName: { fontSize: 14.5, fontWeight: '600', textAlign: 'left', writingDirection: 'auto' },
});
