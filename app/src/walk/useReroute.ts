import { useCallback, useEffect, useRef, useState } from 'react';
import { Vibration } from 'react-native';
import type * as Location from 'expo-location';
import * as api from '../api/client';
import type { Item, PlanResponse, StreetPreference } from '../api/types';
import { meters, metersToLine } from '../osm/geo';
import { RouteFollower } from './follower';
import { lostStops, rerouteRequest } from './reroute';

export type RerouteStatus =
  | { kind: 'none' }
  | { kind: 'working' }
  | { kind: 'done' }
  /** The new route has to leave stops out; the user decides. */
  | { kind: 'choose'; next: PlanResponse; lost: string[]; keepAll: PlanResponse | null }
  | { kind: 'failed'; message: string };

/**
 * New routes during a walk. When the user leaves the route, asks the server for one from where they are, with the stops
 * still to come. It is used at once when it keeps them all; otherwise the user chooses.
 */
export function useReroute(opts: {
  plan: PlanResponse;
  items: Item[];
  street: StreetPreference[];
  walking: boolean;
  onPlan: (plan: PlanResponse) => void;
}) {
  const { plan, walking } = opts;
  const [status, setStatus] = useState<RerouteStatus>({ kind: 'none' });
  /** Names of the stops reached in this walk, in order. */
  const [reached, setReached] = useState<string[]>([]);
  const latest = useRef(opts);
  useEffect(() => {
    latest.current = opts;
  });

  const follower = useRef<RouteFollower | null>(null);
  /** When the walk began and how long it may take, for the time left. */
  const walk = useRef<{ startedAt: number; budget: number | null } | null>(null);
  const busy = useRef(false);
  const lastTry = useRef(0);
  const off = useRef(false);

  useEffect(() => {
    follower.current =
      walking && plan.reroute
        ? new RouteFollower({ legs: plan.legs.map((l) => l.points), stops: plan.stops }, plan.reroute, { meters, metersToLine })
        : null;
    off.current = false;
  }, [plan, walking]);

  useEffect(() => {
    if (!walking) {
      walk.current = null;
      return;
    }
    walk.current = { startedAt: Date.now(), budget: latest.current.plan.totals.budgetMinutes };
    lastTry.current = 0;
    setReached([]);
    setStatus({ kind: 'none' });
  }, [walking]);

  const use = useCallback((next: PlanResponse) => {
    Vibration.vibrate(200);
    setStatus({ kind: 'done' });
    latest.current.onPlan(next);
  }, []);

  const ask = useCallback(
    async (from: { lat: number; lng: number }) => {
      const f = follower.current, w = walk.current;
      if (!f || !w || busy.current) return;
      busy.current = true;
      lastTry.current = Date.now();
      const { plan: old, items, street } = latest.current;
      const remaining = f.remaining();
      // An open choice stays on screen until there is a newer one.
      setStatus((s) => (s.kind === 'choose' ? s : { kind: 'working' }));
      try {
        const minutesLeft = w.budget === null ? null : w.budget - (Date.now() - w.startedAt) / 60_000;
        const request = rerouteRequest({ plan: old, remaining, items, street, from, minutesLeft });
        const next = await api.plan(request);
        const lost = lostStops(old, remaining, next);
        const keepAll = lost.length ? await api.plan({ ...request, budgetMinutes: null }) : null;
        // The walk ended, or the user came back to the route while the server was working.
        if (follower.current !== f || !off.current) {
          setStatus({ kind: 'none' });
          return;
        }
        if (lost.length === 0) use(next);
        else setStatus({ kind: 'choose', next, lost, keepAll: keepAll && lostStops(old, remaining, keepAll).length < lost.length ? keepAll : null });
      } catch (e) {
        setStatus({ kind: 'failed', message: e instanceof Error ? e.message : 'Could not get a new route.' });
      } finally {
        busy.current = false;
      }
    },
    [use],
  );

  const onPosition = useCallback(
    (loc: Location.LocationObject) => {
      const f = follower.current;
      const rules = latest.current.plan.reroute;
      if (!f || !rules) return;
      const before = f.reached.size;
      const from = { lat: loc.coords.latitude, lng: loc.coords.longitude };
      off.current = f.update({ ...from, accuracy: loc.coords.accuracy, time: loc.timestamp });
      if (f.reached.size > before) {
        const stops = latest.current.plan.stops;
        const names = [...f.reached].slice(before).map((i) => stops[i].name);
        setReached((old) => [...old, ...names]);
      }
      if (off.current && Date.now() - lastTry.current >= rules.gapSeconds * 1000) void ask(from);
      // Back on the old route: a failed or open request no longer matters.
      if (!off.current && !busy.current) setStatus((s) => (s.kind === 'failed' || s.kind === 'choose' ? { kind: 'none' } : s));
    },
    [ask],
  );

  return { status, reached, onPosition, use };
}
