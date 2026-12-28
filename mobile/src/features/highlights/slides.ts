// Which photo of a voice clip shows at a given second. Every photo gets an
// equal share of the clip, kept between 3 and 8 seconds: a long clip goes
// round again, a short one still gives each time to be seen. Used by the feed
// and by the maker's preview, so both show the same thing.
export function slideAt(seconds: number, totalSeconds: number, count: number): number {
  if (count < 2) return 0;
  const each = Math.min(8, Math.max(3, totalSeconds / count));
  return Math.floor(Math.max(0, seconds) / each) % count;
}
