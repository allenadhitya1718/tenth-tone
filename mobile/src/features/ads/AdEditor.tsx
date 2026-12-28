import { Ionicons } from '@expo/vector-icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Image } from 'expo-image';
import * as ImageManipulator from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import { router } from 'expo-router';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { type AdCta, type AdDraft, adKeys, type AdKind, type AdLang, adLength, fetchMyAds, type MyAd, saveAd } from '@/api/ads';
import { ApiError } from '@/api/client';
import { fetchUserHighlights, highlightKeys } from '@/api/highlights';
import { fetchProfile, profileKeys } from '@/api/profiles';
import type { UserSummary } from '@/api/types';
import type { LocalMedia } from '@/api/upload';
import { showAlert } from '@/components/Dialog';
import { NotFoundState } from '@/components/NotFoundState';
import { showToast } from '@/components/Toast';
import { AppText, Button, Screen, TextField, TopBar } from '@/components/ui';
import { HighlightCover, highlightCoverUri } from '@/features/highlights/HighlightCover';
import { formatClock } from '@/features/stories/SoundPicker';
import { LANGUAGES } from '@/i18n';
import { reportError } from '@/lib/errorReport';
import { useLeaveGuard } from '@/lib/useLeaveGuard';
import { useAuth } from '@/providers/AuthProvider';
import { useTheme } from '@/providers/ThemeProvider';

import { AdPage } from './AdPage';

const MAX_SIDE = 1440;
const DAYS = [3, 7, 14, 30];
const BUSINESS_CTAS: AdCta[] = ['more', 'shop', 'book', 'contact', 'download'];
const KINDS: { k: AdKind; icon: 'storefront-outline' | 'person-outline' | 'mic-outline' }[] = [
  { k: 'business', icon: 'storefront-outline' },
  { k: 'profile', icon: 'person-outline' },
  { k: 'clip', icon: 'mic-outline' },
];

// Which server refusals have words of their own; anything else is "couldn't save".
const ERROR_KEY: Record<string, string> = {
  bad_headline: 'ads.err_headline',
  bad_link: 'ads.err_link',
  image_required: 'ads.err_image',
  bad_clip: 'ads.err_clip',
  private_account: 'ads.err_private',
  too_many_ads: 'ads.err_many',
  content_blocked: 'ads.err_blocked',
  ad_not_found: 'ads.gone',
};

// "yourshop.com" is what people type: the https:// is added for them.
function cleanLink(v: string): string | null {
  const s = v.trim().replace(/^http:\/\//i, 'https://');
  const url = /^https:\/\//i.test(s) ? s : `https://${s}`;
  return /^https:\/\/[^\s/]+\.[^\s]+$/i.test(url) ? url : null;
}

export function AdEditor({ id, clipId }: { id?: string; clipId?: string }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const { session } = useAuth();
  const me = session?.user.id ?? '';
  const ads = useQuery({ queryKey: adKeys.mine(), queryFn: fetchMyAds, enabled: !!id });
  const profile = useQuery({ queryKey: profileKeys.profile(me), queryFn: () => fetchProfile(me), enabled: !!me });
  const ad = id ? ads.data?.find((a) => a.id === id) : undefined;
  if (id && !ad) {
    return (
      <Screen header={<TopBar title={t('ads.editTitle')} />}>
        {ads.isLoading ? <ActivityIndicator style={{ marginTop: 40 }} color={colors.muted} /> : <NotFoundState embedded icon="megaphone-outline" title={t('ads.gone')} />}
      </Screen>
    );
  }
  const p = profile.data;
  const owner: UserSummary = { id: me, name: p?.name ?? null, handle: p?.handle ?? null, avatar_url: p?.avatar_url ?? null } as UserSummary;
  return <Form ad={ad} owner={owner} clipId={clipId} />;
}

function Form({ ad, owner, clipId }: { ad?: MyAd; owner: UserSummary; clipId?: string }) {
  const { t } = useTranslation();
  const { colors, isDark } = useTheme();
  const tint = isDark ? colors.primary2 : colors.primary;
  const qc = useQueryClient();
  const [kind, setKind] = useState<AdKind>(ad?.kind ?? (clipId ? 'clip' : 'business'));
  const [picture, setPicture] = useState<LocalMedia | null>(null);
  const [link, setLink] = useState(ad?.link_url ?? '');
  const [cta, setCta] = useState<AdCta>(ad && ad.kind === 'business' ? ad.cta : 'more');
  const [clip, setClip] = useState<string | null>(ad?.highlight_id ?? clipId ?? null);
  const [headline, setHeadline] = useState(ad?.headline ?? '');
  const [body, setBody] = useState(ad?.body ?? '');
  const [langs, setLangs] = useState<AdLang[]>(ad?.langs ?? []);
  const [days, setDays] = useState(() => {
    const n = ad ? adLength(ad) : 7;
    return DAYS.reduce((a, b) => (Math.abs(b - n) < Math.abs(a - n) ? b : a));
  });
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [sent, setSent] = useState(false);
  const clips = useQuery({ queryKey: highlightKeys.byUser(owner.id), queryFn: () => fetchUserHighlights(owner.id), enabled: kind === 'clip' && !!owner.id });

  useLeaveGuard(touched && !saving && !sent, t('ads.leaveQ'), t('ads.leaveBody'), t('voice.discard'));

  const set =
    <T,>(fn: (v: T) => void) =>
    (v: T) => {
      setTouched(true);
      fn(v);
    };

  async function choosePicture() {
    try {
      const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 1 });
      const a = res.canceled ? null : res.assets[0];
      if (!a) return;
      const resize = Math.max(a.width, a.height) > MAX_SIDE ? [{ resize: a.width >= a.height ? { width: MAX_SIDE } : { height: MAX_SIDE } }] : [];
      const out = await ImageManipulator.manipulateAsync(a.uri, resize, { compress: 0.85, format: ImageManipulator.SaveFormat.JPEG });
      set(setPicture)({ uri: out.uri, mimeType: 'image/jpeg', name: 'ad.jpg' });
    } catch (e) {
      reportError('handled', e, false, 'ad-picture');
      showAlert(t('voicePhotos.failed'));
    }
  }

  const imageUrl = ad?.image_url ?? null;
  const chosen = clips.data?.find((c) => c.id === clip);
  const button: AdCta = kind === 'business' ? cta : kind === 'profile' ? 'follow' : 'listen';

  async function send() {
    if (saving || sent) return;
    // Checked here in the order of the form, so the first thing to fix is named.
    const url = kind === 'business' ? cleanLink(link) : null;
    if (kind === 'business' && !picture && !imageUrl) return showAlert(t('ads.err_image'));
    if (kind === 'clip' && !clip) return showAlert(t('ads.err_clip'));
    if (headline.trim().length < 2) return showAlert(t('ads.err_headline'));
    if (kind === 'business' && !url) return showAlert(t('ads.err_link'));
    const draft: AdDraft = {
      kind,
      headline: headline.trim(),
      body: body.trim(),
      image_url: imageUrl,
      link_url: url,
      cta: button,
      highlight_id: kind === 'clip' ? clip : null,
      langs: langs.length ? langs : null,
      days,
    };
    setSaving(true);
    try {
      await saveAd(ad?.id ?? null, draft, picture);
      setSent(true);
      await qc.invalidateQueries({ queryKey: adKeys.mine() });
      showToast(t('ads.sent'), 'checkmark-circle-outline');
      // From a clip's own page there is no ads list underneath: open it.
      if (clipId) router.replace('/ads' as never);
      else router.back();
    } catch (e) {
      const key = e instanceof ApiError ? ERROR_KEY[e.code] : undefined;
      if (!key) reportError('handled', e, false, 'ad-save');
      showAlert(t(key ?? 'ads.err_failed'));
    } finally {
      setSaving(false);
    }
  }

  const shownPicture = picture?.uri ?? imageUrl;
  return (
    <Screen header={<TopBar title={ad ? t('ads.editTitle') : t('ads.newTitle')} />} contentStyle={styles.form}>
      <Section title={t('ads.kindQ')}>
        {KINDS.map(({ k, icon }) => {
          const on = kind === k;
          return (
            <Pressable
              key={k}
              onPress={() => set(setKind)(k)}
              style={[styles.kind, { backgroundColor: colors.bg2, borderColor: on ? tint : colors.border }]}
              accessibilityRole="radio"
              accessibilityState={{ checked: on }}
            >
              <Ionicons name={icon} size={24} color={on ? tint : colors.text} />
              <View style={{ flex: 1 }}>
                <AppText style={{ fontWeight: '700' }}>{t(`ads.kind_${k}`)}</AppText>
                <AppText variant="small" muted>
                  {t(`ads.kind_${k}Sub`)}
                </AppText>
              </View>
              <Ionicons name={on ? 'radio-button-on' : 'radio-button-off'} size={22} color={on ? tint : colors.muted} />
            </Pressable>
          );
        })}
      </Section>

      {kind === 'clip' ? (
        <Section title={t('ads.pickClip')}>
          {clips.isLoading ? (
            <ActivityIndicator color={colors.muted} />
          ) : clips.data?.length ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 10 }}>
              {clips.data.map((c) => (
                // Named underneath: two clips on the default cover look the same.
                <View key={c.id} style={{ width: 90, gap: 4 }}>
                <Pressable
                  onPress={() => set(setClip)(c.id)}
                  style={[styles.clip, { borderColor: clip === c.id ? tint : 'transparent' }]}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: clip === c.id }}
                  accessibilityLabel={c.title || t('ads.kind_clip')}
                >
                  <HighlightCover uri={highlightCoverUri(c.cover_url, owner.avatar_url)} hostName="" compact />
                  {clip === c.id ? <Ionicons name="checkmark-circle" size={24} color="#fff" style={styles.clipTick} /> : null}
                </Pressable>
                <AppText muted numberOfLines={2} style={{ fontSize: 12, textAlign: 'center' }}>
                  {`${c.title ? `${c.title} · ` : ''}\u2066${formatClock(c.duration_ms / 1000)}\u2069`}
                </AppText>
                </View>
              ))}
            </ScrollView>
          ) : (
            <AppText muted>{t('ads.noClips')}</AppText>
          )}
        </Section>
      ) : null}

      <Section title={kind === 'business' ? t('ads.image') : t('ads.imageOptional')}>
        <Pressable onPress={() => void choosePicture()} style={[styles.picture, { backgroundColor: colors.bg2, borderColor: colors.border }]} accessibilityRole="button">
          {shownPicture ? <Image source={{ uri: shownPicture }} style={styles.pictureThumb} contentFit="cover" /> : <Ionicons name="image-outline" size={28} color={colors.muted} />}
          <AppText style={{ color: tint, fontWeight: '800' }}>{shownPicture ? t('ads.imageChange') : t('ads.imageAdd')}</AppText>
        </Pressable>
      </Section>

      <Section title={t('ads.headline')} count={`${headline.length}/60`}>
        <TextField value={headline} onChangeText={(v) => set(setHeadline)(v.slice(0, 60))} placeholder={t('ads.headlinePh')} maxLength={60} accessibilityLabel={t('ads.headline')} />
      </Section>
      <Section title={t('ads.text')} count={`${body.length}/200`}>
        <TextField
          value={body}
          onChangeText={(v) => set(setBody)(v.slice(0, 200))}
          placeholder={t('ads.textPh')}
          maxLength={200}
          multiline
          style={{ height: undefined, textAlignVertical: 'top', paddingTop: 14, paddingBottom: 14 }}
          accessibilityLabel={t('ads.text')}
        />
      </Section>

      {kind === 'business' ? (
        <>
          <Section title={t('ads.link')}>
            <TextField
              value={link}
              onChangeText={set(setLink)}
              placeholder="yourshop.com"
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              maxLength={500}
              style={{ textAlign: 'left', writingDirection: 'ltr' }}
              accessibilityLabel={t('ads.link')}
            />
          </Section>
          <Section title={t('ads.button')}>
            <Chips options={BUSINESS_CTAS.map((c) => ({ v: c, label: t(`ads.cta_${c}`) }))} on={[cta]} onPress={set(setCta)} />
          </Section>
        </>
      ) : null}

      <Section title={t('ads.langsQ')}>
        <Chips options={[{ v: 'all', label: t('ads.everyone') }]} on={langs.length ? [] : ['all']} onPress={() => set(setLangs)([])} />
        <AppText variant="small" muted>
          {t('ads.langsHint')}
        </AppText>
        <Chips
          multi
          options={LANGUAGES.map((l) => ({ v: l.code as AdLang, label: l.native }))}
          on={langs}
          onPress={(v) => set(setLangs)(langs.includes(v) ? langs.filter((x) => x !== v) : [...langs, v])}
        />
      </Section>

      <Section title={t('ads.daysQ')}>
        <Chips options={DAYS.map((n) => ({ v: n, label: t('ads.days', { n, count: n }) }))} on={[days]} onPress={set(setDays)} />
        <AppText variant="small" muted>
          {t('ads.daysHint')}
        </AppText>
      </Section>

      <Section title={t('ads.preview')}>
        <View style={styles.preview}>
          <AdPage
            preview
            active={false}
            height={440}
            ad={{
              id: ad?.id ?? 'preview',
              kind,
              headline: headline.trim() || t('ads.headlinePh'),
              body: body.trim(),
              image_url: shownPicture,
              link_url: null,
              cta: button,
              highlight_id: clip,
              owner,
              clip: kind === 'clip' && chosen ? { id: chosen.id, title: chosen.title, cover_url: chosen.cover_url } : null,
            }}
          />
        </View>
      </Section>

      {ad && ad.state !== 'rejected' ? (
        <AppText variant="small" muted center>
          {t('ads.editNote')}
        </AppText>
      ) : null}
      <Button title={saving || sent ? t('ads.sending') : t('ads.submit')} onPress={() => void send()} loading={saving || sent} />
    </Screen>
  );
}

function Section({ title, count, children }: { title: string; count?: string; children: ReactNode }) {
  return (
    <View style={{ gap: 10 }}>
      <View style={styles.sectionHead}>
        <AppText style={{ fontWeight: '800', flex: 1 }} accessibilityRole="header">
          {title}
        </AppText>
        {count ? (
          <AppText variant="small" muted>
            {count}
          </AppText>
        ) : null}
      </View>
      {children}
    </View>
  );
}

function Chips<T extends string | number>({ options, on, onPress, multi }: { options: { v: T; label: string }[]; on: T[]; onPress: (v: T) => void; multi?: boolean }) {
  const { colors } = useTheme();
  return (
    <View style={styles.chips}>
      {options.map(({ v, label }) => {
        const sel = on.includes(v);
        return (
          <Pressable
            key={v}
            onPress={() => onPress(v)}
            style={[styles.chip, { backgroundColor: sel ? colors.text : colors.bg2, borderColor: sel ? colors.text : colors.border }]}
            accessibilityRole={multi ? 'checkbox' : 'radio'}
            accessibilityState={{ checked: sel }}
          >
            <AppText style={{ fontWeight: '700', color: sel ? colors.bg : colors.text }}>{label}</AppText>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  form: { gap: 24, paddingBottom: 40 },
  sectionHead: { flexDirection: 'row', alignItems: 'center' },
  kind: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 64, paddingHorizontal: 14, paddingVertical: 10, borderRadius: 14, borderWidth: 1.5 },
  clip: { width: 90, height: 130, borderRadius: 12, overflow: 'hidden', borderWidth: 3 },
  clipTick: { position: 'absolute', top: 4, end: 4 },
  picture: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 72, padding: 10, borderRadius: 14, borderWidth: 1 },
  pictureThumb: { width: 64, height: 64, borderRadius: 10 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { minHeight: 40, paddingHorizontal: 14, borderRadius: 20, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  preview: { alignSelf: 'center', width: 248, borderRadius: 20, overflow: 'hidden' },
});
