import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';

import type { ArtKind } from './OnboardingArt';

// The app screens inside the tour's phone frame, drawn in code in today's look
// (black and white like Instagram, blue only for the main button and your own
// messages, the Night Owl era). They replace screenshots from Oct 2026 that
// still showed the old navy-blue app (client, 15 Dec 2026: "make sure there
// is no link to the old logo"). Drawn, so they follow the language (texts are
// the translated onboarding.mock* strings) and never go out of date.
//
// Sized for the frame's inner screen (246 wide); placement uses start/end so
// Arabic and Urdu mirror.

const W = '#FFFFFF';
const MUTED = '#A8A8A8';
const CARD = '#262626';
const BLUE = '#1E56D6';
const RED = '#E0242C';

function Avatar({ letter, size, tone = CARD }: { letter: string; size: number; tone?: string }) {
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: tone, alignItems: 'center', justifyContent: 'center' }}>
      <Text style={{ color: W, fontWeight: '800', fontSize: size * 0.42 }}>{letter}</Text>
    </View>
  );
}

/** A warm sunset over dunes: the "video" playing in the feed and the camera. */
function Sunset() {
  return (
    <View style={StyleSheet.absoluteFill}>
      <LinearGradient colors={['#141A33', '#5B2A4A', '#D9693A', '#F4B860']} locations={[0, 0.38, 0.68, 0.86]} style={StyleSheet.absoluteFill} />
      <View style={[styles.sun]} />
      <View style={[styles.dune, { start: -60, end: 40, bottom: -150, backgroundColor: '#3A1F1A' }]} />
      <View style={[styles.dune, { start: 70, end: -90, bottom: -170, backgroundColor: '#24130F' }]} />
    </View>
  );
}

function TabBar() {
  return (
    <View style={styles.tabBar}>
      <Ionicons name="home" size={18} color={W} />
      <Ionicons name="search-outline" size={18} color={W} />
      <View style={styles.plus}>
        <Ionicons name="add" size={15} color={W} />
      </View>
      <Ionicons name="chatbubble-outline" size={17} color={W} />
      <Ionicons name="person-outline" size={18} color={W} />
    </View>
  );
}

function Watch() {
  const { t } = useTranslation();
  return (
    <View style={styles.fill}>
      <Sunset />
      <View style={styles.feedTabs}>
        <Text style={styles.feedTab}>{t('onboarding.mockFollowing')}</Text>
        <View style={{ alignItems: 'center' }}>
          <Text style={[styles.feedTab, { color: W }]}>{t('onboarding.mockForYou')}</Text>
          <View style={styles.underline} />
        </View>
        <Text style={styles.feedTab}>{t('onboarding.mockLive')}</Text>
      </View>
      <View style={styles.rail}>
        <View style={styles.railAv}>
          <Avatar letter="S" size={34} tone="#3A3A3C" />
        </View>
        {(['heart', 'chatbubble-ellipses', 'bookmark', 'arrow-redo'] as const).map((n) => (
          <Ionicons key={n} name={n} size={26} color={W} style={styles.railIcon} />
        ))}
      </View>
      <View style={styles.caption}>
        <View style={styles.row}>
          <Avatar letter="S" size={22} tone="#3A3A3C" />
          <Text style={styles.handle}>sara.ksa</Text>
        </View>
        <Text style={styles.capText} numberOfLines={2}>
          {t('onboarding.mockCaption')}
        </Text>
        <View style={styles.row}>
          <Ionicons name="musical-notes" size={11} color={W} />
          <Text style={styles.sound} numberOfLines={1}>
            {t('onboarding.mockSound')} · sara.ksa
          </Text>
        </View>
      </View>
      <TabBar />
    </View>
  );
}

function Create() {
  return (
    <View style={styles.fill}>
      <Sunset />
      <Ionicons name="close" size={24} color={W} style={{ position: 'absolute', top: 30, start: 14 }} />
      <View style={styles.tools}>
        {(['camera-reverse-outline', 'color-filter-outline', 'sparkles-outline', 'musical-notes-outline'] as const).map((n) => (
          <Ionicons key={n} name={n} size={22} color={W} />
        ))}
      </View>
      <View style={styles.recRow}>
        <Ionicons name="images-outline" size={24} color={W} />
        <View style={styles.recRing}>
          <View style={styles.recSquare} />
        </View>
        <View style={styles.zoom}>
          <Text style={{ color: W, fontSize: 11, fontWeight: '800' }}>1x</Text>
        </View>
      </View>
    </View>
  );
}

const SEATS: { l: string; tone: string; speaking?: boolean }[] = [
  { l: 'F', tone: '#3A3A3C', speaking: true },
  { l: 'N', tone: '#2C2C2E' },
  { l: 'A', tone: '#48484A' },
  { l: 'M', tone: '#2C2C2E' },
  { l: 'R', tone: '#3A3A3C' },
];

function Live() {
  const { t } = useTranslation();
  return (
    <View style={[styles.fill, { backgroundColor: '#000' }]}>
      <View style={[styles.row, { position: 'absolute', top: 26, start: 12, end: 12 }]}>
        <Avatar letter="F" size={28} tone="#3A3A3C" />
        <Text style={[styles.handle, { flex: 1 }]} numberOfLines={1}>
          fahad
        </Text>
        <View style={styles.livePill}>
          <Text style={styles.livePillTxt}>{t('onboarding.mockLive')}</Text>
        </View>
        <View style={styles.listeners}>
          <Ionicons name="headset" size={11} color={W} />
          <Text style={{ color: W, fontSize: 11, fontWeight: '700' }}>128</Text>
        </View>
      </View>
      <Text style={styles.stageTitle} numberOfLines={1}>
        {t('onboarding.mockStage')}
      </Text>
      <View style={styles.seats}>
        {SEATS.map((s, i) => (
          <View key={i} style={styles.seat}>
            <View style={[styles.seatRing, s.speaking && { borderColor: W }]}>
              <Avatar letter={s.l} size={46} tone={s.tone} />
            </View>
            {s.speaking ? <Ionicons name="mic" size={12} color={W} style={{ marginTop: 3 }} /> : null}
          </View>
        ))}
        <View style={styles.seat}>
          <View style={styles.emptySeat}>
            <Ionicons name="add" size={18} color={MUTED} />
          </View>
        </View>
      </View>
      <View style={styles.liveBar}>
        <View style={styles.input} />
        <View style={[styles.roundBtn, { backgroundColor: BLUE }]}>
          <Ionicons name="mic" size={16} color={W} />
        </View>
        <View style={[styles.roundBtn, { backgroundColor: CARD }]}>
          <Ionicons name="heart" size={16} color="#F43F5E" />
        </View>
      </View>
    </View>
  );
}

function Chat() {
  const { t } = useTranslation();
  return (
    <View style={[styles.fill, { backgroundColor: '#000' }]}>
      <View style={styles.chatHead}>
        <Ionicons name="chevron-back" size={20} color={W} />
        <Avatar letter="N" size={28} tone="#3A3A3C" />
        <View style={{ flex: 1 }}>
          <Text style={styles.handle}>Noura</Text>
          <Text style={{ color: '#4ADE80', fontSize: 10 }} numberOfLines={1}>
            {t('onboarding.mockWalkie')}
          </Text>
        </View>
        <Ionicons name="radio" size={19} color="#4ADE80" />
      </View>
      <View style={styles.thread}>
        <View style={[styles.bubble, styles.theirs]}>
          <Text style={styles.bubbleTxt}>{t('onboarding.mockChat1')}</Text>
        </View>
        <View style={[styles.bubble, styles.mine]}>
          <Text style={styles.bubbleTxt}>{t('onboarding.mockChat2')}</Text>
        </View>
        <View style={[styles.bubble, styles.theirs, styles.row, { gap: 6 }]}>
          <Ionicons name="play" size={13} color={W} />
          <View style={styles.wave}>
            {[6, 12, 8, 15, 10, 5, 13, 9, 6, 11].map((h, i) => (
              <View key={i} style={{ width: 2.5, height: h, borderRadius: 2, backgroundColor: W }} />
            ))}
          </View>
          <Text style={{ color: MUTED, fontSize: 10 }}>0:12</Text>
        </View>
        <View style={styles.holdPill}>
          <Ionicons name="radio" size={13} color={W} />
          <Text style={{ color: W, fontSize: 11, fontWeight: '700' }} numberOfLines={1}>
            {t('onboarding.mockHold')}
          </Text>
        </View>
      </View>
      <View style={styles.chatBar}>
        <View style={styles.input} />
        <View style={[styles.roundBtn, { backgroundColor: CARD }]}>
          <Ionicons name="mic-outline" size={16} color={W} />
        </View>
      </View>
    </View>
  );
}

export function OnboardingScreen({ kind }: { kind: ArtKind }) {
  switch (kind) {
    case 'watch':
      return <Watch />;
    case 'create':
      return <Create />;
    case 'live':
      return <Live />;
    case 'chat':
      return <Chat />;
  }
}

const styles = StyleSheet.create({
  fill: { position: 'absolute', top: 0, bottom: 0, start: 0, end: 0, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  sun: { position: 'absolute', alignSelf: 'center', top: '52%', width: 70, height: 70, borderRadius: 35, backgroundColor: '#FFD28A', opacity: 0.9 },
  dune: { position: 'absolute', height: 260, borderRadius: 300 },
  feedTabs: { position: 'absolute', top: 30, start: 0, end: 0, flexDirection: 'row', justifyContent: 'center', gap: 14 },
  feedTab: { color: 'rgba(255,255,255,0.65)', fontSize: 13, fontWeight: '700' },
  underline: { marginTop: 4, width: 26, height: 2, borderRadius: 1, backgroundColor: W },
  rail: { position: 'absolute', end: 10, bottom: 120, alignItems: 'center', gap: 16 },
  railAv: { borderWidth: 1.5, borderColor: W, borderRadius: 20, padding: 1, marginBottom: 2 },
  railIcon: { textShadowColor: 'rgba(0,0,0,0.4)', textShadowRadius: 4 },
  caption: { position: 'absolute', start: 12, end: 60, bottom: 62, gap: 5 },
  handle: { color: W, fontSize: 13, fontWeight: '800' },
  capText: { color: W, fontSize: 12, lineHeight: 16 },
  sound: { color: W, fontSize: 11, flexShrink: 1 },
  tabBar: { position: 'absolute', start: 0, end: 0, bottom: 0, height: 48, backgroundColor: '#000', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-around', paddingBottom: 6 },
  plus: { width: 22, height: 22, borderRadius: 7, borderWidth: 1.5, borderColor: W, alignItems: 'center', justifyContent: 'center' },
  tools: { position: 'absolute', top: 70, end: 14, gap: 22, alignItems: 'center' },
  recRow: { position: 'absolute', start: 24, end: 24, bottom: 56, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  recRing: { width: 66, height: 66, borderRadius: 33, borderWidth: 4, borderColor: W, alignItems: 'center', justifyContent: 'center' },
  recSquare: { width: 26, height: 26, borderRadius: 7, backgroundColor: RED },
  zoom: { width: 30, height: 30, borderRadius: 15, backgroundColor: 'rgba(0,0,0,0.45)', alignItems: 'center', justifyContent: 'center' },
  livePill: { backgroundColor: RED, borderRadius: 6, paddingHorizontal: 7, paddingVertical: 2 },
  livePillTxt: { color: W, fontSize: 10, fontWeight: '800' },
  listeners: { flexDirection: 'row', alignItems: 'center', gap: 3, backgroundColor: CARD, borderRadius: 10, paddingHorizontal: 7, paddingVertical: 3 },
  stageTitle: { position: 'absolute', top: 70, start: 12, end: 12, color: W, fontSize: 15, fontWeight: '800', textAlign: 'center' },
  seats: { position: 'absolute', top: 104, start: 8, end: 8, flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', rowGap: 14 },
  seat: { width: '33%', alignItems: 'center' },
  seatRing: { borderWidth: 2, borderColor: 'transparent', borderRadius: 27, padding: 2 },
  emptySeat: { width: 50, height: 50, borderRadius: 25, borderWidth: 1.5, borderStyle: 'dashed', borderColor: '#48484A', alignItems: 'center', justifyContent: 'center' },
  liveBar: { position: 'absolute', start: 10, end: 10, bottom: 22, flexDirection: 'row', alignItems: 'center', gap: 7 },
  input: { flex: 1, height: 32, borderRadius: 16, backgroundColor: CARD },
  roundBtn: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  chatHead: { position: 'absolute', top: 24, start: 8, end: 12, flexDirection: 'row', alignItems: 'center', gap: 8, paddingBottom: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: CARD },
  thread: { position: 'absolute', top: 92, start: 10, end: 10, gap: 8 },
  bubble: { maxWidth: '78%', borderRadius: 18, paddingHorizontal: 12, paddingVertical: 8 },
  theirs: { alignSelf: 'flex-start', backgroundColor: CARD },
  mine: { alignSelf: 'flex-end', backgroundColor: BLUE },
  bubbleTxt: { color: W, fontSize: 12.5 },
  wave: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  holdPill: { alignSelf: 'center', marginTop: 10, flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: '#16A34A', borderRadius: 16, paddingHorizontal: 12, paddingVertical: 6, maxWidth: '90%' },
  chatBar: { position: 'absolute', start: 10, end: 10, bottom: 16, flexDirection: 'row', alignItems: 'center', gap: 7 },
});
