import * as Haptics from 'expo-haptics';
import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, PanResponder, Pressable, StyleSheet, Text, View } from 'react-native';
import type { Coverage, StreetProperty } from '../api/types';
import { costText, placeAt } from '../streetRoutes';
import { colors, radius, space } from '../theme';
import type { StreetRoutes } from '../useStreetRoutes';
import { CoverageBar } from './CoverageBar';
import { Button, Card } from './ui';

const KNOB = 32;

/**
 * What matters on this walk: tap the wishes, then slide from the fastest way to the one with the most of them. Every
 * place on the line is a route that really exists and goes a different way.
 */
export function StreetSlider(props: { slider: StreetRoutes; properties: StreetProperty[]; coverage: Coverage[] }) {
  const { slider } = props;
  const { result, at, wishes } = slider;
  const routes = result?.routes ?? [];
  const count = routes.length;
  const [width, setWidth] = useState(0);

  const pick = (next: number) => {
    if (next === at || next < 0 || next >= count) return;
    void Haptics.selectionAsync().catch(() => {});
    slider.pick(next);
  };
  /** The newest values, readable from the touch handlers, which are made once. */
  const now = useRef({ width, count, pick });
  useEffect(() => {
    now.current = { width, count, pick };
  });
  const [pan] = useState(() => {
    let start = 0;
    const move = (x: number) => now.current.pick(placeAt(x - KNOB / 2, now.current.width - KNOB, now.current.count));
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      // The list around it must not take the finger over.
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (e) => {
        start = e.nativeEvent.locationX;
        move(start);
      },
      onPanResponderMove: (_e, g) => move(start + g.dx),
    }).panHandlers;
  });
  const x = (i: number) => (count < 2 ? 0 : (i / (count - 1)) * (width - KNOB));

  const about =
    wishes.length === 0
      ? 'Tap what you care about.'
      : count > 1
        ? `${count} different routes for these stops`
        : count === 1
          ? result?.noTime
            ? 'There is no time left for a longer way.'
            : 'The fastest way is already the best one for this.'
          : ' ';

  return (
    <Card>
      <View style={styles.head}>
        <Text style={styles.title}>What matters on this walk?</Text>
        {slider.loading ? <ActivityIndicator size="small" color={colors.primary} /> : null}
      </View>
      <View style={styles.chips}>
        {props.properties.map((p) => {
          const on = wishes.some((w) => w.property === p.id);
          return (
            <Pressable
              key={p.id}
              onPress={() => slider.toggle(p)}
              accessibilityRole="switch"
              accessibilityState={{ checked: on }}
              accessibilityLabel={p.label}
              style={[styles.chip, on && styles.chipOn]}
            >
              <Text style={[styles.chipText, on && styles.chipTextOn]}>{p.short ?? p.label}</Text>
            </Pressable>
          );
        })}
      </View>

      {count > 1 ? (
        <>
          <Text style={styles.cost}>{costText(routes, at)}</Text>
          <View
            {...pan}
            style={[styles.touch, slider.loading && styles.waiting]}
            onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
            accessible
            accessibilityRole="adjustable"
            accessibilityLabel="Route"
            accessibilityValue={{ text: `${costText(routes, at)}, route ${at + 1} of ${count}` }}
            accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
            onAccessibilityAction={(e) => pick(at + (e.nativeEvent.actionName === 'increment' ? 1 : -1))}
          >
            {width > 0 ? (
              // Touches are measured from the line itself, not from its parts.
              <View pointerEvents="none" style={StyleSheet.absoluteFill}>
                <View style={styles.line} />
                <View style={[styles.line, styles.lineOn, { width: x(at) }]} />
                {routes.map((_, i) => (
                  <View key={i} style={[styles.place, i <= at && styles.placeOn, { left: x(i) + KNOB / 2 - 7 }]} />
                ))}
                <View style={[styles.knob, { left: x(at) }]} />
              </View>
            ) : null}
          </View>
          <View style={styles.ends}>
            <Text style={styles.muted}>Fastest</Text>
            <Text style={styles.muted}>Most of what I want</Text>
          </View>
        </>
      ) : null}

      <Text style={[styles.muted, { marginTop: space.sm }]}>{about}</Text>
      {result?.notice ? <Text style={styles.note}>{result.notice}</Text> : null}
      {slider.error ? (
        <View>
          <Text style={[styles.muted, { color: colors.danger, marginTop: space.xs }]}>{slider.error}</Text>
          <Button title="Try again" kind="secondary" small onPress={slider.retry} style={{ marginTop: space.xs, alignSelf: 'flex-start' }} />
        </View>
      ) : null}
      {props.coverage.length > 0 ? (
        <View style={{ marginTop: space.md }}>
          {props.coverage.map((c) => (
            <CoverageBar key={c.property} coverage={c} />
          ))}
        </View>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: space.sm },
  title: { fontSize: 16, fontWeight: '700', color: colors.text },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  chip: {
    minHeight: 40,
    justifyContent: 'center',
    paddingHorizontal: space.md,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
  },
  chipOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  chipText: { fontSize: 14, color: colors.text },
  chipTextOn: { color: colors.primaryText, fontWeight: '600' },
  cost: { fontSize: 18, fontWeight: '700', color: colors.text, marginTop: space.md },
  touch: { height: 48 },
  waiting: { opacity: 0.4 },
  line: { position: 'absolute', left: KNOB / 2, right: KNOB / 2, top: 21, height: 6, borderRadius: 3, backgroundColor: colors.unknown },
  lineOn: { right: undefined, backgroundColor: colors.primary },
  place: { position: 'absolute', top: 17, width: 14, height: 14, borderRadius: 7, borderWidth: 3, borderColor: colors.muted, backgroundColor: colors.card },
  placeOn: { borderColor: colors.primary },
  knob: { position: 'absolute', top: 8, width: KNOB, height: KNOB, borderRadius: KNOB / 2, borderWidth: 6, borderColor: colors.primary, backgroundColor: colors.card },
  ends: { flexDirection: 'row', justifyContent: 'space-between' },
  muted: { color: colors.muted, fontSize: 13 },
  note: { marginTop: space.xs, color: colors.warn, fontSize: 13 },
});
