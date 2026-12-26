import React, { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import type { Item, PlanResponse, StreetPreference, StreetProperty } from '../api/types';
import { CoverageBar } from '../components/CoverageBar';
import { GoogleCredit, OsmCredit } from '../components/Credits';
import { MapSplit } from '../components/MapSplit';
import { OsmLoginCard } from '../components/OsmLoginCard';
import { QuestionPopup } from '../components/QuestionPopup';
import { RouteMap } from '../components/RouteMap';
import { openSettings } from '../location';
import { useOsmAccount } from '../osm/useOsmAccount';
import { useReroute, type RerouteStatus } from '../walk/useReroute';
import { useStreetQuestions, type WalkStatus } from '../osm/useStreetQuestions';
import { StreetSlider } from '../components/StreetSlider';
import { useStreetRoutes } from '../useStreetRoutes';
import { StopChanger } from '../components/StopChanger';
import { Button, Card, ErrorBox, Notices, SectionTitle } from '../components/ui';
import { minutes, sentAnswers, skippedSentence } from '../format';
import { colors, radius, space } from '../theme';

export function ResultScreen(props: {
  plan: PlanResponse;
  onEdit: () => void;
  onNew: () => void;
  items: Item[];
  street: StreetPreference[];
  /** Changes with every new plan from the server. */
  planId: number;
  streetProperties: StreetProperty[];
  /** The user picked another route for the same stops. */
  onStreetRoute: (plan: PlanResponse, street: StreetPreference[]) => void;
  /** A new route during the walk. */
  onRerouted: (plan: PlanResponse) => void;
  /** The same request with other places; null after a new route, whose start is somewhere on the way. */
  onOtherPlaces: (() => void) | null;
  onChangeStop: ((stopIndex: number, placeId: string) => void) | null;
  loading: boolean;
  error: string | null;
}) {
  const { plan } = props;
  const t = plan.totals;
  const over = t.budgetMinutes !== null && !t.withinBudget;
  const osm = useOsmAccount();
  const [walking, setWalking] = useState(false);
  const reroute = useReroute({ plan, items: props.items, street: props.street, walking, onPlan: props.onRerouted });
  const walk = useStreetQuestions({
    onPosition: reroute.onPosition,
    // Questions only for users logged in to OpenStreetMap.
    questions: osm.session ? plan.questions : undefined,
    session: osm.session,
    onLoginExpired: osm.logout,
  });
  useEffect(() => setWalking(walk.walking), [walk.walking]);

  const slider = useStreetRoutes({
    plan,
    planId: props.planId,
    street: props.street,
    // The route stays as it is during a walk.
    enabled: !walk.walking,
    onTheWay: props.onOtherPlaces === null,
    onPick: props.onStreetRoute,
  });

  return (
    <View style={{ flex: 1 }}>
      <MapSplit
        map={<RouteMap plan={plan} others={slider?.others} showUser={walk.walking} highlight={walk.active?.street.segments} />}
        credit={<OsmCredit />}
      >
        <ScrollView style={styles.panel} contentContainerStyle={styles.panelContent}>
          <Card>
            <Button
              title={walk.walking ? 'End walk' : 'Start walk'}
              kind={walk.walking ? 'secondary' : 'primary'}
              onPress={walk.walking ? walk.stop : walk.start}
              loading={walk.status.kind === 'sending'}
            />
            <WalkStatusLine status={walk.status} canAsk={walk.canAsk} answered={walk.answeredCount} onRetry={walk.retry} />
            {walk.walking ? <RerouteLine status={reroute.status} onUse={reroute.use} /> : null}
            {reroute.reached.length > 0 ? <Text style={styles.wish}>✓ Reached: {reroute.reached.join(', ')}</Text> : null}
          </Card>

          {osm.config?.enabled ? (
            <OsmLoginCard config={osm.config} session={osm.session} onLogin={osm.login} onLogout={osm.logout} />
          ) : null}

          <Card style={over ? styles.overCard : undefined}>
            <Text style={styles.totalLine}>
              {minutes(t.walkMinutes)} walking + {minutes(t.stayMinutes)} stays ={' '}
              <Text style={[styles.total, over && { color: colors.danger }]}>{minutes(t.totalMinutes)}</Text>
            </Text>
            {t.budgetMinutes !== null ? (
              <Text style={[styles.budget, over && { color: colors.danger, fontWeight: '600' }]}>
                {over
                  ? `Over your ${minutes(t.budgetMinutes)} budget by ${minutes(t.totalMinutes - t.budgetMinutes)}`
                  : `Within your ${minutes(t.budgetMinutes)} budget`}
              </Text>
            ) : null}
            {t.staysShortened ? <Text style={styles.note}>Stays were shortened to fit your time.</Text> : null}
            <Text style={styles.muted}>Shortest direct walk: {minutes(t.shortestWalkMinutes)}</Text>
          </Card>

          {slider ? <StreetSlider slider={slider} properties={props.streetProperties} coverage={plan.coverage} /> : null}

          <Notices items={plan.notices} />

          <SectionTitle>Route</SectionTitle>
          <View style={styles.stopRow}>
            <View style={[styles.dot, { backgroundColor: colors.origin }]} />
            <View style={{ flex: 1 }}>
              <Text style={styles.stopName}>Start: {plan.origin.name}</Text>
              {/* A typed start or end is looked up with Google; the phone's own position is not. */}
              {plan.origin.name !== 'My location' ? <GoogleCredit /> : null}
            </View>
          </View>
          {plan.stops.map((s, i) => (
            <View key={`${s.itemId}-${i}`} style={styles.stopRow}>
              <View style={styles.num}>
                <Text style={styles.numText}>{i + 1}</Text>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.stopName}>{s.name}</Text>
                <Text style={styles.muted}>
                  {s.label} · arrive at +{minutes(s.arriveMinute)} · stay {minutes(s.stayMinutes)}
                  {s.rating !== null
                    ? ` · ★ ${s.rating.toFixed(1)}${s.ratingCount ? ` (${s.ratingCount.toLocaleString('en')})` : ''}`
                    : ''}
                </Text>
                {s.wishConfirmed ? <Text style={styles.wish}>✓ {s.wishConfirmed}</Text> : null}
                {s.address ? <Text style={styles.muted}>{s.address}</Text> : null}
                {s.source !== 'osm' ? <GoogleCredit /> : null}
                {/* Not during a walk: a new plan would start from the beginning again. */}
                {!walk.walking && props.onChangeStop ? (
                  <StopChanger
                    key={s.placeId}
                    stop={s}
                    disabled={props.loading}
                    onPick={(a) => props.onChangeStop?.(i, a.placeId)}
                  />
                ) : null}
              </View>
            </View>
          ))}
          <View style={styles.stopRow}>
            <View style={[styles.dot, { backgroundColor: colors.destination }]} />
            <View style={{ flex: 1 }}>
              <Text style={styles.stopName}>End: {plan.destination.name}</Text>
              <GoogleCredit />
            </View>
          </View>

          {!walk.walking && props.onOtherPlaces && plan.stops.some((s) => s.placeId) ? (
            <Button
              title="Try other places"
              kind="secondary"
              onPress={props.onOtherPlaces}
              loading={props.loading}
              style={{ marginTop: space.md, marginBottom: space.md }}
            />
          ) : null}
          <ErrorBox message={props.error} />

          {!slider && plan.coverage.length > 0 ? (
            <>
              <SectionTitle>Streets</SectionTitle>
              {plan.coverage.map((c) => (
                <CoverageBar key={c.property} coverage={c} />
              ))}
            </>
          ) : null}

          {plan.skipped.length > 0 ? (
            <>
              <SectionTitle>Skipped</SectionTitle>
              {plan.skipped.map((s, i) => (
                <View key={`${s.itemId}-${i}`} style={styles.skipped}>
                  <Text style={styles.stopName}>{s.label}</Text>
                  <Text style={styles.muted}>{skippedSentence(s)}</Text>
                </View>
              ))}
            </>
          ) : null}

          <View style={styles.buttons}>
            <Button title="Edit request" kind="secondary" onPress={props.onEdit} style={{ flex: 1 }} />
            <Button title="New plan" onPress={props.onNew} style={{ flex: 1 }} />
          </View>
        </ScrollView>
      </MapSplit>

      {walk.active && plan.questions ? (
        <QuestionPopup
          question={walk.active}
          seconds={plan.questions.rules.showSeconds}
          uploads={osm.config?.enabled === true && osm.config.upload}
          onAnswer={walk.answer}
        />
      ) : null}
    </View>
  );
}

/** What happens with the route when the user leaves it. */
function RerouteLine(props: { status: RerouteStatus; onUse: (plan: PlanResponse) => void }) {
  const { status } = props;
  switch (status.kind) {
    case 'none':
      return null;
    case 'working':
      return <Text style={styles.muted}>You left the route. Finding a new one…</Text>;
    case 'done':
      return <Text style={styles.wish}>New route from where you were.</Text>;
    case 'failed':
      return <Text style={styles.note}>You left the route, and no new one could be found: {status.message} The old route stays; trying again soon.</Text>;
    case 'choose': {
      const { keepAll, next, lost } = status;
      return (
        <View>
          <Text style={styles.note}>You left the route, and from here there is no time for everything.</Text>
          <Button title={`Skip ${lost.join(', ')}`} kind="secondary" small onPress={() => props.onUse(next)} style={styles.choice} />
          {keepAll ? (
            <Button title={`Keep all stops (${minutes(keepAll.totals.totalMinutes)} from here)`} kind="secondary" small onPress={() => props.onUse(keepAll)} style={styles.choice} />
          ) : null}
        </View>
      );
    }
  }
}

function WalkStatusLine(props: { status: WalkStatus; canAsk: boolean; answered: number; onRetry: () => void }) {
  const { status } = props;
  let text: string | null = null;
  switch (status.kind) {
    case 'walking':
      text = props.canAsk
        ? `Following your walk. ${props.answered} street answer${props.answered === 1 ? '' : 's'} so far.`
        : 'Following your walk.';
      break;
    case 'no-location':
      return (
        <View>
          <Text style={[styles.muted, { color: colors.danger, marginTop: space.sm }]}>{status.message}</Text>
          {status.openSettings ? (
            <Button title="Open Settings" kind="secondary" small onPress={openSettings} style={{ marginTop: space.xs, alignSelf: 'flex-start' }} />
          ) : null}
        </View>
      );
    case 'sending':
      text = 'Sending your answers…';
      break;
    case 'sent':
      text = sentAnswers(status.result);
      break;
    case 'error':
      return (
        <View>
          <Text style={[styles.muted, { color: colors.danger }]}>{status.message}</Text>
          <Button title="Try again" kind="secondary" small onPress={props.onRetry} style={{ marginTop: space.xs, alignSelf: 'flex-start' }} />
        </View>
      );
  }
  return text ? <Text style={[styles.muted, { marginTop: space.sm }]}>{text}</Text> : null;
}

const styles = StyleSheet.create({
  panel: { flex: 1 },
  panelContent: { padding: space.lg, paddingTop: space.xs, paddingBottom: space.xl },
  overCard: { borderColor: colors.danger, backgroundColor: colors.dangerSoft },
  totalLine: { fontSize: 16, color: colors.text },
  total: { fontSize: 18, fontWeight: '700', color: colors.text },
  budget: { marginTop: space.xs, color: colors.good },
  choice: { marginTop: space.sm, alignSelf: 'flex-start' },
  note: { marginTop: space.xs, color: colors.warn },
  muted: { color: colors.muted, fontSize: 13, marginTop: 2 },
  wish: { color: colors.good, fontSize: 13, fontWeight: '600', marginTop: 2 },
  stopRow: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md, paddingVertical: space.sm },
  stopName: { fontSize: 15, fontWeight: '600', color: colors.text },
  dot: { width: 14, height: 14, borderRadius: 7, marginTop: 3, marginHorizontal: 7 },
  num: {
    width: 28,
    height: 28,
    borderRadius: radius.pill,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  numText: { color: '#fff', fontWeight: '700' },
  skipped: {
    padding: space.md,
    backgroundColor: colors.card,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    marginBottom: space.sm,
  },
  buttons: { flexDirection: 'row', gap: space.md, marginTop: space.xl },
});
