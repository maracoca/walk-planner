import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { Alternative, Stop } from '../api/types';
import { minutes } from '../format';
import { colors, radius, space } from '../theme';
import { GoogleCredit } from './Credits';
import { Button } from './ui';

function walking(extra: number): string {
  if (extra === 0) return 'same walking';
  return extra > 0 ? `${minutes(extra)} more walking` : `${minutes(-extra)} less walking`;
}

/** "Change" on a stop: the other places that fit there, to pick one. */
export function StopChanger(props: { stop: Stop; disabled: boolean; onPick: (a: Alternative) => void }) {
  const [open, setOpen] = useState(false);
  const options = props.stop.alternatives;
  if (!options) return null;
  if (options.length === 0) return <Text style={styles.none}>No other place fits here.</Text>;
  return (
    <View>
      <Button
        title={open ? 'Keep this one' : 'Change'}
        accessibilityLabel={open ? `Keep ${props.stop.name}` : `Change ${props.stop.name}`}
        kind="secondary"
        small
        disabled={props.disabled}
        onPress={() => setOpen(!open)}
        style={styles.button}
      />
      {open ? (
        <View style={styles.list}>
          {options.map((a) => (
            <Pressable
              key={a.placeId}
              accessibilityRole="button"
              accessibilityLabel={`${a.name}, ${walking(a.extraMinutes)}`}
              disabled={props.disabled}
              onPress={() => props.onPick(a)}
              style={({ pressed }) => [styles.option, pressed && { backgroundColor: colors.primarySoft }]}
            >
              <Text style={styles.name}>{a.name}</Text>
              <Text style={styles.detail}>
                {walking(a.extraMinutes)}
                {a.rating !== null ? ` · ★ ${a.rating.toFixed(1)}${a.ratingCount ? ` (${a.ratingCount.toLocaleString('en')})` : ''}` : ''}
              </Text>
              {a.address ? <Text style={styles.detail}>{a.address}</Text> : null}
              {a.source !== 'osm' ? <GoogleCredit /> : null}
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  none: { fontSize: 12, color: colors.muted, marginTop: space.xs },
  button: { alignSelf: 'flex-start', marginTop: space.sm },
  list: {
    marginTop: space.sm,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    backgroundColor: colors.card,
    overflow: 'hidden',
  },
  option: {
    paddingHorizontal: space.md,
    paddingVertical: space.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  name: { fontSize: 15, fontWeight: '600', color: colors.text },
  detail: { fontSize: 13, color: colors.muted, marginTop: 2 },
});
