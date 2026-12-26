import type { Item, PlanRequest, PlanResponse, StreetPreference } from '../api/types';

/**
 * The request for a new route from where the user is: only the stops still to come, at the places already planned, with
 * the time that is left. Nothing is searched again.
 */
export function rerouteRequest(opts: {
  plan: PlanResponse;
  /** The stops still to come, as indexes into plan.stops. */
  remaining: number[];
  items: Item[];
  street: StreetPreference[];
  from: { lat: number; lng: number };
  /** Minutes left of the time the user gave; null = no limit. */
  minutesLeft: number | null;
}): PlanRequest {
  const { plan, items } = opts;
  const stops = opts.remaining.map((i) => plan.stops[i]).filter((s) => s.placeId);
  return {
    origin: { ...opts.from, label: 'Where you left the route' },
    destination: { lat: plan.destination.lat, lng: plan.destination.lng, label: plan.destination.name },
    // 0 would mean "no limit" to the server.
    budgetMinutes: opts.minutesLeft === null ? null : Math.max(1, Math.round(opts.minutesLeft)),
    items: items.flatMap((item) => {
      const count = stops.filter((s) => s.itemId === item.id).length;
      // The user has seen these stops in the plan, so none is optional any more.
      return count ? [{ ...item, count, required: true }] : [];
    }),
    street: opts.street,
    streetStrength: plan.streetStrength,
    places: stops.map((s) => ({
      itemId: s.itemId,
      placeId: s.placeId!,
      name: s.name,
      lat: s.lat,
      lng: s.lng,
      source: s.source,
      rating: s.rating,
      ratingCount: s.ratingCount ?? null,
      address: s.address,
    })),
  };
}

/** The names of planned stops that the new route no longer has (no time left, or closed by then). */
export function lostStops(plan: PlanResponse, remaining: number[], next: PlanResponse): string[] {
  const kept = new Set(next.stops.map((s) => s.placeId));
  return remaining.map((i) => plan.stops[i]).filter((s) => !kept.has(s.placeId)).map((s) => s.name);
}
