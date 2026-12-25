import type { Coverage, Skipped, UploadResult } from './api/types';

export function coverageSentence(c: Coverage): string {
  return `${Math.round(c.goodPercent)}% ${c.goodWord}, ${Math.round(c.badPercent)}% ${c.badWord}, ${Math.round(
    c.unknownPercent,
  )}% unknown`;
}

export function skippedSentence(s: Skipped): string {
  // How many the whole city has only explains a kind of place that was not found, not one that did not fit.
  if (s.cityCount === null || s.reason !== 'no_candidates') return s.message;
  const n = s.cityCount;
  const tail =
    n === 0
      ? 'OpenStreetMap has none in the whole city.'
      : n === 1
        ? 'OpenStreetMap has only 1 in the whole city.'
        : `OpenStreetMap has ${n} in the whole city.`;
  return `${s.message} ${tail}`;
}

/** What happened to the street answers that were sent. */
export function sentAnswers(r: UploadResult): string {
  const n = r.applied.length;
  const what = `${n} street answer${n === 1 ? '' : 's'}`;
  let text =
    r.mode === 'upload'
      ? `Thank you! ${what} added to OpenStreetMap (changeset ${r.changesetId}).`
      : `Thank you! ${what} saved (dry run: not uploaded to OpenStreetMap).`;
  const kept = r.appOnly?.length ?? 0;
  if (kept) text += ` ${kept} kept in the app only (OpenStreetMap needs to know which side the sidewalk is on).`;
  if (r.skipped.length) text += ` ${r.skipped.length} skipped: ${r.skipped.map((x) => x.reason).join('; ')}.`;
  return text;
}

export function minutes(m: number): string {
  const r = Math.round(m);
  if (r < 60) return `${r} min`;
  const h = Math.floor(r / 60);
  const rest = r % 60;
  return rest ? `${h} h ${rest} min` : `${h} h`;
}
