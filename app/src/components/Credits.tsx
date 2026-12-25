import React from 'react';
import { Linking, StyleSheet, Text, View } from 'react-native';
import { colors, space } from '../theme';

/**
 * The credit OpenStreetMap's licence (ODbL) asks for, with the link to the licence page. Shown next to the map: the
 * streets of the route and many places come from OpenStreetMap, whatever map is drawn underneath.
 */
export function OsmCredit() {
  return (
    <View style={styles.bar}>
      <Text
        style={styles.osm}
        accessibilityRole="link"
        onPress={() => void Linking.openURL('https://www.openstreetmap.org/copyright').catch(() => {})}
      >
        Route and places: © <Text style={styles.link}>OpenStreetMap</Text> contributors
      </Text>
    </View>
  );
}

/**
 * The credit Google asks for next to a place's name, rating or address shown without a Google map: exactly
 * "Google Maps", on one line, not translated, 12-16 pt, in this grey (Places API policies, read 2026-12-25).
 */
export function GoogleCredit() {
  return (
    <Text style={styles.google} numberOfLines={1}>
      Google Maps
    </Text>
  );
}

const styles = StyleSheet.create({
  bar: {
    paddingHorizontal: space.lg,
    paddingVertical: space.xs,
    backgroundColor: colors.card,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  osm: { fontSize: 12, color: colors.muted, textAlign: 'right' },
  link: { color: colors.primary },
  google: { fontSize: 12, fontWeight: '400', color: '#5E5E5E', marginTop: 2 },
});
