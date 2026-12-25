import React, { useCallback, useEffect, useState } from 'react';
import { StyleSheet, Text } from 'react-native';
import { MOCK } from '../api/client';
import { sentAnswers } from '../format';
import { loadSession } from '../osm/session';
import { unsentAnswers } from '../osm/unsent';
import { colors, space } from '../theme';
import { Button, Card } from './ui';

type State =
  | { kind: 'none' }
  | { kind: 'sending'; count: number }
  | { kind: 'failed'; count: number; message: string }
  | { kind: 'sent'; text: string };

/**
 * Street answers of an earlier walk that never reached the server (no connection, or the phone closed the app). Tries
 * to send them when the first screen opens, and otherwise says that they are safe and offers to try again.
 */
export function UnsentAnswers() {
  const [state, setState] = useState<State>({ kind: 'none' });

  const send = useCallback(async () => {
    if (MOCK) return;
    const session = await loadSession();
    if (!session) return;
    const queue = unsentAnswers(session);
    const count = await queue.load();
    if (count === 0) return;
    setState({ kind: 'sending', count });
    try {
      const result = await queue.send(session.token);
      setState(result ? { kind: 'sent', text: sentAnswers(result) } : { kind: 'none' });
    } catch (e) {
      setState({ kind: 'failed', count, message: e instanceof Error ? e.message : 'Could not send them.' });
    }
  }, []);

  useEffect(() => {
    void send();
  }, [send]);

  if (state.kind === 'none') return null;
  if (state.kind === 'sent') {
    return (
      <Card>
        <Text style={styles.text}>{state.text}</Text>
      </Card>
    );
  }
  const what = `${state.count} street answer${state.count === 1 ? '' : 's'}`;
  return (
    <Card>
      <Text style={styles.title}>{state.kind === 'sending' ? `Sending ${what}…` : `${what} not sent yet`}</Text>
      {state.kind === 'failed' ? (
        <>
          <Text style={styles.text}>Saved on this phone. {state.message}</Text>
          <Button title="Send now" kind="secondary" small onPress={() => void send()} style={styles.button} />
        </>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 15, fontWeight: '600', color: colors.text },
  text: { fontSize: 13, color: colors.muted, marginTop: space.xs },
  button: { marginTop: space.sm, alignSelf: 'flex-start' },
});
