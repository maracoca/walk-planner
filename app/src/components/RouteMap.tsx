import React, { useEffect, useMemo, useRef } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import MapView, { LatLng, Marker, Polyline } from 'react-native-maps';
import type { PlanResponse, StreetRoute } from '../api/types';
import { colors } from '../theme';

export function RouteMap({
  plan,
  showUser = false,
  highlight,
  others,
}: {
  plan: PlanResponse;
  /** Other routes for the same stops, drawn in grey under the chosen one. */
  others?: StreetRoute[];
  /** Show the user's position (during a walk). */
  showUser?: boolean;
  /** Lines to mark, e.g. the street a question is about. */
  highlight?: [number, number][][];
}) {
  const mapRef = useRef<MapView>(null);

  const allCoords = useMemo<LatLng[]>(() => {
    const pts: LatLng[] = [
      { latitude: plan.origin.lat, longitude: plan.origin.lng },
      { latitude: plan.destination.lat, longitude: plan.destination.lng },
      ...plan.stops.map((s) => ({ latitude: s.lat, longitude: s.lng })),
    ];
    for (const leg of plan.legs) for (const [lat, lng] of leg.points) pts.push({ latitude: lat, longitude: lng });
    return pts;
  }, [plan]);

  const initialRegion = useMemo(() => {
    const lats = allCoords.map((c) => c.latitude);
    const lngs = allCoords.map((c) => c.longitude);
    const minLat = Math.min(...lats);
    const maxLat = Math.max(...lats);
    const minLng = Math.min(...lngs);
    const maxLng = Math.max(...lngs);
    return {
      latitude: (minLat + maxLat) / 2,
      longitude: (minLng + maxLng) / 2,
      latitudeDelta: Math.max(0.005, (maxLat - minLat) * 1.4),
      longitudeDelta: Math.max(0.005, (maxLng - minLng) * 1.4),
    };
  }, [allCoords]);

  // A changed plan: show the whole new route. Another route for the same stops keeps the map still.
  const { origin, destination, stops } = plan;
  const places = [origin, ...stops, destination].map((p) => `${p.lat},${p.lng}`).join(';');
  const newest = useRef(allCoords);
  useEffect(() => {
    newest.current = [...allCoords, ...(others ?? []).flatMap((r) => r.legs.flatMap((l) => l.points.map(([latitude, longitude]) => ({ latitude, longitude }))))];
  });
  useEffect(() => {
    mapRef.current?.fitToCoordinates(newest.current, { edgePadding: { top: 40, right: 40, bottom: 40, left: 40 }, animated: true });
  }, [places]);

  return (
    <MapView
      ref={mapRef}
      style={StyleSheet.absoluteFill}
      initialRegion={initialRegion}
      showsUserLocation={showUser}
      onMapReady={() =>
        mapRef.current?.fitToCoordinates(allCoords, {
          edgePadding: { top: 40, right: 40, bottom: 40, left: 40 },
          animated: false,
        })
      }
    >
      {others?.flatMap((r, n) =>
        r.legs.map((leg, i) => (
          <Polyline
            key={`other-${n}-${i}`}
            coordinates={leg.points.map(([lat, lng]) => ({ latitude: lat, longitude: lng }))}
            strokeColor={colors.otherRoute}
            strokeWidth={4}
            zIndex={0}
          />
        )),
      )}
      {plan.legs.map((leg, i) => (
        <Polyline
          key={`leg-${i}`}
          zIndex={1}
          coordinates={leg.points.map(([lat, lng]) => ({ latitude: lat, longitude: lng }))}
          strokeColor={colors.route}
          strokeWidth={5}
        />
      ))}
      {highlight?.map((line, i) => (
        <Polyline
          key={`hl-${i}`}
          coordinates={line.map(([lat, lng]) => ({ latitude: lat, longitude: lng }))}
          strokeColor={colors.warn}
          strokeWidth={8}
          zIndex={2}
        />
      ))}
      <Marker
        coordinate={{ latitude: plan.origin.lat, longitude: plan.origin.lng }}
        title={`Start: ${plan.origin.name}`}
        pinColor={colors.origin}
      />
      <Marker
        coordinate={{ latitude: plan.destination.lat, longitude: plan.destination.lng }}
        title={`End: ${plan.destination.name}`}
        pinColor={colors.destination}
      />
      {plan.stops.map((s, i) => (
        <Marker
          key={`stop-${s.itemId}-${i}`}
          coordinate={{ latitude: s.lat, longitude: s.lng }}
          title={`${i + 1}. ${s.name}`}
          description={s.source === 'osm' ? s.label : `${s.label} · Google Maps`}
          anchor={{ x: 0.5, y: 0.5 }}
        >
          <View style={styles.badge}>
            <Text style={styles.badgeText}>{i + 1}</Text>
          </View>
        </Marker>
      ))}
    </MapView>
  );
}

const styles = StyleSheet.create({
  badge: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: colors.primary,
    borderWidth: 2,
    borderColor: '#fff',
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: { color: '#fff', fontWeight: '700', fontSize: 14 },
});
