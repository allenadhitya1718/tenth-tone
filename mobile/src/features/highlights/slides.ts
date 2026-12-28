// Which photo of a voice clip shows at a given second. Every photo gets an
// equal share of the clip, so all of them are seen even in a short one (a
// 3-second minimum hid 6 of 10 in an 11-second clip). At most 8 seconds each:
// a long clip goes round again. Used by the feed and by the maker's preview,
// so both show the same thing.
export function slideAt(seconds: number, totalSeconds: number, count: number): number {
  if (count < 2 || !(totalSeconds > 0)) return 0;
  const each = Math.min(8, totalSeconds / count);
  return Math.floor(Math.max(0, seconds) / each) % count;
}
