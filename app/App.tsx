import React, { useEffect, useState } from 'react';
import { StyleSheet } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import * as api from './src/api/client';
import type { HealthResponse, Item, PlanRequest, PlanResponse, StreetPreference } from './src/api/types';
import { EMPTY_FORM, formBudget, formOrigin, type PlanForm } from './src/form';
import { PlanInputScreen } from './src/screens/PlanInputScreen';
import { otherPlaces, withStop } from './src/replan';
import { ReviewScreen } from './src/screens/ReviewScreen';
import { ResultScreen } from './src/screens/ResultScreen';
import { colors } from './src/theme';

type Screen = 'input' | 'review' | 'result';

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : 'Something went wrong.';
}

export default function App() {
  const [screen, setScreen] = useState<Screen>('input');
  const [form, setForm] = useState<PlanForm>(EMPTY_FORM);
  const [items, setItems] = useState<Item[]>([]);
  const [street, setStreet] = useState<StreetPreference[]>([]);
  const [notices, setNotices] = useState<string[]>([]);
  const [plan, setPlan] = useState<PlanResponse | null>(null);
  /** The request behind `plan`, for asking for other places or changing one stop. */
  const [planned, setPlanned] = useState<PlanRequest | null>(null);
  /** Grows with every plan from the server, so the result screen knows a new one from another route for the same stops. */
  const [planId, setPlanId] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [server, setServer] = useState<HealthResponse | null>(null);

  // Best effort: only provides the city name and the street-preference menu.
  async function loadHealth() {
    try {
      setServer(await api.health());
    } catch {
      // The request screens show connection errors themselves.
    }
  }

  useEffect(() => {
    loadHealth();
  }, []);

  async function runUnderstand() {
    setError(null);
    setLoading(true);
    try {
      if (!server) loadHealth();
      const res = await api.understand({
        request: form.request.trim(),
        origin: form.originCoords ? undefined : form.origin.trim(),
        destination: form.destination.trim(),
      });
      setItems(res.items);
      setStreet(res.street);
      setNotices(res.notices);
      setScreen('review');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoading(false);
    }
  }

  async function runPlan(request: PlanRequest) {
    setError(null);
    setLoading(true);
    try {
      const res = await api.plan(request);
      setPlan(res);
      setPlanId((n) => n + 1);
      setPlanned(request);
      setScreen('result');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoading(false);
    }
  }

  const planFromForm = () =>
    runPlan({
      origin: formOrigin(form),
      destination: { text: form.destination.trim() },
      budgetMinutes: formBudget(form),
      items,
      street,
    });

  function go(next: Screen) {
    setError(null);
    setScreen(next);
  }

  function newPlan() {
    setForm(EMPTY_FORM);
    setItems([]);
    setStreet([]);
    setNotices([]);
    setPlan(null);
    go('input');
  }

  return (
    <SafeAreaProvider>
      <StatusBar style="dark" />
      {/* The result map runs under the top inset; its panel handles the bottom one. */}
      <SafeAreaView
        style={styles.root}
        edges={screen === 'result' ? ['bottom', 'left', 'right'] : ['top', 'bottom', 'left', 'right']}
      >
        {screen === 'input' && (
          <PlanInputScreen city={server?.city ?? null} form={form} onChange={setForm} onNext={runUnderstand} loading={loading} error={error} />
        )}
        {screen === 'review' && (
          <ReviewScreen
            items={items}
            street={street}
            notices={notices}
            streetProperties={server?.streetProperties ?? []}
            onItemsChange={setItems}
            onStreetChange={setStreet}
            onBack={() => go('input')}
            onPlan={planFromForm}
            loading={loading}
            error={error}
          />
        )}
        {screen === 'result' && plan && (
          <ResultScreen
            plan={plan}
            items={items}
            street={street}
            planId={planId}
            streetProperties={server?.streetProperties ?? []}
            onStreetRoute={(next, wishes) => {
              setPlan(next);
              // A new route, another stop or other places keep to the chosen streets.
              setStreet(wishes);
              setPlanned((p) => p && { ...p, street: wishes, streetStrength: next.streetStrength });
            }}
            onRerouted={(next) => {
              setPlan(next);
              setPlanId((n) => n + 1);
              // The first request no longer describes this plan.
              setPlanned(null);
            }}
            onEdit={() => go('review')}
            onNew={newPlan}
            onOtherPlaces={planned && (() => runPlan(otherPlaces(planned, plan)))}
            onChangeStop={planned && ((i, placeId) => runPlan(withStop(planned, plan, i, placeId)))}
            loading={loading}
            error={error}
          />
        )}
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
});
