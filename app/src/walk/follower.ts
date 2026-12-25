import type { RerouteRules } from '../api/types';

export interface Fix {
  lat: number;
  lng: number;
  /** Metres; null = unknown. */
  accuracy: number | null;
  /** Milliseconds. */
  time: number;
}

type Pt = { lat: number; lng: number };

/** Distances, passed in so this file can be tested without the app. */
export interface Geo {
  meters(a: Pt, b: Pt): number;
  metersToLine(p: Pt, line: [number, number][]): number;
}

export interface Route {
  /** One line per leg: legs[k] leads to stops[k], the last one to the end. */
  legs: [number, number][][];
  stops: Pt[];
}

/** Positions worse than this say too little about which street the user is on. */
const MAX_ACCURACY_M = 40;

/**
 * Follows one planned route by GPS: which stops the user reached, and whether they left the route.
 *
 * "Left" means: farther from the rest of the route than `offRouteMeters` (and than the position's own error), for
 * `offRouteSeconds`, while walking at least `offRouteWalkedMeters`. Near a stop it never counts: people walk around
 * inside a shop or a park.
 */
export class RouteFollower {
  readonly reached = new Set<number>();
  /** At the end with every stop reached: wherever the user goes now, the walk is over. */
  arrived = false;
  /** Where and when the user was first seen off the route; null = on it. */
  private away: { since: number; from: Pt; walked: number; last: Pt } | null = null;
  private readonly route: Route;
  private readonly rules: RerouteRules;
  private readonly geo: Geo;

  constructor(route: Route, rules: RerouteRules, geo: Geo) {
    this.route = route;
    this.rules = rules;
    this.geo = geo;
  }

  /** Takes the next position; true while the user has left the route. */
  update(fix: Fix): boolean {
    if (fix.accuracy != null && fix.accuracy > MAX_ACCURACY_M) return this.isOff(fix.time);
    const p = { lat: fix.lat, lng: fix.lng };
    let nearStop = false;
    this.route.stops.forEach((s, i) => {
      const d = this.geo.meters(p, s);
      if (d <= this.rules.reachedMeters) this.reached.add(i);
      if (d <= this.rules.reachedMeters + this.rules.offRouteMeters) nearStop = true;
    });

    const end = this.route.legs.at(-1)?.at(-1);
    if (end && this.remaining().length === 0 && this.geo.meters(p, { lat: end[0], lng: end[1] }) <= this.rules.reachedMeters) this.arrived = true;
    const away = this.distance(p) > Math.max(this.rules.offRouteMeters, fix.accuracy ?? 0);
    if (!away || nearStop || this.arrived) {
      this.away = null;
      return false;
    }
    if (!this.away) this.away = { since: fix.time, from: p, walked: 0, last: p };
    this.away.walked = Math.max(this.away.walked, this.geo.meters(this.away.from, p));
    this.away.last = p;
    return this.isOff(fix.time);
  }

  /** The stops not reached yet, by index. */
  remaining(): number[] {
    return this.route.stops.map((_, i) => i).filter((i) => !this.reached.has(i));
  }

  private isOff(now: number): boolean {
    return this.away !== null && now - this.away.since >= this.rules.offRouteSeconds * 1000 && this.away.walked >= this.rules.offRouteWalkedMeters;
  }

  /** Metres to the rest of the route: from the leg to the first stop not reached yet. */
  private distance(p: Pt): number {
    const first = this.remaining()[0] ?? this.route.stops.length;
    return Math.min(...this.route.legs.slice(first).map((leg) => this.geo.metersToLine(p, leg)));
  }
}
