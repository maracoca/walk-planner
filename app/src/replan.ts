import type { PlanRequest, PlanResponse } from './api/types';

/** The request for other places: every place shown so far is replaced when anything else fits. */
export function otherPlaces(last: PlanRequest, plan: PlanResponse): PlanRequest {
  const shown = plan.stops.flatMap((s) => (s.placeId ? [s.placeId] : []));
  return { ...last, departAt: plan.departAt ?? last.departAt, avoid: [...new Set([...(last.avoid ?? []), ...shown])], choose: [] };
}

/** The request with one stop changed to another place; the other stops keep theirs. */
export function withStop(last: PlanRequest, plan: PlanResponse, stopIndex: number, placeId: string): PlanRequest {
  const choose = plan.stops.flatMap((s, i) => {
    const id = i === stopIndex ? placeId : s.placeId;
    return id ? [{ itemId: s.itemId, placeId: id }] : [];
  });
  return { ...last, departAt: plan.departAt ?? last.departAt, choose };
}
