// Hermes (the engine on the phones) has no Intl.PluralRules. Without it i18next
// knows only "one" and "other", so every Arabic _two/_few/_many text was
// skipped: "3 عضو" instead of "3 أعضاء". These are the CLDR rules for whole
// numbers in the app's nine languages. Nothing happens where the real one exists.
type Category = 'zero' | 'one' | 'two' | 'few' | 'many' | 'other';

const one = (n: number): Category => (n === 1 ? 'one' : 'other');
const zeroOrOne = (n: number): Category => (n >= 0 && n <= 1 ? 'one' : 'other');
const same = (): Category => 'other';

const RULES: Record<string, { select: (n: number) => Category; all: Category[] }> = {
  ar: {
    all: ['zero', 'one', 'two', 'few', 'many', 'other'],
    select: (n) => {
      if (n === 0) return 'zero';
      if (n === 1) return 'one';
      if (n === 2) return 'two';
      const h = n % 100;
      if (!Number.isInteger(n)) return 'other';
      return h >= 3 && h <= 10 ? 'few' : h >= 11 ? 'many' : 'other';
    },
  },
  hi: { all: ['one', 'other'], select: zeroOrOne },
  fr: { all: ['one', 'other'], select: zeroOrOne },
  zh: { all: ['other'], select: same },
  id: { all: ['other'], select: same },
};
const DEFAULT = { all: ['one', 'other'] as Category[], select: one }; // en, es, tr, ur

export class BasicPluralRules {
  private readonly rule: { select: (n: number) => Category; all: Category[] };
  constructor(private readonly locale: string = 'en') {
    this.rule = RULES[locale.split(/[-_]/)[0].toLowerCase()] ?? DEFAULT;
  }
  select(n: number): Category {
    return this.rule.select(Math.abs(n));
  }
  resolvedOptions() {
    return { locale: this.locale, pluralCategories: [...this.rule.all] };
  }
}

export function installPluralRules() {
  if (typeof Intl === 'undefined' || typeof Intl.PluralRules === 'function') return;
  Object.defineProperty(Intl, 'PluralRules', { value: BasicPluralRules, configurable: true, writable: true });
}
