import type { TFunction } from 'i18next';

// "42 min left" for the last hour, "until 3:45 PM" before that: a countdown
// in hours reads badly ("7 h 42 min left") and needs awkward plurals in
// Arabic, while a clock time is what people plan around anyway.
export function liveLeft(until: string | Date, now: number, t: TFunction, locale: string): string {
  const end = new Date(until);
  const min = Math.max(1, Math.ceil((end.getTime() - now) / 60_000));
  if (min < 60) return t('map.live.minLeft', { count: min });
  return t('map.live.untilTime', { time: clock(end, locale) });
}

export function clock(d: Date, locale: string): string {
  return d.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
}
