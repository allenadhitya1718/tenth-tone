// The lines of the Android "someone is talking" notification that the app
// draws from walkie-ping's data push (mobile/src/features/chat/walkie/
// backgroundListen.ts). The app's headless task has no i18n loaded, so the
// words travel in the push, in the language of each token (push_tokens.lang).
// Keep them in step with mobile/src/i18n/locales/features/walkie.*.json.

export type WalkieLang = 'ar' | 'en' | 'zh' | 'hi' | 'ur' | 'fr' | 'es' | 'tr' | 'id';

type WalkieStrings = {
  /** {a} = the talker's name. */
  talking: string;
  tapToOpen: string;
  stop: string;
  someone: string;
};

export const WALKIE_STRINGS: Record<WalkieLang, WalkieStrings> = {
  ar: { talking: '{a} يتحدث في اللاسلكي', tapToOpen: 'انقر لفتح المحادثة', stop: 'إيقاف الاستماع', someone: 'شخص ما' },
  en: { talking: '{a} is talking on walkie-talkie', tapToOpen: 'Tap to open', stop: 'Stop listening', someone: 'Someone' },
  zh: { talking: '{a} 正在对讲机里说话', tapToOpen: '点按打开', stop: '停止收听', someone: '有人' },
  hi: { talking: '{a} वॉकी-टॉकी पर बोल रहे हैं', tapToOpen: 'खोलने के लिए टैप करें', stop: 'सुनना बंद करें', someone: 'कोई' },
  ur: { talking: '{a} واکی ٹاکی پر بول رہے ہیں', tapToOpen: 'کھولنے کے لیے ٹیپ کریں', stop: 'سننا بند کریں', someone: 'کوئی' },
  fr: { talking: '{a} parle au talkie-walkie', tapToOpen: 'Touchez pour ouvrir', stop: 'Arrêter d’écouter', someone: 'Quelqu’un' },
  es: { talking: '{a} está hablando por walkie-talkie', tapToOpen: 'Toca para abrir', stop: 'Dejar de escuchar', someone: 'Alguien' },
  tr: { talking: '{a} telsizde konuşuyor', tapToOpen: 'Açmak için dokunun', stop: 'Dinlemeyi durdur', someone: 'Biri' },
  id: { talking: '{a} sedang bicara di walkie-talkie', tapToOpen: 'Ketuk untuk membuka', stop: 'Berhenti mendengarkan', someone: 'Seseorang' },
};

export function walkieLang(code: unknown): WalkieLang {
  const base = String(code || '').trim().toLowerCase().split(/[-_]/)[0];
  return (base in WALKIE_STRINGS ? base : 'en') as WalkieLang;
}
