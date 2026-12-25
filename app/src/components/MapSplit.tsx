import React, { useRef, useState } from 'react';
import { Animated, PanResponder, StyleSheet, View } from 'react-native';
import { colors, space } from '../theme';

/** Share of the screen the map takes: normally, and with the panel pulled down. */
const SMALL = 0.42;
const LARGE = 0.78;

/**
 * A map above a panel, with a handle between them: drag it down for a larger map (while walking), up for the plan, or
 * tap it to switch.
 */
export function MapSplit(props: { map: React.ReactNode; credit: React.ReactNode; children: React.ReactNode }) {
  const [height, setHeight] = useState(0);
  const [large, setLarge] = useState(false);
  const [share] = useState(() => new Animated.Value(SMALL));
  /** The newest size, readable from the touch handlers, which are made once. */
  const now = useRef({ height: 0, large: false });

  const [pan] = useState(() => {
    const settle = (toLarge: boolean) => {
      now.current.large = toLarge;
      setLarge(toLarge);
      Animated.spring(share, { toValue: toLarge ? LARGE : SMALL, bounciness: 0, useNativeDriver: false }).start();
    };
    const base = () => (now.current.large ? LARGE : SMALL);
    return {
      toggle: () => settle(!now.current.large),
      handlers: PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderMove: (_e, g) => {
          if (now.current.height === 0) return;
          share.setValue(Math.min(LARGE, Math.max(SMALL, base() + g.dy / now.current.height)));
        },
        onPanResponderRelease: (_e, g) => {
          // A tap switches; a drag goes the way it was pulled, a very short one back.
          if (Math.abs(g.dy) < 5) settle(!now.current.large);
          else if (Math.abs(g.dy) < 30) settle(now.current.large);
          else settle(g.dy > 0);
        },
        onPanResponderTerminate: () => settle(now.current.large),
      }).panHandlers,
    };
  });

  return (
    <View
      style={styles.root}
      onLayout={(e) => {
        now.current.height = e.nativeEvent.layout.height;
        setHeight(e.nativeEvent.layout.height);
      }}
    >
      <Animated.View style={[styles.map, { height: Animated.multiply(share, height) }]}>{props.map}</Animated.View>
      {props.credit}
      <View
        {...pan.handlers}
        style={styles.handle}
        hitSlop={{ top: 8, bottom: 8 }}
        accessible
        accessibilityRole="button"
        accessibilityLabel={large ? 'Show the plan' : 'Show a larger map'}
        onAccessibilityTap={pan.toggle}
      >
        <View style={styles.grip} />
      </View>
      <View style={styles.panel}>{props.children}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  map: { backgroundColor: colors.border, overflow: 'hidden' },
  handle: { height: 28, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg },
  grip: { width: 44, height: 5, borderRadius: 3, backgroundColor: '#9CA3AF', marginVertical: space.xs },
  panel: { flex: 1 },
});
