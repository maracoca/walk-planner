import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Vibration } from 'react-native';
import * as Location from 'expo-location';
import * as api from '../api/client';
import type { AnswerValue, QuestionProperty, StreetAnswer, StreetQuestion, StreetQuestions, UploadResult } from '../api/types';
import { isDark, meters, metersToLine, type Pt } from './geo';
import { ensureLocation } from '../location';

export interface AnswerOption {
  value: AnswerValue;
  label: string;
  tone: 'good' | 'bad' | 'neutral';
}

/** A question on screen: which street, what about, how it is worded (lighting depends on daylight) and the answers. */
export interface ActiveQuestion {
  street: StreetQuestion;
  property: QuestionProperty;
  text: string;
  options: AnswerOption[];
}

const YES_NO: AnswerOption[] = [
  { value: 'yes', label: 'Yes', tone: 'good' },
  { value: 'no', label: 'No', tone: 'bad' },
];

function questionFor(street: StreetQuestion, property: QuestionProperty, dark: boolean): ActiveQuestion {
  switch (property) {
    case 'lit':
      // At night the lights can be seen; by day only the lamps (lit=yes means "lights installed" on the OSM wiki).
      return { street, property, text: dark ? 'Is this street lit?' : 'Are there street lamps here?', options: YES_NO };
    case 'surface':
      return { street, property, text: 'Is this street paved?', options: YES_NO };
    case 'sidewalk':
      return {
        street,
        property,
        text: 'Does this street have a sidewalk?',
        options: [
          { value: 'both', label: 'Both sides', tone: 'good' },
          { value: 'one_side', label: 'One side', tone: 'neutral' },
          { value: 'none', label: 'None', tone: 'bad' },
        ],
      };
  }
}

export type WalkStatus =
  | { kind: 'idle' }
  | { kind: 'walking' }
  | { kind: 'no-location'; message: string; openSettings: boolean }
  | { kind: 'sending' }
  | { kind: 'sent'; result: UploadResult }
  | { kind: 'error'; message: string };

/** Fixes worse than this (metres) are ignored: too vague to say which street the user is on. */
const MAX_ACCURACY_M = 40;

/**
 * Follows the walk by GPS and asks about streets whose lighting, surface or sidewalks are unknown, Waze-style:
 * only once the user has walked part of the street, at most a few per walk, with a pause between them, and
 * one question per street (the one the street model is least sure of, or without the model the kind asked least so far
 * in this walk, so the questions vary).
 * Answers are kept until the walk ends (or the app goes to the background) and then sent in one go.
 */
export function useStreetQuestions(opts: {
  questions: StreetQuestions | undefined;
  token: string | null;
  onLoginExpired: () => void;
}) {
  const { questions, token, onLoginExpired } = opts;
  const [walking, setWalking] = useState(false);
  const [active, setActive] = useState<ActiveQuestion | null>(null);
  const [status, setStatus] = useState<WalkStatus>({ kind: 'idle' });
  const [answeredCount, setAnsweredCount] = useState(0);

  const pending = useRef<StreetAnswer[]>([]);
  const walked = useRef(new Map<number, number>());
  const asked = useRef(new Set<number>());
  const askedKinds = useRef(new Map<QuestionProperty, number>());
  const lastAskedAt = useRef(0);
  const lastFix = useRef<{ p: Pt; ways: Set<number> } | null>(null);
  /** The question on screen, readable from the GPS callback without re-subscribing. */
  const activeRef = useRef<ActiveQuestion | null>(null);

  const canAsk = !!token && !!questions && questions.streets.length > 0;

  const send = useCallback(async (): Promise<void> => {
    if (!token || pending.current.length === 0) return;
    const batch = pending.current;
    pending.current = [];
    setStatus({ kind: 'sending' });
    try {
      const result = await api.osmAnswers(token, batch);
      setStatus({ kind: 'sent', result });
    } catch (e) {
      const err = e as api.ApiRequestError;
      if (err.osmLogin) {
        onLoginExpired();
        setStatus({ kind: 'error', message: 'Your OpenStreetMap login has expired. Log in again to send your answers.' });
      } else {
        setStatus({ kind: 'error', message: err.message ?? 'Could not send your answers.' });
      }
      // Keep them for the next try.
      pending.current = [...batch, ...pending.current];
    }
  }, [token, onLoginExpired]);

  const onFix = useCallback(
    (loc: Location.LocationObject) => {
      if (!questions) return;
      const { latitude, longitude, accuracy } = loc.coords;
      if (accuracy != null && accuracy > MAX_ACCURACY_M) return;
      const p = { lat: latitude, lng: longitude };
      const rules = questions.rules;

      // Streets the user is on now; distance walked counts when the previous fix was on the same street.
      const onWays = new Set<number>();
      for (const s of questions.streets) {
        if (s.segments.some((seg) => metersToLine(p, seg) <= rules.nearWayMeters)) onWays.add(s.wayId);
      }
      const prev = lastFix.current;
      if (prev) {
        const step = meters(prev.p, p);
        for (const w of onWays) if (prev.ways.has(w)) walked.current.set(w, (walked.current.get(w) ?? 0) + step);
      }
      lastFix.current = { p, ways: onWays };

      const now = Date.now();
      if (activeRef.current) return;
      if (asked.current.size >= rules.maxPerWalk) return;
      if (now - lastAskedAt.current < rules.minGapSeconds * 1000) return;
      const street = questions.streets.find(
        (s) => onWays.has(s.wayId) && !asked.current.has(s.wayId) && (walked.current.get(s.wayId) ?? 0) >= rules.minWalkedMeters,
      );
      if (!street) return;
      asked.current.add(street.wayId);
      lastAskedAt.current = now;
      const kinds = askedKinds.current;
      // With the street model's chances the server lists the least sure property first; without, vary the questions.
      const property = street.chances
        ? street.properties[0]
        : [...street.properties].sort((a, b) => (kinds.get(a) ?? 0) - (kinds.get(b) ?? 0))[0];
      kinds.set(property, (kinds.get(property) ?? 0) + 1);
      Vibration.vibrate(200);
      activeRef.current = questionFor(street, property, isDark(new Date(now), p));
      setActive(activeRef.current);
    },
    [questions],
  );

  // GPS only while walking, and only in the foreground (Expo Go has no background location).
  useEffect(() => {
    if (!walking) return;
    let sub: Location.LocationSubscription | null = null;
    let cancelled = false;
    (async () => {
      const problem = await ensureLocation();
      if (problem) {
        if (!cancelled) {
          setWalking(false);
          setStatus({ kind: 'no-location', ...problem });
        }
        return;
      }
      try {
        sub = await Location.watchPositionAsync({ accuracy: Location.Accuracy.High, distanceInterval: 5 }, onFix, (reason) =>
          setStatus({ kind: 'no-location', message: `GPS stopped: ${reason}`, openSettings: false }),
        );
        if (cancelled) sub.remove();
      } catch (e) {
        if (!cancelled) {
          setWalking(false);
          setStatus({ kind: 'no-location', message: `Could not start GPS: ${e instanceof Error ? e.message : 'unknown error'}`, openSettings: false });
        }
      }
    })();
    return () => {
      cancelled = true;
      sub?.remove();
    };
  }, [walking, onFix]);

  // Leaving the result screen ends the walk: send what we have.
  const sendRef = useRef(send);
  useEffect(() => {
    sendRef.current = send;
  }, [send]);
  useEffect(() => () => void sendRef.current(), []);

  // Leaving the app may end it: send what we have.
  useEffect(() => {
    const s = AppState.addEventListener('change', (state) => {
      if (state === 'background') void send();
    });
    return () => s.remove();
  }, [send]);

  const answer = useCallback((value: AnswerValue | null) => {
    const q = activeRef.current;
    activeRef.current = null;
    setActive(null);
    if (!q || value === null) return;
    pending.current.push({ wayId: q.street.wayId, property: q.property, value, answeredAt: new Date().toISOString() });
    setAnsweredCount((n) => n + 1);
  }, []);

  const start = useCallback(() => {
    walked.current.clear();
    asked.current.clear();
    askedKinds.current.clear();
    lastFix.current = null;
    lastAskedAt.current = 0;
    setAnsweredCount(0);
    setStatus({ kind: 'walking' });
    setWalking(true);
  }, []);

  const stop = useCallback(async () => {
    setWalking(false);
    activeRef.current = null;
    setActive(null);
    if (pending.current.length > 0) await send();
    else setStatus({ kind: 'idle' });
  }, [send]);

  return { canAsk, walking, active, status, answeredCount, start, stop, answer, retry: send, hasPending: () => pending.current.length > 0 };
}
