import type { PlaceInput } from './api/types';

/** Longest texts the server accepts (server/src/params.ts). */
export const MAX_PLACE_CHARS = 200;
export const MAX_REQUEST_CHARS = 500;

export interface PlanForm {
  origin: string;
  originCoords: { lat: number; lng: number } | null;
  destination: string;
  budget: string;
  request: string;
}

export const EMPTY_FORM: PlanForm = {
  origin: '',
  originCoords: null,
  destination: '',
  budget: '',
  request: '',
};

export function formOrigin(f: PlanForm): PlaceInput {
  return f.originCoords
    ? { lat: f.originCoords.lat, lng: f.originCoords.lng, label: 'My location' }
    : { text: f.origin.trim() };
}

/** Returns null for an empty field, NaN for an invalid one. */
export function formBudget(f: PlanForm): number | null {
  const t = f.budget.trim();
  if (!t) return null;
  const n = Number(t);
  return Number.isInteger(n) && n > 0 ? n : NaN;
}

/**
 * The form with the phone's location as the start. Finding it takes seconds, so `now` is the form as it is when the
 * location arrives: everything typed meanwhile stays, and a start typed meanwhile wins over the location.
 */
export function withLocation(now: PlanForm, originBefore: string, coords: { lat: number; lng: number }): PlanForm {
  if (now.origin.trim() && now.origin !== originBefore) return now;
  return { ...now, originCoords: coords, origin: '' };
}
