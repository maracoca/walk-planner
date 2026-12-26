import { useCallback, useEffect, useRef, useState } from 'react';
import * as api from './api/client';
import type { PlanResponse, StreetPreference, StreetProperty, StreetRoute, StreetRoutesResponse } from './api/types';
import { streetRoutesRequest, toggleWish, withRoute } from './streetRoutes';

export interface StreetRoutes {
  /** The wishes on screen; the routes for them may still be on their way. */
  wishes: StreetPreference[];
  result: StreetRoutesResponse | null;
  at: number;
  others: StreetRoute[];
  loading: boolean;
  error: string | null;
  toggle: (p: StreetProperty) => void;
  pick: (at: number) => void;
  retry: () => void;
}

/** The routes behind the street slider. The server works them all out at once, so sliding needs no connection. */
export function useStreetRoutes(opts: {
  plan: PlanResponse;
  planId: number;
  street: StreetPreference[];
  enabled: boolean;
  onTheWay: boolean;
  onPick: (plan: PlanResponse, street: StreetPreference[]) => void;
}): StreetRoutes | null {
  const { planId } = opts;
  // Mock plans have no strength.
  const enabled = opts.enabled && opts.plan.streetStrength !== undefined;
  const [wishes, setWishes] = useState(opts.street);
  const [result, setResult] = useState<StreetRoutesResponse | null>(null);
  const [at, setAt] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(opts);
  useEffect(() => {
    latest.current = opts;
  });
  /** Only the newest request counts. */
  const asked = useRef(0);

  /** `keep`: the plan on screen stays; otherwise the best route for the new wishes is shown. */
  const load = useCallback(async (street: StreetPreference[], keep: boolean) => {
    const id = ++asked.current;
    const { plan, onTheWay } = latest.current;
    setWishes(street);
    setLoading(true);
    setError(null);
    try {
      const res = await api.streets(streetRoutesRequest(plan, street, onTheWay, keep ? plan.streetStrength : undefined));
      if (id !== asked.current) return;
      setResult(res);
      setAt(res.at);
      if (!keep) latest.current.onPick(withRoute(plan, res.routes[res.at]), res.street);
    } catch (e) {
      if (id !== asked.current) return;
      // The wishes on screen are again those of the route on screen.
      setWishes(latest.current.street);
      setError(e instanceof Error ? e.message : 'Could not load other routes.');
    } finally {
      if (id === asked.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    setResult(null);
    void load(latest.current.street, true);
    return () => {
      asked.current++;
    };
  }, [planId, enabled, load]);

  if (!enabled) return null;
  return {
    wishes,
    result,
    at,
    others: result ? result.routes.filter((_, i) => i !== at) : [],
    loading,
    error,
    toggle: (p) => void load(toggleWish(wishes, p), false),
    pick: (next) => {
      if (!result || loading || next === at || !result.routes[next]) return;
      setAt(next);
      opts.onPick(withRoute(opts.plan, result.routes[next]), result.street);
    },
    retry: () => void load(opts.street, true),
  };
}
