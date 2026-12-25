import React, { useEffect, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { currentPosition, ensureLocation, openSettings } from '../location';
import { MOCK } from '../api/client';
import { Button, ErrorBox } from '../components/ui';
import { UnsentAnswers } from '../components/UnsentAnswers';
import { formBudget, MAX_PLACE_CHARS, MAX_REQUEST_CHARS, withLocation, type PlanForm } from '../form';
import { colors, radius, space } from '../theme';

export function PlanInputScreen(props: {
  city: string | null;
  form: PlanForm;
  /** Changes the form as it is now, which may be newer than the `form` a slow action started from. */
  onChange: (change: (now: PlanForm) => PlanForm) => void;
  onNext: () => void;
  loading: boolean;
  error: string | null;
}) {
  const { form, onChange } = props;
  const set = (patch: Partial<PlanForm>) => onChange((now) => ({ ...now, ...patch }));
  const [locating, setLocating] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [needsSettings, setNeedsSettings] = useState(false);
  /** False once the user went on to the next screen: a location that arrives later must not change the request. */
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);

  async function useMyLocation() {
    setLocalError(null);
    setNeedsSettings(false);
    setLocating(true);
    const originBefore = form.origin;
    try {
      const problem = await ensureLocation();
      if (problem) {
        setLocalError(`${problem.message} Or type a starting point instead.`);
        setNeedsSettings(problem.openSettings);
        return;
      }
      const pos = await currentPosition();
      if (!shown.current) return;
      onChange((now) => withLocation(now, originBefore, { lat: pos.coords.latitude, lng: pos.coords.longitude }));
    } catch (e) {
      setLocalError(`Could not get your location${e instanceof Error ? `: ${e.message}` : '.'} Type a starting point instead.`);
    } finally {
      setLocating(false);
    }
  }

  function next() {
    setLocalError(null);
    if (!form.originCoords && !form.origin.trim()) return setLocalError('Enter a starting point.');
    if (!form.destination.trim()) return setLocalError('Enter a destination.');
    if (Number.isNaN(formBudget(form))) return setLocalError('Time budget must be a whole number of minutes.');
    if (!form.request.trim()) return setLocalError('Describe what you want to do on the way.');
    props.onNext();
  }

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text style={styles.title}>Plan a walk</Text>
        {props.city ? <Text style={styles.city}>Plans walks in {props.city}</Text> : null}
        {MOCK ? <Text style={styles.mock}>Mock mode: answers are sample data.</Text> : null}

        <UnsentAnswers />

        <Text style={styles.label}>From</Text>
        {form.originCoords ? (
          <View style={styles.locRow}>
            <Text style={styles.locText}>
              My location ({form.originCoords.lat.toFixed(4)}, {form.originCoords.lng.toFixed(4)})
            </Text>
            <Button title="Clear" kind="secondary" small onPress={() => set({ originCoords: null })} />
          </View>
        ) : (
          <TextInput
            style={styles.input}
            value={form.origin}
            onChangeText={(origin) => set({ origin })}
            maxLength={MAX_PLACE_CHARS}
            placeholder="e.g. Gara Cluj-Napoca"
            placeholderTextColor={colors.muted}
            returnKeyType="next"
          />
        )}
        {!form.originCoords ? (
          <Button
            title="Use my location"
            kind="secondary"
            small
            loading={locating}
            onPress={useMyLocation}
            style={{ marginTop: space.sm, alignSelf: 'flex-start' }}
          />
        ) : null}

        <Text style={styles.label}>To</Text>
        <TextInput
          style={styles.input}
          value={form.destination}
          onChangeText={(destination) => set({ destination })}
          maxLength={MAX_PLACE_CHARS}
          placeholder="e.g. Parcul Central"
          placeholderTextColor={colors.muted}
          returnKeyType="next"
        />

        <Text style={styles.label}>Time budget (minutes, optional)</Text>
        <TextInput
          style={styles.input}
          value={form.budget}
          onChangeText={(budget) => set({ budget: budget.replace(/[^0-9]/g, '') })}
          placeholder="e.g. 90"
          placeholderTextColor={colors.muted}
          keyboardType="number-pad"
        />

        <Text style={styles.label}>What do you want on the way?</Text>
        <TextInput
          style={[styles.input, styles.multiline]}
          value={form.request}
          onChangeText={(request) => set({ request })}
          maxLength={MAX_REQUEST_CHARS}
          placeholder="Visit a museum, then grab a quick coffee, and sit on a bench if there's one along the way. Well-lit streets please."
          placeholderTextColor={colors.muted}
          multiline
          textAlignVertical="top"
        />

        <View style={{ height: space.lg }} />
        <ErrorBox message={localError ?? props.error} />
        {needsSettings ? (
          <Button title="Open Settings" kind="secondary" small onPress={openSettings} style={{ marginBottom: space.md, alignSelf: 'flex-start' }} />
        ) : null}
        <Button title="Next" onPress={next} loading={props.loading} />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  content: { padding: space.lg, paddingBottom: space.xl * 2 },
  title: { fontSize: 28, fontWeight: '700', color: colors.text, marginBottom: space.sm },
  city: { color: colors.muted, fontSize: 15, marginBottom: space.sm },
  mock: { color: colors.warn, marginBottom: space.sm },
  label: { fontSize: 15, fontWeight: '600', color: colors.text, marginTop: space.lg, marginBottom: space.sm },
  input: {
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingHorizontal: space.md,
    paddingVertical: space.md,
    fontSize: 16,
    color: colors.text,
  },
  multiline: { minHeight: 120 },
  locRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.primarySoft,
    borderRadius: radius.md,
    padding: space.md,
    gap: space.sm,
  },
  locText: { color: colors.text, flex: 1 },
});
