import type { PlanResponse, StreetPreference, StreetProperty, StreetRoute, StreetRoutesRequest } from './api/types';

/** Asks for the routes the street slider offers for this plan's stops. */
export function streetRoutesRequest(plan: PlanResponse, street: StreetPreference[], onTheWay: boolean, strength?: number): StreetRoutesRequest {
  const end = (p: { lat: number; lng: number }) => ({ lat: p.lat, lng: p.lng, stayMinutes: 0, placeId: null });
  return {
    points: [
      end(plan.origin),
      ...plan.stops.map((s) => ({ lat: s.lat, lng: s.lng, stayMinutes: s.stayMinutes, placeId: s.placeId ?? null })),
      end(plan.destination),
    ],
    street,
    budgetMinutes: plan.totals.budgetMinutes,
    departAt: plan.departAt,
    strength,
    onTheWay,
  };
}

/** The plan with another route between the same stops. */
export function withRoute(plan: PlanResponse, route: StreetRoute): PlanResponse {
  const { budgetMinutes } = plan.totals;
  return {
    ...plan,
    legs: route.legs,
    streetStrength: route.strength,
    coverage: route.coverage,
    stops: plan.stops.map((s, i) => ({ ...s, arriveMinute: route.arriveMinutes[i] ?? s.arriveMinute })),
    totals: {
      ...plan.totals,
      walkMinutes: route.walkMinutes,
      totalMinutes: route.totalMinutes,
      withinBudget: budgetMinutes === null || route.totalMinutes <= budgetMinutes,
    },
    questions: plan.questions && { ...plan.questions, streets: route.questions },
  };
}

/** Adds the wish, or takes it away. Stairs are avoided altogether where possible; the others are followed as far as the slider says. */
export function toggleWish(street: StreetPreference[], p: StreetProperty): StreetPreference[] {
  if (street.some((s) => s.property === p.id)) return street.filter((s) => s.property !== p.id);
  return [...street, { property: p.id, label: p.label, mode: p.id === 'no_steps' ? 'require' : 'prefer' }];
}

/** What a route costs compared with the fastest one. */
export function costText(routes: StreetRoute[], at: number): string {
  if (at === 0) return 'Fastest';
  const more = routes[at].walkMinutes - routes[0].walkMinutes;
  if (more > 0) return `+${more} min`;
  return `+${Math.max(0, routes[at].meters - routes[0].meters)} m`;
}

/** The slider's place nearest to x on a line this wide. */
export function placeAt(x: number, width: number, count: number): number {
  if (count < 2 || width <= 0) return 0;
  return Math.max(0, Math.min(count - 1, Math.round((x / width) * (count - 1))));
}
