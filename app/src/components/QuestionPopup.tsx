import React, { useEffect, useRef, useState } from 'react';
import { Animated, type GestureResponderEvent, Pressable, StyleSheet, Text, View } from 'react-native';
import type { AnswerValue } from '../api/types';
import type { ActiveQuestion, AnswerOption } from '../osm/useStreetQuestions';
import { colors, radius, space } from '../theme';

/**
 * A Waze-style question: slides in at the bottom, big answer buttons, disappears on its own
 * after `seconds` (no answer = skipped) and can be swiped down.
 */
export function QuestionPopup(props: {
  question: ActiveQuestion;
  seconds: number;
  /** False in a dry run: answers stay in the app. */
  uploads: boolean;
  onAnswer: (value: AnswerValue | null) => void;
}) {
  const { question, seconds, onAnswer } = props;
  const [slide] = useState(() => new Animated.Value(200));
  const [timeLeft] = useState(() => new Animated.Value(1));
  /** A question is answered (or dismissed) once. */
  const done = useRef(false);
  const answerRef = useRef(onAnswer);
  const touchY = useRef(0);
  useEffect(() => {
    answerRef.current = onAnswer;
  }, [onAnswer]);

  function close(value: AnswerValue | null) {
    if (done.current) return;
    done.current = true;
    Animated.timing(slide, { toValue: 200, duration: 180, useNativeDriver: true }).start(() => answerRef.current(value));
  }
  const closeLater = useRef(close);
  useEffect(() => {
    closeLater.current = close;
  });

  useEffect(() => {
    done.current = false;
    slide.setValue(200);
    timeLeft.setValue(1);
    Animated.spring(slide, { toValue: 0, useNativeDriver: true, bounciness: 6 }).start();
    Animated.timing(timeLeft, { toValue: 0, duration: seconds * 1000, useNativeDriver: false }).start(({ finished }) => {
      if (finished) closeLater.current(null);
    });
  }, [question.street.wayId, question.property, seconds, slide, timeLeft]);

  // Swipe down to dismiss.
  const swipe = {
    onTouchStart: (e: GestureResponderEvent) => {
      touchY.current = e.nativeEvent.pageY;
    },
    onTouchMove: (e: GestureResponderEvent) => slide.setValue(Math.max(0, e.nativeEvent.pageY - touchY.current)),
    onTouchEnd: (e: GestureResponderEvent) => {
      if (e.nativeEvent.pageY - touchY.current > 60) close(null);
      else Animated.spring(slide, { toValue: 0, useNativeDriver: true }).start();
    },
  };

  const street = question.street.name ? question.street.name : 'this street';

  return (
    <Animated.View style={[styles.wrap, { transform: [{ translateY: slide }] }]} {...swipe}>
      <View style={styles.card}>
        <View style={styles.grip} />
        <Text style={styles.title}>{question.text}</Text>
        <Text style={styles.sub}>
          {street} · {props.uploads ? 'your answer goes to OpenStreetMap' : 'your answer is kept in this app only'}
        </Text>
        <View style={styles.row}>
          {question.options.map((o) => (
            <Pressable
              key={o.value}
              style={[styles.big, { backgroundColor: toneColor(o) }]}
              onPress={() => close(o.value)}
              accessibilityLabel={o.label}
            >
              <Text style={[styles.bigText, question.options.length > 2 && styles.bigTextSmall]}>{o.label}</Text>
            </Pressable>
          ))}
        </View>
        <Pressable onPress={() => close(null)} hitSlop={10} accessibilityLabel="Not sure">
          <Text style={styles.notSure}>Not sure</Text>
        </Pressable>
        <View style={styles.track}>
          <Animated.View
            style={[styles.bar, { width: timeLeft.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] }) }]}
          />
        </View>
      </View>
    </Animated.View>
  );
}

function toneColor(o: AnswerOption): string {
  return o.tone === 'good' ? colors.good : o.tone === 'bad' ? colors.bad : colors.primary;
}

const styles = StyleSheet.create({
  wrap: { position: 'absolute', left: 0, right: 0, bottom: 0, padding: space.md },
  card: {
    backgroundColor: colors.card,
    borderRadius: radius.lg,
    padding: space.lg,
    paddingTop: space.sm,
    shadowColor: '#000',
    shadowOpacity: 0.2,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 8,
    overflow: 'hidden',
  },
  grip: { alignSelf: 'center', width: 40, height: 4, borderRadius: 2, backgroundColor: colors.border, marginBottom: space.md },
  title: { fontSize: 20, fontWeight: '700', color: colors.text, textAlign: 'center' },
  sub: { fontSize: 13, color: colors.muted, textAlign: 'center', marginTop: space.xs },
  row: { flexDirection: 'row', gap: space.md, marginTop: space.lg },
  big: { flex: 1, height: 64, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center' },
  bigText: { color: '#fff', fontSize: 20, fontWeight: '700' },
  bigTextSmall: { fontSize: 16 },
  notSure: { textAlign: 'center', color: colors.muted, fontSize: 15, marginTop: space.md, paddingVertical: space.xs },
  track: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 4, backgroundColor: colors.border },
  bar: { height: 4, backgroundColor: colors.primary },
});
