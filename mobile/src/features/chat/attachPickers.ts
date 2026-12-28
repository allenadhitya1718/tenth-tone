// The native pickers behind Contact and Document in the "+" sheet (0178).
//
// expo-contacts and expo-document-picker are in package.json, but an app
// built before they were added has no native side for them, and both look
// their native module up AS SOON AS THEY ARE IMPORTED (requireNativeModule
// throws). So they are only imported inside the functions below, after
// checking that the native module is in this build; the sheet hides the two
// entries when it is not (contactsAvailable / documentsAvailable).
import { requireOptionalNativeModule } from 'expo';

import type { MessageMeta } from '@/api/chat';
import type { ContactEmail, ContactPhone } from '@/api/polls';
import { DOCUMENT_MAX_BYTES } from '@/api/polls';
import type { LocalMedia } from '@/api/upload';

let contactsNative: boolean | null = null;
let documentsNative: boolean | null = null;

// expo-contacts (SDK 58) registers 'ExpoContactsNext' for the API used here.
export function contactsAvailable(): boolean {
  if (contactsNative === null) {
    try {
      contactsNative = !!requireOptionalNativeModule('ExpoContactsNext');
    } catch {
      contactsNative = false;
    }
  }
  return contactsNative;
}

export function documentsAvailable(): boolean {
  if (documentsNative === null) {
    try {
      documentsNative = !!requireOptionalNativeModule('ExpoDocumentPicker');
    } catch {
      documentsNative = false;
    }
  }
  return documentsNative;
}

// ---------- Contact ----------

export type PickedContact = { name: string; phones: ContactPhone[]; emails: ContactEmail[] };

export class PickerError extends Error {
  constructor(public code: 'contacts_denied' | 'contact_empty' | 'unavailable' | 'file_too_large' | 'file_type') {
    super(code);
  }
}

// Opens the system contact picker; null when cancelled. Reading the picked
// contact's numbers needs contacts access on both platforms, so access is
// asked for only if the first read is refused.
export async function pickContact(): Promise<PickedContact | null> {
  if (!contactsAvailable()) throw new PickerError('unavailable');
  const Contacts = await import('expo-contacts');
  const contact = await Contacts.Contact.presentPicker();
  if (!contact) return null;

  const read = async () => {
    const [name, phones, emails] = await Promise.all([
      contact.getFullName().catch(() => ''),
      contact.getPhones(),
      contact.getEmails().catch(() => []),
    ]);
    return { name, phones, emails };
  };
  let details: Awaited<ReturnType<typeof read>>;
  try {
    details = await read();
  } catch {
    const perm = await Contacts.requestPermissionsAsync();
    if (!perm.granted) throw new PickerError('contacts_denied');
    details = await read();
  }

  const phones = (details.phones ?? [])
    .map((p) => ({ number: (p.number ?? '').trim(), label: p.label?.trim() || undefined }))
    .filter((p) => p.number && /^[0-9+()#*.,;/ -]+$/.test(p.number))
    .slice(0, 20);
  const emails = (details.emails ?? [])
    .map((e) => ({ address: (e.address ?? '').trim(), label: e.label?.trim() || undefined }))
    .filter((e) => e.address.includes('@'))
    .slice(0, 20);
  const name = (details.name || '').trim() || phones[0]?.number || emails[0]?.address || '';
  if (!name || (!phones.length && !emails.length)) throw new PickerError('contact_empty');
  return { name: name.slice(0, 200), phones, emails };
}

export function contactMeta(c: PickedContact): MessageMeta {
  return { name: c.name, phones: c.phones, emails: c.emails };
}

// "Add to contacts" on a received card: the system's own new-contact form,
// prefilled. Resolves false when the module is not in this build.
export async function addToContacts(c: PickedContact): Promise<boolean> {
  if (!contactsAvailable()) return false;
  const Contacts = await import('expo-contacts');
  const [given, ...rest] = c.name.split(/\s+/);
  await Contacts.Contact.presentCreateForm({
    givenName: given || c.name,
    familyName: rest.join(' ') || undefined,
    phones: c.phones.map((p) => ({ number: p.number, label: p.label || 'mobile' })),
    emails: c.emails.map((e) => ({ address: e.address, label: e.label || 'home' })),
  });
  return true;
}

// ---------- Document ----------

// What the picker offers, and what the server accepts (0178
// guard_message_meta): documents, spreadsheets, slides, text, zip, audio.
export const DOCUMENT_TYPES = [
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'text/plain',
  'application/zip',
  'application/x-zip-compressed',
  'audio/*',
];

const DOCUMENT_EXTENSIONS = new Set([
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'zip',
  'mp3', 'm4a', 'aac', 'wav', 'ogg', 'oga', 'opus', 'flac', 'amr', '3gp', 'caf', 'weba',
]);

const MIME_BY_EXT: Record<string, string> = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  txt: 'text/plain',
  zip: 'application/zip',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  opus: 'audio/ogg',
  flac: 'audio/flac',
  amr: 'audio/amr',
};

export function fileExtension(name: string): string {
  const m = /\.([A-Za-z0-9]{1,5})$/.exec(name);
  return m ? m[1].toLowerCase() : '';
}

export type PickedDocument = { media: LocalMedia; meta: { name: string; size: number; mime: string } };

// Opens the system file picker; null when cancelled. Refuses (PickerError)
// a file over 25 MB or of a type the server will not take, before any upload.
export async function pickDocument(): Promise<PickedDocument | null> {
  if (!documentsAvailable()) throw new PickerError('unavailable');
  const DocumentPicker = await import('expo-document-picker');
  const res = await DocumentPicker.getDocumentAsync({ type: DOCUMENT_TYPES, copyToCacheDirectory: true, multiple: false });
  if (res.canceled || !res.assets?.[0]) return null;
  const a = res.assets[0];
  const name = (a.name || 'document').trim().slice(-255);
  const ext = fileExtension(name);
  // Android pickers do not always honour the type filter.
  if (!DOCUMENT_EXTENSIONS.has(ext)) throw new PickerError('file_type');
  let size = a.size ?? 0;
  if (!size) {
    try {
      const { File } = await import('expo-file-system');
      size = new File(a.uri).size ?? 0;
    } catch {}
  }
  if (size > DOCUMENT_MAX_BYTES) throw new PickerError('file_too_large');
  const mime = (a.mimeType && a.mimeType !== 'application/octet-stream' ? a.mimeType : MIME_BY_EXT[ext]) || 'application/octet-stream';
  return {
    media: { uri: a.uri, mimeType: mime, size: size || null, name },
    meta: { name, size: size || 1, mime },
  };
}

// "1.2 MB", "350 KB": the size line on a document bubble.
export function formatBytes(bytes: number, locale?: string): string {
  const fmt = (n: number, digits: number) => {
    try {
      // "431 KB", never "٤٣١ KB": the unit is Latin, so the digits are too.
      return n.toLocaleString(locale?.startsWith('ar') ? 'en' : locale, { maximumFractionDigits: digits });
    } catch {
      return n.toFixed(digits);
    }
  };
  if (bytes >= 1024 * 1024) return `${fmt(bytes / (1024 * 1024), 1)} MB`;
  if (bytes >= 1024) return `${fmt(Math.round(bytes / 1024), 0)} KB`;
  return `${fmt(Math.max(bytes, 0), 0)} B`;
}

// Opens a received document: downloads it once into the cache, then the
// system preview (Quick Look on iPhone, "Open with" on Android). Falls back
// to the share sheet, and last to the browser.
export async function openDocument(url: string, meta: { name: string; mime: string }, key: string): Promise<void> {
  const { Directory, File, Paths } = await import('expo-file-system');
  const dir = new Directory(Paths.cache, 'chat-docs');
  try {
    dir.create({ idempotent: true, intermediates: true });
  } catch {}
  const safe = meta.name.replace(/[\\/:*?"<>|]+/g, '_').slice(-120) || 'document';
  // Your own document just sent is still the picked file on this phone.
  const local = !/^https?:/i.test(url);
  const target = local ? new File(url) : new File(dir, `${key.slice(0, 12)}-${safe}`);
  if (!local && !target.exists) await File.downloadFileAsync(url, target);
  try {
    await target.preview({ title: meta.name, mimeType: meta.mime || undefined });
    return;
  } catch {}
  if (requireOptionalNativeModule('ExpoSharing')) {
    const Sharing = await import('expo-sharing');
    if (await Sharing.isAvailableAsync()) {
      await Sharing.shareAsync(target.uri, { mimeType: meta.mime || undefined, dialogTitle: meta.name });
      return;
    }
  }
  const { Linking } = await import('react-native');
  await Linking.openURL(url);
}
